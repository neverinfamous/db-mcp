/**
 * Migration Tracking Schemas
 *
 * Input/output Zod schemas and utility functions for migration tools.
 */

import { createHash } from "node:crypto";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/classes.js";
import { rowNumber, rowString, rowStringOrNull } from "../../../../utils/row-accessors.js";
import {
  UNSAFE_FUNCTIONS,
  UNSAFE_PREFIX_PATTERN,
} from "../../../query-validation-constants.js";
import { scanAndValidateMigrationSql } from "./sql-scanner.js";

// =============================================================================
// Constants
// =============================================================================

export const MIGRATIONS_TABLE = "_mcp_migrations";

// =============================================================================
// Utilities
// =============================================================================

/**
 * Normalize a persisted migration status string (handles casing, whitespace,
 * and hyphens/spaces such as `'rolled-back'` or `'rolledback'`).
 */
export function normalizeMigrationStatus(status: string): string {
  const normalized = status.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return normalized === "rolledback" ? "rolled_back" : normalized;
}

/**
 * Normalize the `status` field of a migration tracking row if present.
 */
export function normalizeMigrationRowStatus(
  row: Record<string, unknown> | undefined,
): string {
  return row !== undefined ? normalizeMigrationStatus(rowString(row, "status")) : "";
}

/**
 * Map a raw SQLite row to a typed migration record.
 * Shared by record, apply, rollback, and history tools.
 */
export function toMigrationRecord(row: Record<string, unknown>): {
  id: number;
  version: string;
  description: string | null;
  appliedAt: string;
  appliedBy: string | null;
  migrationHash: string;
  sourceSystem: string | null;
  status: string;
  rolledBackAt: string | null;
} {
  const rawSource = rowStringOrNull(row, "source_system");
  return {
    id: rowNumber(row, "id", 0),
    version: rowString(row, "version"),
    description: rowStringOrNull(row, "description"),
    appliedAt: rowString(row, "applied_at"),
    appliedBy: rowStringOrNull(row, "applied_by"),
    migrationHash: rowString(row, "migration_hash"),
    sourceSystem: rawSource !== null ? rawSource.trim() || null : null,
    status: normalizeMigrationStatus(rowString(row, "status")),
    rolledBackAt: rowStringOrNull(row, "rolled_back_at"),
  };
}

/**
 * Hash migration SQL for dedup using SHA-256
 */
export function hashMigration(sql: string): string {
  // Normalize newlines to LF for cross-platform consistency
  const normalizedSql = sql.trim().replace(/\r\n?/g, '\n');
  return createHash("sha256").update(normalizedSql).digest("hex");
}

/**
 * Check if the migrations tracking table exists
 */
export async function isMigrationTableInitialized(
  adapter: SqliteAdapter,
): Promise<boolean> {
  const result = await adapter.executeReadQuery(
    `SELECT type, sql FROM main.sqlite_master WHERE name='${MIGRATIONS_TABLE}' COLLATE NOCASE`
  );
  if (result.rows && result.rows.length > 0) {
    const type = result.rows[0]?.["type"];
    const ddl = typeof result.rows[0]?.["sql"] === "string" ? result.rows[0]["sql"] : "";
    const isVirtual = /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(ddl);
    if (type !== "table" || isVirtual) {
      throw new ValidationError(
        `Migration initialization failed: an object named '${MIGRATIONS_TABLE}' exists but it is a ${isVirtual ? "virtual table" : String(type)}, not a table.`
      );
    }
    
    // Verify required columns on main schema explicitly so temp._mcp_migrations cannot shadow
    const columnsResult = await adapter.executeReadQuery(
      `PRAGMA main.table_info('${MIGRATIONS_TABLE}')`
    );
    
    if (columnsResult.rows) {
      const colNames = new Set(columnsResult.rows.map(r => r["name"]));
      const required = [
        "id", "version", "description", "migration_sql", "rollback_sql", 
        "migration_hash", "source_system", "applied_by", "applied_at", 
        "status", "rolled_back_at"
      ];
      
      const missing = required.filter(c => !colNames.has(c));
      if (missing.length > 0) {
        throw new ValidationError(
          `Migration initialization failed: the tracking table '${MIGRATIONS_TABLE}' exists but is malformed. Missing columns: ${missing.join(", ")}`
        );
      }
    }
    
    return true;
  }
  return false;
}

const ALLOWED_MIGRATION_VTABLE_MODULES = new Set([
  "fts3",
  "fts4",
  "fts5",
  "rtree",
  "rtree_i32",
  "geopoly",
]);

const MIGRATION_UNSAFE_FN_CALL_RE = new RegExp(
  `\\b(?:${Array.from(UNSAFE_FUNCTIONS).join("|")})\\s*\\(`,
);

const CREATE_TRIGGER_START_RE = /\bCREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\b/g;
const TRIGGER_END_RE = /(?:;|\bBEGIN)\s*END\b(?:\s*;)?/g;

function stripCreateTriggerBlocks(upperSql: string): string {
  CREATE_TRIGGER_START_RE.lastIndex = 0;
  let result = "";
  let cursor = 0;
  let startMatch: RegExpExecArray | null;
  while ((startMatch = CREATE_TRIGGER_START_RE.exec(upperSql)) !== null) {
    if (startMatch.index < cursor) continue;
    const bodyRegionStart = startMatch.index + startMatch[0].length;
    TRIGGER_END_RE.lastIndex = bodyRegionStart;
    const endMatch = TRIGGER_END_RE.exec(upperSql);
    if (!endMatch) {
      break;
    }
    result += upperSql.slice(cursor, startMatch.index) + ";";
    cursor = endMatch.index + endMatch[0].length;
    CREATE_TRIGGER_START_RE.lastIndex = cursor;
  }
  return cursor === 0 ? upperSql : result + upperSql.slice(cursor);
}

function assertNoDisallowedMigrationCommands(cleanSql: string): void {
  const upperSql = cleanSql.toUpperCase();
  // Remove CASE ... END blocks so they don't interfere with BEGIN ... END trigger matching.
  // Use a loop to correctly handle nested CASE statements, never crossing statement semicolons (;).
  let sqlWithoutCase = upperSql;
  let previous = "";
  while (sqlWithoutCase !== previous) {
    previous = sqlWithoutCase;
    sqlWithoutCase = sqlWithoutCase.replace(
      /\bCASE\b(?:(?!\bCASE\b|(?<!(?:\b(?:CASE|WHEN|THEN|ELSE|AND|OR|NOT|IS|IN|LIKE|GLOB|BETWEEN)|[.(,=<>!+\-*/|%&~])\s*)\bEND\b)[^;])*?(?<!(?:\b(?:CASE|WHEN|THEN|ELSE|AND|OR|NOT|IS|IN|LIKE|GLOB|BETWEEN)|[.(,=<>!+\-*/|%&~])\s*)\bEND\b/g,
      " __MCP_TOKEN__ ",
    );
  }
  const sqlWithoutTriggers = stripCreateTriggerBlocks(sqlWithoutCase);

  if (
    /(?:^|;)\s*ATTACH\b/.test(upperSql) ||
    /(?:^|;)\s*DETACH\b/.test(upperSql) ||
    /(?:^|;)\s*PRAGMA\b/.test(upperSql) ||
    /(?:^|;)\s*VACUUM\b/.test(upperSql) ||
    /(?:^|;)\s*BEGIN\b/.test(sqlWithoutTriggers) ||
    /(?:^|;)\s*COMMIT\b/.test(sqlWithoutTriggers) ||
    /(?:^|;)\s*END\b/.test(sqlWithoutTriggers) ||
    /(?:^|;)\s*ROLLBACK\b/.test(sqlWithoutTriggers) ||
    /(?:^|;)\s*SAVEPOINT\b/.test(sqlWithoutTriggers) ||
    /(?:^|;)\s*RELEASE\b/.test(sqlWithoutTriggers) ||
    /\bLOAD_EXTENSION\b/.test(upperSql) ||
    MIGRATION_UNSAFE_FN_CALL_RE.test(upperSql) ||
    UNSAFE_PREFIX_PATTERN.test(upperSql)
  ) {
    throw new ValidationError(
      `Migration validation failed: unauthorized command or function call (transaction control and pragmas are not allowed inside migrations)`,
    );
  }

  const tableRegex = new RegExp(`\\b${MIGRATIONS_TABLE.toUpperCase()}\\b`);
  if (tableRegex.test(upperSql)) {
    throw new ValidationError(
      `Migration validation failed: migration SQL cannot reference the tracking table '${MIGRATIONS_TABLE}'`,
    );
  }
}

/**
 * Validates migration SQL to prevent unauthorized commands
 */
export function validateMigrationSql(sql: string): void {
  const cleanSql = scanAndValidateMigrationSql(
    sql,
    MIGRATIONS_TABLE,
    ALLOWED_MIGRATION_VTABLE_MODULES,
  );
  assertNoDisallowedMigrationCommands(cleanSql);
}

/**
 * Mutex for serializing migration apply/rollback operations to prevent
 * race conditions with duplicate versions and overlapping savepoints.
 */
export class Mutex {
  private queue: (() => void)[] = [];
  private locked = false;

  async acquire(): Promise<() => void> {
    return new Promise((resolve) => {
      const release = (): void => {
        const next = this.queue.shift();
        if (next) {
          next();
        } else {
          this.locked = false;
        }
      };

      if (!this.locked) {
        this.locked = true;
        resolve(release);
      } else {
        this.queue.push(() => resolve(release));
      }
    });
  }
}

export const migrationMutex = new Mutex();
