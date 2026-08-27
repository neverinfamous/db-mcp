---
name: sqlite
version: 1.0.0
tags:
  - "agent-skill"
description: |
  Enforced meta-cognitive rules and production configurations for SQLite development.
  Triggers on: "SQLite", "sqlite3", "better-sqlite3", "WAL mode", "PRAGMA".
---

# SQLite Production Standards

SQLite provides lightweight, serverless SQL, but its default configurations are extremely permissive and optimized for backwards compatibility rather than production rigor.

Any AI agent interacting with or scaffolding SQLite databases MUST adhere to the following strict guidelines to prevent catastrophic concurrency failures, silent data corruption, or locking issues.

## Concurrency & Performance (Critical Mandates)

SQLite only permits one writer at a time. To prevent random `SQLITE_BUSY` errors and enable high-performance read-while-writing:

- **Enable WAL Mode**: You must execute `PRAGMA journal_mode=WAL;` immediately upon connection. Ensure the `-wal` and `-shm` sidecar files are managed alongside the main `.db` file.
- **Checkpoints**: To prevent the WAL file from growing indefinitely, configure background checkpoints (e.g., `PRAGMA wal_checkpoint(TRUNCATE);`) during low traffic.
- **Configure Timeouts**: Set `PRAGMA busy_timeout=5000;` so writers wait up to 5 seconds before failing.
- **Early Lock Acquisition**: Use `BEGIN IMMEDIATE;` to grab the write lock early and prevent deadlocks in read-then-write batch patterns.
- **Synchronization**: `PRAGMA synchronous=NORMAL;` provides the best balance of safety and speed while in WAL mode.
- **Memory Mapping**: Set `PRAGMA mmap_size` (e.g., `PRAGMA mmap_size=30000000000;`) to heavily accelerate read operations.
- **Query Planner Stats**: Run `PRAGMA optimize;` periodically or just before closing a connection to maintain query performance statistics without manual index tuning.

## Data Integrity & Type Safety

SQLite's default type system uses "Type Affinity" (it will happily accept the string "hello" in an `INTEGER` column) and ignores foreign keys.

- **Foreign Keys**: You MUST execute `PRAGMA foreign_keys=ON;` on every single new database connection. It is not persisted. Without this, `ON DELETE CASCADE` fails silently.
- **Strict Typing**: For all new tables, you MUST append `STRICT` to the `CREATE TABLE` statement (e.g., `CREATE TABLE users (...) STRICT;`) to enforce real data types.
  - *Tip*: In `STRICT` mode, use the `ANY` type to explicitly bypass type-affinity and guarantee values are preserved exactly as inserted.
- **Date/Time Handling**: There is no native DATE/TIME type. Standardize on `TEXT` (ISO8601) or `INTEGER` (Unix timestamp).
- **Booleans**: Do not use `BOOLEAN`. Use `INTEGER` (0/1). `TRUE` and `FALSE` are just aliases.

## Schema Modifications & Transactions

- **Alter Table Limitations**: `ALTER TABLE` is extremely limited. To perform complex schema migrations, you must wrap the operation in a transaction: create a new table, copy the data over, drop the old table, and rename the new one.
- **Batch Modifying**: Autocommit is ON by default. If you are inserting or modifying multiple rows, you MUST batch them in a transaction (`BEGIN; ... COMMIT;`) to achieve 10x-100x speedups.
- **The RETURNING Clause**: When generating IDs or default values on write, ALWAYS use the `RETURNING *` (or specific columns) clause on your `INSERT`, `UPDATE`, or `DELETE` statements. Do NOT use `last_insert_rowid()`.

## Maintenance & Ecosystem

- **MCP Integration (db-mcp)**: Whenever possible, interact with SQLite databases using the project's native `db-mcp` server. It provides safe, full-featured access and schema intelligence optimized for agent tooling.
- **Vacuuming**: Deleted data does not shrink the `.db` file. After bulk deletes, run `VACUUM;` to reclaim space. Ensure the host system has at least 2x the database size in temporary disk space.
- **Edge Replication**: Tools like **Litestream** (for S3 streaming backups) and **LiteFS/Cloudflare D1** are 2026 standards for edge replication.
- **Vector Search**: For local-first AI workloads, use extensions like `sqlite-vec` (ANN search) rather than spinning up standalone vector databases.

## Security & Safety Gates

- **Backup Safety (CRITICAL)**: NEVER blindly copy an open `.db` file using standard OS commands, as it will corrupt if a write is in progress. Use the `.backup` command in the CLI, the native backup API, or `VACUUM INTO 'backup.db'`.
- **Untrusted Input**: Never interpolate untrusted user input directly into SQL strings. Always use parameterized queries.
