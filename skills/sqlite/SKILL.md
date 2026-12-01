---
name: sqlite
description: Production standards for SQLite and db-mcp usage (WAL mode, STRICT tables, foreign_keys=ON, ALLOWED_IO_ROOTS, WASM vs Native capabilities, and sqlite_execute_code safety). Use when designing schemas, querying SQLite, running db-mcp tools, or debugging locking/backup issues. Do NOT use for PostgreSQL, MySQL, Redis, or generic ORM migrations without SQLite.
license: MIT
metadata:
  author: db-mcp
  version: "2.0.0"
---

# SQLite & db-mcp Production Standards

SQLite provides lightweight, serverless SQL, but its defaults prioritize backward compatibility over production rigor. Adhere to these rules when writing SQLite SQL or calling `db-mcp`.

## Concurrency & Performance (Critical Mandates)

SQLite allows one writer at a time. To prevent `SQLITE_BUSY` errors and enable concurrent reads during writes:

- **Enable WAL Mode**: Execute `PRAGMA journal_mode=WAL;` on file-backed DBs (`sqlite_wal({ action: "enable" })`). Keep `-wal` and `-shm` sidecar files together with the `.db` file.
- **Checkpoints**: Prevent unbounded WAL growth via `PRAGMA wal_checkpoint(TRUNCATE);` (`sqlite_wal({ action: "checkpoint", checkpointMode: "TRUNCATE" })`), verifying `busy === 0` (or `busy === false` from `sqlite_wal`) before running restore/migration steps.
- **Configure Timeouts**: Set `PRAGMA busy_timeout=5000;` so writers wait before failing.
- **Early Lock Acquisition**: Use `BEGIN IMMEDIATE;` (`sqlite_transaction_begin({ mode: "immediate" })`) to avoid write-lock upgrade deadlocks.
- **Synchronization**: `PRAGMA synchronous=NORMAL;` balances durability and throughput under WAL mode.
- **Batch Multi-Row Writes**: Autocommit is ON by default; wrap multi-row inserts/updates in a single transaction (`sqlite_batch_insert` or `sqlite_transaction_execute`) for 10x–100x throughput over per-row commits.
- **Query Planner Stats**: Run `PRAGMA optimize;` (`sqlite_pragma_optimize`) before closing connections or after bulk schema/data changes.
- **Vacuum Disk Headroom**: Deleted data does not shrink the `.db` file; `VACUUM` (`sqlite_vacuum`) requires up to ~2x the database size in temporary disk space.

## Data Integrity & Type Safety

SQLite uses flexible type affinity and disables foreign keys by default.

- **Foreign Keys**: Execute `PRAGMA foreign_keys=ON;` on every connection (`db-mcp` only sets it when `options.foreignKeys` is configured; default SQLite and standalone connections keep it `OFF` unless executed explicitly).
- **Strict Typing**: Use `STRICT` on `CREATE TABLE` (`strict: true` in `sqlite_create_table`) to reject affinity coercion bugs; use `ANY` only when you intentionally need untyped storage inside a `STRICT` table.
- **Schema Migrations**: Because `ALTER TABLE` is limited, wrap complex table changes in a transaction (`CREATE TABLE new ...`, copy rows, `DROP TABLE old`, `ALTER TABLE new RENAME TO old`).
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

