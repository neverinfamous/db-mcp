---
name: sqlite
description: Production standards for SQLite and db-mcp usage (WAL mode, STRICT tables, foreign_keys=ON, ALLOWED_IO_ROOTS, WASM vs Native capabilities, and sqlite_execute_code safety). Use when designing schemas, querying SQLite, running db-mcp tools, or debugging locking/backup issues. Do NOT use for PostgreSQL, MySQL, Redis, or generic ORM migrations without SQLite.
license: MIT
metadata:
  author: db-mcp
  version: "2.1.0"
---

# SQLite & db-mcp Production Standards

SQLite provides lightweight, serverless SQL, but its defaults prioritize backward compatibility over production rigor. Adhere to these rules when writing SQLite SQL or calling `db-mcp`.

## Concurrency & Performance (Critical Mandates)

SQLite allows one writer at a time. Execute connection `PRAGMA` statements in strict startup order to prevent `SQLITE_BUSY` errors, schema evaluation hazards, and silent cascade failures:

1. **`PRAGMA trusted_schema = OFF;`** first on every read-only and read-write connection before schema checks.
2. **`PRAGMA busy_timeout = 5000;`** before switching journal modes so concurrent access waits cleanly instead of failing immediately.
3. **`PRAGMA journal_mode = WAL;`** on file-backed DBs (`sqlite_wal({ action: "enable" })`), keeping `-wal` and `-shm` sidecar files alongside the `.db` file.
4. **`PRAGMA synchronous = NORMAL;`**, **`PRAGMA foreign_keys = ON;`** (per-connection; `db-mcp` only sets it when `options.foreignKeys` is configured), and **`PRAGMA temp_store = MEMORY;`**.

- **Checkpoints**: Prevent unbounded WAL growth via `PRAGMA wal_checkpoint(TRUNCATE);` (`sqlite_wal({ action: "checkpoint", checkpointMode: "TRUNCATE" })`), verifying `busy === 0` (or `busy === false` from `sqlite_wal`) before running restore/migration steps.
- **Early Lock Acquisition**: Use `BEGIN IMMEDIATE;` (`sqlite_transaction_begin({ mode: "immediate" })`) to grab the write lock up front and avoid upgrade deadlocks.
- **Batch Multi-Row Writes**: Autocommit is ON by default; wrap multi-row inserts/updates in a single transaction (`sqlite_batch_insert` or `sqlite_transaction_execute`) for 10x–100x throughput over per-row commits.
- **Query Planner & Engine Updates (`SQLite 3.54+` / `better-sqlite3 13.2+`)**: Run `PRAGMA optimize;` (`sqlite_pragma_optimize`) post-migration or before closing connections, and verify hot queries with `EXPLAIN QUERY PLAN` after `ANALYZE`. Keep predicates SARGable (pair inequality partial indexes with matching unwrapped guards), prefer `UNION` over `SELECT DISTINCT ... OR` in multi-branch seed CTEs, bucket `IN (...)` binds (`<= 500`, or `JOIN json_each(?)`), project narrow columns with deterministic tie-breakers (e.g., `, id DESC`), and protect virtual-table shadow tables (`*_content`, `*_data`, `*_idx`, `*_docsize`, `*_config`, `*_rowids`, `*_chunks`, `*_vector_chunks*` for FTS5, RTree, `sqlite-vec`) from accidental `DROP TABLE` or direct writes. `SQLite 3.54.1` + `better-sqlite3 13.2.0` also adds Windows SRWL mutexes, no-op expression-index `UPDATE` optimization, `UNION ... LIMIT 1` & `IN (SELECT DISTINCT ...)` planner improvements, `ALTER TABLE` rejection of `ROWID`/`_ROWID_`/`OID` column add/drop/rename, `unsafeMode()` closed-DB throws, and `/proc/self/maps` musl detection.
- **Vacuum Disk Headroom**: Deleted data does not shrink the `.db` file; `VACUUM` (`sqlite_vacuum`) requires up to ~2x the database size in temporary disk space.

## Data Integrity & Type Safety

SQLite uses flexible type affinity and disables foreign keys by default.

- **Strict Typing**: Use `STRICT` on `CREATE TABLE` (`strict: true` in `sqlite_create_table`) to reject affinity coercion bugs; use `ANY` only when you intentionally need untyped storage inside a `STRICT` table.
- **Targeted Upserts Over `INSERT OR REPLACE`**: Prefer `INSERT ... ON CONFLICT DO UPDATE` or `INSERT OR IGNORE` plus targeted `UPDATE` over full-row `INSERT OR REPLACE` (which deletes and re-inserts rows, firing `ON DELETE CASCADE` and resetting omitted columns/rowids).
- **Schema Migrations**: Wrap multi-step table-rebuild migrations in `BEGIN IMMEDIATE;` (`CREATE TABLE new ...`, copy rows, `DROP TABLE old`, `ALTER TABLE new RENAME TO old`) with `PRAGMA foreign_keys = OFF` strictly scoped inside the transaction, and verify both `PRAGMA integrity_check;` and `PRAGMA foreign_key_check;` before `COMMIT`.
- **Date/Time & Booleans**: Store timestamps as ISO-8601 `TEXT` or Unix `INTEGER` epoch seconds, and booleans as `INTEGER` (`0`/`1`).
- **Safe Returning**: Use `RETURNING *` on `INSERT`/`UPDATE`/`DELETE` rather than `last_insert_rowid()`.

## db-mcp Runtime & Code Mode Conventions

- **Read Before Guessing**: Read `sqlite://help` (gotchas + Code Mode) and `sqlite://help/{group}` for group references (`core`, `json`, `text`, `stats`, `vector`, `geo`, `admin`, `transactions`, `introspection`, `migration`, `schema`, `performance`, `monitoring`).
- **WASM vs. Native**: Check `server_info` before relying on Native-only features. FTS5 (`sqlite_fts_*`), transactions (`sqlite_transaction_*`), SpatiaLite (`sqlite_spatialite_*`), native backups (`sqlite_backup`, `sqlite_restore`, `sqlite_vacuum_into`, `sqlite_dump`, `sqlite_verify_backup`), external-file `sqlite_attach_database` (WASM allows `':memory:'` and `''`), R-Tree, CSV virtual tables, and SQLCipher require Native `better-sqlite3` (`sqlite_hybrid_search` degrades to vector-only on WASM, and WASM `sql.js` returns structured `wasmLimitation: true` or omits unsupported tools). Window functions work on both backends (`sqlite_window_*` on Native; SQLite `OVER (...)` `sqlite_stats_window*` on WASM — both map to `sqlite.stats.window*` in Code Mode).
- **Code Mode Efficiency**: Prefer `sqlite_execute_code` with `sqlite.<group>.<method>()` for multi-step workflows, and pass `readonly: true` when no writes are intended.
- **Structured Output & Validation**: Expect structured `{ success, ... }` / `{ success: false, error, code, category, suggestion, recoverable }` JSON envelopes and `<database_output>` safety boundaries when handling untrusted table data (`sanitizePromptInjection()` also escapes incoming delimiter tags such as `<system>` and `<untrusted_remote_content>`).

## Security & Safety Gates

- **Defense-in-Depth PRAGMAs**: Set `PRAGMA trusted_schema = OFF;` on every connection, and pair `PRAGMA integrity_check;` with `PRAGMA foreign_key_check;` on verification/restore (`integrity_check` alone does not verify foreign keys).
- **Filesystem Sandbox**: Backup, restore, dump, attach, and CSV tools require explicit `ALLOWED_IO_ROOTS` (stdio defaults to empty / disabled) and block path traversal (`..`, encoded `%2e%2e`, null bytes, Win32 ADS/UNC/device names, symlinks).
- **Safe Backups**: NEVER copy an active `.db` file with OS file copy commands while writers are active. Use `sqlite_backup`, `sqlite_vacuum_into`, or the SQLite online backup API.
- **Parameterized SQL**: Never interpolate untrusted input into SQL strings; pass bound `params` to `sqlite_read_query` / `sqlite_write_query` and use `conditions` builders over raw `whereClause`.

