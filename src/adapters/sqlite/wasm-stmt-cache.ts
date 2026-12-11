/**
 * Bounded LRU prepared-statement cache for `sql.js` WASM Database handles.
 */

import type { BindParams, Database, Statement } from "sql.js";

const MAX_WASM_STMT_CACHE = 64;

interface WasmDbCacheEntry {
  stmts: Map<string, Statement>;
  lastKey: string | undefined;
}

const wasmStmtCache = new WeakMap<Database, WasmDbCacheEntry>();
const wasmLastRowIdStmtCache = new WeakMap<Database, Statement>();

/**
 * Free all cached prepared statements for a `sql.js` Database handle.
 * Must be called before `db.close()` or after DDL schema changes.
 */
export function clearWasmStatementCache(db: Database): void {
  const cache = wasmStmtCache.get(db);
  if (cache !== undefined) {
    for (const stmt of cache.stmts.values()) {
      try {
        stmt.free();
      } catch {
        // Ignore already-freed statement
      }
    }
    cache.stmts.clear();
    cache.lastKey = undefined;
  }
  const rowIdStmt = wasmLastRowIdStmtCache.get(db);
  if (rowIdStmt !== undefined) {
    wasmLastRowIdStmtCache.delete(db);
    try {
      rowIdStmt.free();
    } catch {
      // Ignore already-freed statement
    }
  }
}

export function acquireWasmStatement(
  db: Database,
  sql: string,
  normalizedParams: BindParams | undefined,
): { stmt: Statement; cached: boolean } {
  let cache = wasmStmtCache.get(db);
  const existing = cache?.stmts.get(sql);
  if (existing !== undefined && cache !== undefined) {
    if (cache.lastKey !== sql) {
      cache.stmts.delete(sql);
      cache.stmts.set(sql, existing);
      cache.lastKey = sql;
    }
    if (normalizedParams !== undefined) {
      existing.bind(normalizedParams);
    }
    return { stmt: existing, cached: true };
  }
  const stmt = db.prepare(sql);
  const canCache =
    typeof stmt.reset === "function" &&
    typeof stmt.bind === "function" &&
    typeof stmt.free === "function";
  if (normalizedParams !== undefined) {
    stmt.bind(normalizedParams);
  }
  if (!canCache) {
    return { stmt, cached: false };
  }
  if (cache === undefined) {
    cache = { stmts: new Map(), lastKey: undefined };
    wasmStmtCache.set(db, cache);
  }
  if (cache.stmts.size >= MAX_WASM_STMT_CACHE) {
    const oldestKey = cache.stmts.keys().next().value;
    if (oldestKey !== undefined) {
      const oldestStmt = cache.stmts.get(oldestKey);
      cache.stmts.delete(oldestKey);
      try {
        oldestStmt?.free();
      } catch {
        // Ignore already-freed statement
      }
    }
  }
  cache.stmts.set(sql, stmt);
  cache.lastKey = sql;
  return { stmt, cached: true };
}

export function releaseWasmStatement(
  db: Database,
  sql: string,
  stmt: Statement,
  cached: boolean,
  threw: boolean,
): void {
  if (!cached || threw) {
    if (cached) {
      const entry = wasmStmtCache.get(db);
      if (entry !== undefined) {
        entry.stmts.delete(sql);
        if (entry.lastKey === sql) entry.lastKey = undefined;
      }
    }
    try {
      stmt.free();
    } catch {
      // Ignore already-freed statement
    }
    return;
  }
  try {
    stmt.reset();
  } catch {
    const entry = wasmStmtCache.get(db);
    if (entry !== undefined) {
      entry.stmts.delete(sql);
      if (entry.lastKey === sql) entry.lastKey = undefined;
    }
    try {
      stmt.free();
    } catch {
      // Ignore already-freed statement
    }
  }
}

export function readCachedLastInsertId(db: Database): number | undefined {
  try {
    let stmt = wasmLastRowIdStmtCache.get(db);
    if (stmt === undefined) {
      stmt = db.prepare("SELECT last_insert_rowid()");
      if (typeof stmt.reset === "function") {
        wasmLastRowIdStmtCache.set(db, stmt);
      }
    } else {
      stmt.reset();
    }
    if (stmt.step()) {
      const row = stmt.get();
      const val = row[0];
      if (!wasmLastRowIdStmtCache.has(db)) {
        stmt.free();
      } else {
        stmt.reset();
      }
      return val !== undefined ? Number(val) : undefined;
    }
    if (!wasmLastRowIdStmtCache.has(db)) {
      stmt.free();
    } else {
      stmt.reset();
    }
    return undefined;
  } catch {
    wasmLastRowIdStmtCache.delete(db);
    return undefined;
  }
}
