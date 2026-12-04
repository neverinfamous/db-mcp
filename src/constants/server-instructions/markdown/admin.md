# db-mcp Help — Database Administration (26 tools) + Server Audit & Config (7 tools)

## Maintenance

```javascript
sqlite_integrity_check({ maxErrors: 10 }); // check for corruption
sqlite_optimize({ analyze: true, reindex: true }); // optimize performance
sqlite_vacuum(); // reclaim space in main DB and run ANALYZE
sqlite_vacuum({ analyze: false }); // reclaim space in main DB without running ANALYZE
sqlite_vacuum({ schema: "archive" }); // reclaim space in attached DB
sqlite_analyze({ table: "orders" }); // update statistics for query planner
sqlite_dbstat(); // storage stats (⚠️ summarize native-only; WASM returns counts only)
sqlite_reindex(); // rebuild all indexes
sqlite_reindex({ target: "idx_users_email" }); // rebuild specific index
sqlite_reindex({ target: "orders" }); // rebuild all indexes for a table
```

## Backup/Restore (Native only)

⚠️ Paths must be absolute and within explicitly authorized `ALLOWED_IO_ROOTS`.

```javascript
sqlite_backup({ targetPath: "/path/to/backup.db" });
sqlite_vacuum_into({ outputPath: "/path/to/compact.db" }); // create defragmented copy
sqlite_dump({ outputPath: "/path/to/dump.sql" }); // export SQL text dump
sqlite_verify_backup({ backupPath: "/path/to/backup.db" }); // check integrity without restoring
sqlite_restore({ sourcePath: "/path/to/backup.db" }); // ⚠️ WARNING: Replaces current database
sqlite_restore({ sourcePath: "/path/to/backup.db", allowTriggers: true }); // enable if you trust the backup file
```

## Server Management & Audit

```javascript
sqlite_server_config({ action: "set", setting: "logLevel", value: "debug" }); // get or update runtime server configuration
sqlite_audit_list_backups({ limit: 10, offset: 0 }); // list pre-mutation DDL snapshots
sqlite_audit_get_backup({ filename: "2025-01-01T00-00-00-000Z_sqlite_drop_table_users.snapshot.json.gz" }); // retrieve specific snapshot
sqlite_audit_diff_backup({ filename: "2025-01-01T00-00-00-000Z_sqlite_drop_table_users.snapshot.json.gz" }); // compare snapshot against live schema
sqlite_audit_restore_backup({ filename: "2025-01-01T00-00-00-000Z_sqlite_drop_table_users.snapshot.json.gz", dryRun: true }); // restore schema from snapshot
sqlite_audit_cleanup(); // apply retention policy and delete old snapshots
sqlite_audit_search({ tool: "sqlite_drop_table", limit: 10 }); // search and filter structured audit logs
```

## PRAGMA

```javascript
sqlite_pragma_settings({ pragma: "journal_mode" }); // get value
sqlite_pragma_settings({ pragma: "cache_size", value: 10000 }); // set value (restricted to specific safe pragmas)
sqlite_pragma_table_info({ table: "users" }); // column details
sqlite_pragma_database_list(); // list attached databases
sqlite_attach_database({ filepath: "/path/to/other.db", alias: "archive" }); // attach external DB (⚠️ Native only; subject to ALLOWED_IO_ROOTS)
sqlite_detach_database({ alias: "archive" }); // detach DB
sqlite_pragma_optimize(); // run PRAGMA optimize
```

## WAL Management

```javascript
sqlite_wal({ action: "status" }); // check current journal mode
sqlite_wal({ action: "enable" }); // switch to WAL mode
sqlite_wal({ action: "disable" }); // switch back to DELETE journal mode
sqlite_wal({ action: "checkpoint" }); // run default checkpoint
sqlite_wal({ action: "checkpoint", checkpointMode: "TRUNCATE" }); // checkpoint and truncate WAL file
```

## Index & Stats

- `sqlite_index_stats({ table: "orders" })` — stats for explicit indexes (excludes SQLite autoindexes by default, use `excludeSystemIndexes: false` to include)

## Virtual Tables

```javascript
sqlite_list_virtual_tables(); // list all FTS5, R-Tree, CSV tables
sqlite_list_virtual_tables({ pattern: "fts_%" }); // list virtual tables matching LIKE pattern

sqlite_virtual_table_info({ tableName: "articles_fts" }); // module and column info
sqlite_drop_virtual_table({ tableName: "old_fts", ifExists: true });
```

## Series Table

```javascript
// ⚠️ Creates a REGULAR table (not virtual) — use sqlite_drop_table to remove
// (For sequence generation without creating a table, use sqlite_generate_series in the schema group)
sqlite_create_series_table({ tableName: "numbers", start: 1, stop: 1000 });
```

## R-Tree (Native only)

```javascript
sqlite_create_rtree_table({ tableName: "locations_idx", dimensions: 2 }); // 2D: minX, maxX, minY, maxY
// Returns graceful error with wasmLimitation: true in WASM
```

## CSV Virtual Tables (Native only)

⚠️ Requires ABSOLUTE file paths that must fall within explicitly authorized `ALLOWED_IO_ROOTS`.

```javascript
sqlite_analyze_csv_schema({ filePath: "/absolute/path/to/data.csv" }); // analyze CSV structure
sqlite_create_csv_table({
  tableName: "csv_data",
  filePath: "/absolute/path/to/data.csv",
});
```
