import type { Database } from "better-sqlite3";
import { z } from "zod";
import { logger } from "../utils/logger/index.js";
import { dirname } from "path";
import { mkdirSync } from "fs";
import { InternalError } from "../utils/errors/classes.js";
import { redactString } from "../utils/redaction.js";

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
        mkdirSync(dirname(this.config.dbPath), { recursive: true });
      }

      this.db = new BetterSqlite3(this.config.dbPath);

      if (
        encryptionKey &&
        this.config.dbPath !== ":memory:" &&
        this.config.dbPath !== ""
      ) {
        const escapedKey = encryptionKey.replace(/'/g, "''");
        this.db.pragma(`key = '${escapedKey}'`);
      }

      // Initialize schema
      this.initializeSchema(this.db);

      logger.info(`System database initialized at ${this.config.dbPath}`, {
        module: "SYSTEM_DB",
      });
    } catch (err) {
      this.closeOnInitFailure();
      let rawMsg = err instanceof Error ? err.message : String(err);
      if (encryptionKey !== undefined && encryptionKey !== "") {
        const escapedKey = encryptionKey.replace(/'/g, "''");
        rawMsg = rawMsg
          .replaceAll(escapedKey, "[REDACTED]")
          .replaceAll(encryptionKey, "[REDACTED]");
      }
      const safeErr = new Error(redactString(rawMsg));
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

        CREATE INDEX IF NOT EXISTS idx_audit_logs_timestamp ON audit_logs(timestamp);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_request_id ON audit_logs(requestId);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_tool ON audit_logs(tool);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_category ON audit_logs(category);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_success ON audit_logs(success);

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
          outputTokens INTEGER
        );

        CREATE INDEX IF NOT EXISTS idx_metrics_snapshots_timestamp ON metrics_snapshots(timestamp);
        CREATE INDEX IF NOT EXISTS idx_metrics_snapshots_tool ON metrics_snapshots(tool);
      `);

    this.migrateMetricsSnapshotsSchema(db);
  }

  private migrateMetricsSnapshotsSchema(db: Database): void {
    const migrate = db.transaction(() => {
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
    });
    migrate.immediate();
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
      this.db.close();
      this.db = null;
    }
  }
}
