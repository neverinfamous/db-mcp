/**
 * db-mcp — Audit Logger
 *
 * Async-buffered SQLite writer for the audit trail. Uses SystemDb
 * to persist structured logs for queryability, or writes to
 * stderr for containerised deployments (`--audit-log stderr`).
 *
 * Non-throwing by design: audit failures log to stderr but never
 * propagate to tool callers.
 */

import type { Database, Statement } from "better-sqlite3";
import type { AuditConfig, AuditEntry } from "./types.js";
import { redactRecord, redactString } from "../utils/redaction.js";
import { sanitizeMessage } from "../utils/logger/context-sanitizer.js";
import type { SystemDb } from "../observability/system-db.js";
import { parseAuditEntries } from "./logger-rows.js";

/** Maximum nesting depth redacted inside audit `args` */
const AUDIT_REDACT_MAX_DEPTH = 5;

/**
 * Redact credentials from every string-bearing field of an audit entry while
 * preserving its type. `args` keys/values are redacted recursively.
 */
function redactAuditEntry(entry: AuditEntry, preRedacted = false): AuditEntry {
  if (preRedacted) {
    const hasUser = typeof entry.user === "string";
    const hasScopes = entry.scopes !== undefined && entry.scopes.length > 0;
    const hasBackup = entry.backup !== undefined;
    if (!hasUser && !hasScopes && !hasBackup) {
      return entry;
    }
    const safe: AuditEntry = { ...entry };
    if (typeof entry.user === "string") safe.user = redactString(entry.user);
    if (hasScopes && entry.scopes !== undefined) {
      safe.scopes = entry.scopes.map(redactString);
    }
    if (entry.backup !== undefined) safe.backup = redactString(entry.backup);
    return safe;
  }

  const safe: AuditEntry = {
    ...entry,
    timestamp: redactString(entry.timestamp),
    requestId: redactString(entry.requestId),
    tool: redactString(entry.tool),
    scope: redactString(entry.scope),
  };
  if (typeof entry.user === "string") safe.user = redactString(entry.user);
  if (entry.scopes !== undefined) safe.scopes = entry.scopes.map(redactString);
  if (entry.error !== undefined) safe.error = redactString(entry.error);
  if (entry.backup !== undefined) safe.backup = redactString(entry.backup);
  if (entry.args !== undefined) {
    safe.args = redactRecord(entry.args, 1, AUDIT_REDACT_MAX_DEPTH);
  }
  return safe;
}

/** Maximum entries to buffer before forcing a flush */
const BUFFER_HIGH_WATER = 50;

/** Hard cap on re-queued failed audit entries to bound heap growth */
const MAX_AUDIT_BUFFER_SIZE = 10_000;

/** Auto-flush interval in milliseconds */
const FLUSH_INTERVAL_MS = 100;

/** Explicit column projection for `audit_logs` queries (avoid `SELECT *`). */
const AUDIT_LOG_SELECT_COLUMNS =
  "timestamp, requestId, tool, category, scope, user, scopesJson, durationMs, success, tokenEstimate, error, argsJson, backupPath";

/** Default number of recent entries returned by `recent()` */
const DEFAULT_RECENT_COUNT = 50;

/** Special logPath value that routes audit output to stderr */
const STDERR_SENTINEL = "stderr";

export class AuditLogger {
  readonly config: AuditConfig;
  readonly isStderrMode: boolean;

  private buffer: AuditEntry[] = [];
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private activeFlush: Promise<boolean> | null = null;
  private closed = false;
  private systemDb: SystemDb | null;
  private beforeExitHandler: (() => void) | null = null;
  private cachedDb: Database | null = null;
  private insertStmt: Statement | null = null;
  private insertTx: ((logs: AuditEntry[]) => void) | null = null;
  private recentStmt: Statement | null = null;
  private searchStmtCache = new Map<
    string,
    { countStmt: Statement; dataStmt: Statement }
  >();

  constructor(config: AuditConfig, systemDb: SystemDb | null = null) {
    this.config = config;
    this.systemDb = systemDb;
    this.isStderrMode = config.logPath.trim().toLowerCase() === STDERR_SENTINEL;

    if (config.enabled) {
      // Use unref() so the timer doesn't keep the process alive
      this.flushTimer = setInterval(() => {
        void this.flush();
      }, FLUSH_INTERVAL_MS);
      this.flushTimer.unref();

      // Ensure we flush before exiting, since the unref'd timer will let the process exit
      // immediately when stdin closes in stdio mode.
      this.beforeExitHandler = () => {
        if (!this.closed && this.buffer.length > 0) {
          this.closed = true;
          // Ref the timer to prevent exit until flush completes
          this.flushTimer?.ref();
          void this.flush().finally(() => {
            this.flushTimer?.unref();
          });
        }
      };
      process.on("beforeExit", this.beforeExitHandler);
    }
  }

  /**
   * Initialization is handled externally by SystemDb.
   */
  init(): Promise<void> {
    if (this.isStderrMode || !this.config.enabled) return Promise.resolve();
    return Promise.resolve();
  }

  /**
   * Append an audit entry to the buffer.
   * Non-blocking — the entry is queued; the
   * actual DB write happens on the next flush cycle.
   */
  log(entry: AuditEntry, options?: { preRedacted?: boolean }): void {
    if (this.closed || !this.config.enabled) return;

    // Defense-in-depth: redact direct callers; interceptor entries already redacted args/error
    const safeEntry = redactAuditEntry(entry, options?.preRedacted === true);
    this.buffer.push(safeEntry);

    // Eagerly flush when the buffer is full (avoid queuing thousands of waiters)
    if (this.buffer.length >= BUFFER_HIGH_WATER && !this.activeFlush) {
      void this.flush();
    }
  }

  private invalidateStatementCacheIfDbChanged(db: Database): void {
    if (this.cachedDb !== db) {
      this.cachedDb = db;
      this.insertStmt = null;
      this.insertTx = null;
      this.recentStmt = null;
      this.searchStmtCache.clear();
    }
  }

  private writeEntries(entries: AuditEntry[]): void {
    if (this.isStderrMode) {
      const lines = entries.map((e) => JSON.stringify(e));
      process.stderr.write(lines.join("\n") + "\n");
      return;
    }
    if (!this.systemDb) return;

    const db = this.systemDb.getDb();
    this.invalidateStatementCacheIfDbChanged(db);

    if (this.insertStmt === null || this.insertTx === null) {
      const stmt = db.prepare(`
        INSERT INTO audit_logs (timestamp, requestId, tool, category, scope, user, scopesJson, durationMs, success, tokenEstimate, error, argsJson, backupPath)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      this.insertStmt = stmt;
      const insertTx = db.transaction((logs: AuditEntry[]) => {
        for (const log of logs) {
          stmt.run(
            log.timestamp,
            log.requestId,
            log.tool,
            log.category,
            log.scope,
            log.user ?? null,
            log.scopes !== undefined ? JSON.stringify(log.scopes) : null,
            log.durationMs,
            log.success ? 1 : 0,
            log.tokenEstimate ?? null,
            log.error ?? null,
            log.args ? JSON.stringify(log.args) : null,
            log.backup ?? null,
          );
        }
      });
      this.insertTx = (logs: AuditEntry[]): void => {
        insertTx.immediate(logs);
      };
    }

    this.insertTx(entries);
  }

  private requeueEntries(entries: AuditEntry[]): void {
    this.buffer.unshift(...entries);
    if (this.buffer.length > MAX_AUDIT_BUFFER_SIZE) {
      const dropped = this.buffer.length - MAX_AUDIT_BUFFER_SIZE;
      this.buffer.splice(0, dropped);
      process.stderr.write(
        `[AUDIT] Buffer overflow: dropped ${String(dropped)} oldest entries\n`,
      );
    }
  }

  /**
   * Flush the buffer to SystemDb or stderr.
   * Safe to call concurrently — serialises via `this.activeFlush` Promise.
   */
  async flush(): Promise<void> {
    // Re-enter flush() after awaiting so 3+ concurrent waiters serialize synchronously;
    // abort re-entry when the active flush failed to avoid spinning on re-queued entries.
    if (this.activeFlush) {
      const ok = await this.activeFlush;
      if (!ok) return;
      return this.flush();
    }

    if (this.buffer.length === 0) return;

    const doFlush = async (): Promise<boolean> => {
      await Promise.resolve();
      // Swap the buffer so new entries can accumulate while we write
      const entries = this.buffer;
      this.buffer = [];

      try {
        this.writeEntries(entries);
        return true;
      } catch (err) {
        // Never throw — audit must not break tool execution
        const message = sanitizeMessage(
          redactString(err instanceof Error ? err.message : String(err)),
        );
        process.stderr.write(`[AUDIT] Write failed: ${message}\n`);
        // Re-queue the failed entries so they aren't lost, capped to bound heap growth
        this.requeueEntries(entries);
        return false;
      }
    };

    this.activeFlush = doFlush();
    try {
      await this.activeFlush;
    } finally {
      this.activeFlush = null;
    }
  }

  /**
   * Gracefully close the logger — flush remaining entries and stop the timer.
   */
  async close(): Promise<void> {
    this.closed = true;

    if (this.beforeExitHandler) {
      process.off("beforeExit", this.beforeExitHandler);
      this.beforeExitHandler = null;
    }

    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }

    await this.flush();
    this.cachedDb = null;
    this.insertStmt = null;
    this.insertTx = null;
    this.recentStmt = null;
    this.searchStmtCache.clear();
  }

  /**
   * Read the most recent audit entries from the SystemDb.
   */
  async recent(limit: number = DEFAULT_RECENT_COUNT): Promise<AuditEntry[]> {
    if (this.isStderrMode || !this.systemDb) {
      return [];
    }

    await this.flush();

    try {
      const db = this.systemDb.getDb();
      this.invalidateStatementCacheIfDbChanged(db);
      this.recentStmt ??= db.prepare(`
        SELECT ${AUDIT_LOG_SELECT_COLUMNS} FROM audit_logs
        ORDER BY timestamp DESC, id DESC
        LIMIT ?
      `);
      const rawRows = this.recentStmt.all(limit);

      return parseAuditEntries(rawRows);
    } catch (err: unknown) {
      const message = sanitizeMessage(
        redactString(err instanceof Error ? err.message : String(err)),
      );
      process.stderr.write(`[AUDIT] Read failed: ${message}\n`);
      throw err;
    }
  }

  /**
   * Search and filter audit entries from the SystemDb.
   */
  async search(filters: {
    tool?: string | undefined;
    category?: string | undefined;
    success?: boolean | undefined;
    requestId?: string | undefined;
    fromTimestamp?: string | undefined;
    toTimestamp?: string | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
  }): Promise<{ entries: AuditEntry[]; totalCount: number }> {
    if (this.isStderrMode || !this.systemDb) {
      return { entries: [], totalCount: 0 };
    }

    await this.flush();

    try {
      const db = this.systemDb.getDb();
      this.invalidateStatementCacheIfDbChanged(db);
      let sql = `SELECT ${AUDIT_LOG_SELECT_COLUMNS} FROM audit_logs WHERE 1=1`;
      let countSql = "SELECT COUNT(*) as c FROM audit_logs WHERE 1=1";
      const params: unknown[] = [];

      if (filters.tool) {
        sql += " AND tool = ?";
        countSql += " AND tool = ?";
        params.push(filters.tool);
      }
      if (filters.category) {
        sql += " AND category = ?";
        countSql += " AND category = ?";
        params.push(filters.category);
      }
      if (filters.success !== undefined) {
        sql += " AND success = ?";
        countSql += " AND success = ?";
        params.push(filters.success ? 1 : 0);
      }
      if (filters.requestId) {
        sql += " AND requestId = ?";
        countSql += " AND requestId = ?";
        params.push(filters.requestId);
      }
      if (filters.fromTimestamp) {
        sql += " AND timestamp >= ?";
        countSql += " AND timestamp >= ?";
        params.push(filters.fromTimestamp);
      }
      if (filters.toTimestamp) {
        sql += " AND timestamp <= ?";
        countSql += " AND timestamp <= ?";
        params.push(filters.toTimestamp);
      }

      sql += " ORDER BY timestamp DESC, id DESC LIMIT ? OFFSET ?";

      let stmts = this.searchStmtCache.get(sql);
      if (stmts === undefined) {
        stmts = {
          countStmt: db.prepare(countSql),
          dataStmt: db.prepare(sql),
        };
        this.searchStmtCache.set(sql, stmts);
      }

      const limit = filters.limit ?? 50;
      const offset = filters.offset ?? 0;
      const rawRows = stmts.dataStmt.all(...params, limit, offset);
      const countRow = offset === 0 && rawRows.length < limit ? undefined : stmts.countStmt.get(...params);
      const totalCount =
        countRow === undefined
          ? rawRows.length
          : countRow !== null && typeof countRow === "object" && "c" in countRow
            ? Number(countRow.c)
            : 0;
      return { entries: parseAuditEntries(rawRows), totalCount };
    } catch (err: unknown) {
      const message = sanitizeMessage(
        redactString(err instanceof Error ? err.message : String(err)),
      );
      process.stderr.write(`[AUDIT] Search failed: ${message}\n`);
      throw err;
    }
  }
}
