import type { Database } from "better-sqlite3";
import { z } from "zod";
import { logger } from "../utils/logger/index.js";
import { dirname } from "path";
import { mkdir } from "node:fs/promises";
import { InternalError } from "../utils/errors/classes.js";
import { redactString } from "../utils/redaction.js";
import {
  buildSqlCipherKeyPragma,
  redactEncryptionKeyInMessage,
} from "../utils/sqlcipher-key.js";

const SYSTEM_DB_SCHEMA_VERSION = 4;

const TableInfoColsSchema = z.array(z.object({ name: z.string() }));

export interface SystemDbConfig {
  dbPath: string;
}

export class SystemDb {
  private db: Database | null = null;
  private readonly config: SystemDbConfig;

  constructor(config: SystemDbConfig) {
    this.config = config;
  }

  async init(): Promise<void> {
    if (this.config.dbPath.trim() === "") {
      throw new InternalError(
        "SystemDb dbPath cannot be empty",
        "SYSTEM_DB_INVALID_PATH",
      );
    }
    const encryptionKey = process.env["DB_ENCRYPTION_KEY"];
    try {
      let BetterSqlite3;
      if (encryptionKey !== undefined && encryptionKey !== "") {
        BetterSqlite3 = (await import("better-sqlite3-multiple-ciphers"))
          .default;
      } else {
        BetterSqlite3 = (await import("better-sqlite3")).default;
      }

      if (this.config.dbPath !== ":memory:") {
        await mkdir(dirname(this.config.dbPath), {
          recursive: true,
          mode: 0o700,
        });
      }

      this.db = new BetterSqlite3(this.config.dbPath);

      if (
        encryptionKey &&
        this.config.dbPath !== ":memory:" &&
        this.config.dbPath !== ""
      ) {
        this.db.pragma(buildSqlCipherKeyPragma(encryptionKey, "single"));
      }

      // Initialize schema
      this.initializeSchema(this.db);

      logger.info(`System database initialized at ${this.config.dbPath}`, {
        module: "SYSTEM_DB",
      });
    } catch (err) {
      this.closeOnInitFailure();
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeErr = new Error(
        redactString(redactEncryptionKeyInMessage(rawMsg, encryptionKey)),
      );
      logger.error(
        "Failed to initialize SystemDb. better-sqlite3 may not be installed.",
        {
          module: "SYSTEM_DB",
          error: safeErr,
        },
      );
      throw safeErr;
    }
  }

  private initializeSchema(db: Database): void {
    db.pragma("trusted_schema = OFF");
    db.pragma("busy_timeout = 5000");
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    db.pragma("foreign_keys = ON");

    const schemaVersion: unknown = db.pragma("user_version", { simple: true });
    if (
      typeof schemaVersion === "number" &&
      schemaVersion >= SYSTEM_DB_SCHEMA_VERSION
    ) {
      return;
    }

    const initializeInTx = db.transaction(() => {
      const txSchemaVersion: unknown = db.pragma("user_version", {
        simple: true,
      });
      if (
        typeof txSchemaVersion === "number" &&
        txSchemaVersion >= SYSTEM_DB_SCHEMA_VERSION
      ) {
        return;
      }

      db.exec(`
        CREATE TABLE IF NOT EXISTS audit_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          timestamp TEXT NOT NULL,
          requestId TEXT NOT NULL,
          tool TEXT NOT NULL,
          category TEXT NOT NULL,
          scope TEXT NOT NULL,
          user TEXT,
          durationMs INTEGER NOT NULL,
          success INTEGER NOT NULL,
          tokenEstimate INTEGER,
          error TEXT,
          argsJson TEXT,
          scopesJson TEXT,
          backupPath TEXT
        );

        DROP INDEX IF EXISTS idx_audit_logs_timestamp;
        DROP INDEX IF EXISTS idx_audit_logs_tool;
        DROP INDEX IF EXISTS idx_audit_logs_category;
        DROP INDEX IF EXISTS idx_audit_logs_success;
        DROP INDEX IF EXISTS idx_audit_logs_request_id;
        DROP INDEX IF EXISTS idx_metrics_snapshots_tool;

        CREATE INDEX IF NOT EXISTS idx_audit_logs_timestamp_id ON audit_logs(timestamp DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_request_id_ts ON audit_logs(requestId, timestamp DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_tool_ts ON audit_logs(tool, timestamp DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_category_ts ON audit_logs(category, timestamp DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_success_ts ON audit_logs(success, timestamp DESC, id DESC);

        CREATE TABLE IF NOT EXISTS metrics_snapshots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          timestamp TEXT NOT NULL,
          tool TEXT NOT NULL,
          calls INTEGER NOT NULL,
          errors INTEGER NOT NULL,
          p50 INTEGER NOT NULL,
          p95 INTEGER NOT NULL,
          p99 INTEGER NOT NULL,
          tokens INTEGER NOT NULL,
          inputTokens INTEGER,
          outputTokens INTEGER,
          total_duration_ms REAL NOT NULL DEFAULT 0
        );

        CREATE INDEX IF NOT EXISTS idx_metrics_snapshots_timestamp ON metrics_snapshots(timestamp);
      `);

      this.migrateMetricsSnapshotsSchemaCols(db);
      // [INVARIANT] Recreate covering index after column migration so legacy v1-v3 audit DBs upgrade cleanly and GROUP BY tool stays index-covered.
      db.exec(
        "DROP INDEX IF EXISTS idx_metrics_snapshots_tool_cov;\n" +
          "CREATE INDEX IF NOT EXISTS idx_metrics_snapshots_tool_cov ON metrics_snapshots(tool, calls, errors, tokens, inputTokens, outputTokens, total_duration_ms);",
      );
      db.pragma(`user_version = ${String(SYSTEM_DB_SCHEMA_VERSION)}`);
    });
    initializeInTx.immediate();
    db.pragma("optimize");
  }

  private migrateMetricsSnapshotsSchemaCols(db: Database): void {
    const parsedCols = TableInfoColsSchema.safeParse(
      db.pragma("table_info(metrics_snapshots)"),
    );
    if (!parsedCols.success || parsedCols.data.length === 0) return;

    const colNames = new Set(parsedCols.data.map((col) => col.name));

    if (!colNames.has("inputTokens")) {
      db.exec(
        "ALTER TABLE metrics_snapshots ADD COLUMN inputTokens INTEGER",
      );
    }
    if (!colNames.has("outputTokens")) {
      db.exec(
        "ALTER TABLE metrics_snapshots ADD COLUMN outputTokens INTEGER",
      );
    }
    if (!colNames.has("total_duration_ms")) {
      db.exec(
        "ALTER TABLE metrics_snapshots ADD COLUMN total_duration_ms REAL NOT NULL DEFAULT 0",
      );
    }
  }

  private closeOnInitFailure(): void {
    if (!this.db) return;
    try {
      this.db.close();
    } catch (closeErr) {
      logger.warning("Failed to close partially initialized SystemDb", {
        module: "SYSTEM_DB",
        error:
          closeErr instanceof Error ? closeErr : new Error(String(closeErr)),
      });
    } finally {
      this.db = null;
    }
  }

  getDb(): Database {
    if (!this.db) {
      throw new InternalError("SystemDb not initialized");
    }
    return this.db;
  }

  close(): void {
    if (this.db) {
      try {
        this.db.pragma("optimize");
      } catch {
        // Ignore optimize failure on read-only/closing handles
      }
      this.db.close();
      this.db = null;
    }
  }
}
