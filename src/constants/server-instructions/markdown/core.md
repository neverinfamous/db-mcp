# db-mcp Help — Core Operations (13 tools)

## Basic Queries

- `sqlite_read_query({ query: "SELECT * FROM users LIMIT 10", cursor: "...", stream: true, chunkSize: 10, limit: 50 })` — execute SELECT, PRAGMA, EXPLAIN, or WITH statements. Supports `cursor` for offset-based pagination (returns `nextCursor`). The `limit` property enforces a maximum row count (default 50, max 2000). Set `stream: true` to return row-by-row chunks via progress notifications instead of full response buffering (requires client progressToken support; gracefully falls back if unavailable). **Agent Tip:** Avoid `SELECT *` on wide tables with large text/JSON columns to conserve token context; use `sqlite_describe_table` (or `PRAGMA table_info`) first and select specific columns.
- `sqlite_write_query({ query: "INSERT INTO users (name) VALUES ('Alice')" })` — execute INSERT, UPDATE, DELETE, or REPLACE. Supports `expectedVersion` for OCC.

## Versioning & Concurrency (OCC)

- `sqlite_enable_versioning({ table: "users" })` — add a `_version` column and an AFTER UPDATE trigger to enforce optimistic concurrency control on a table
- `sqlite_disable_versioning({ table: "users", ifExists: true })` — remove the `_version` column and concurrency trigger
- `sqlite_check_version({ table: "users", rowId: 1 })` — get the current `_version` of a row (use `conditions` instead of `rowId` for composite primary keys)
- `sqlite_conditional_update({ table: "users", conditions: [{ column: "id", operator: "=", value: 1 }], expectedVersion: 2, data: { name: "Bob" } })` — safely update a row, incrementing `_version` atomically. Returns `rowsAffected`, `currentVersion`, and `newVersion`. Will fail with structured `CONFLICT_ERROR` (category: `conflict`, `conflictType: "version_mismatch"`) if `expectedVersion` does not match.

## Convenience Tools (High-Level Data Operations)

- `sqlite_upsert({ table: "users", data: { id: 1, name: "Alice" }, conflictColumns: ["id"], updateColumns: ["name"], returning: true })` — insert or update a row using `ON CONFLICT` (or `REPLACE` fallback). Supports `returning: true` or array of columns, and `expectedVersion` for OCC.
- `sqlite_batch_insert({ table: "users", rows: [{ id: 1, name: "Alice" }, { id: 2, name: "Bob" }], returning: true })` — insert multiple rows in a single batch. Supports `returning: true` or array of columns.
- `sqlite_count({ table: "users", conditions: [{ column: "status", operator: "=", value: "active" }] })` — count rows in a table (faster than a full query)
- `sqlite_exists({ table: "users", conditions: [{ column: "email", operator: "=", value: "test@example.com" }] })` — check if a row exists (stops at first match)
- `sqlite_truncate({ table: "users", restartIdentity?: true })` — quickly delete all rows from a table (executes `DELETE FROM table`). Use `restartIdentity` to also clear `sqlite_sequence` for the table.
- `sqlite_date_add({ table: "users", column: "created_at", amount: 7, unit: "days", conditions: [{ column: "id", operator: "=", value: 1 }] })` — add or subtract time intervals from a date column. By default returns only the computed column; use `selectColumns` to return additional context.
- `sqlite_date_diff({ table: "users", column1: "ended_at", column2: "started_at", unit: "days", conditions: [{ column: "id", operator: "=", value: 1 }] })` — calculate the difference between two date columns. By default returns only the computed column; use `selectColumns` to return additional context.

## ⚠️ Core Gotchas

1. **sqlite_write_query**: DML only (INSERT/UPDATE/DELETE/REPLACE) — use `sqlite_read_query` for SELECT, and dedicated DDL tools for schema modifications.
2. **sqlite_upsert**: Always specify `conflictColumns` — without it, falls back to `REPLACE` which deletes and re-inserts the row, potentially losing columns not included in `data`.
3. **Optimistic Concurrency Control (OCC)**: When a table is versioned (`sqlite_enable_versioning`), you MUST supply `expectedVersion` to `sqlite_write_query`, `sqlite_upsert`, and `sqlite_conditional_update`. Omitting it will result in a `ConflictError` for `sqlite_write_query`/`sqlite_upsert` (or `ValidationError` for `sqlite_conditional_update`, where `expectedVersion` is required) to strictly prevent lost updates.
4. **sqlite_batch_insert**: Inconsistent column sets across rows are fully supported; the tool automatically groups rows by their column signatures into separate batches.
