# db-mcp Help — Migration Tracking (6 tools)

⚠️ Must call `sqlite.migration.migrationInit()` before using any other migration tool — it creates the tracking table.

```javascript
// Initialize tracking table (idempotent — safe to call multiple times)
sqlite.migration.migrationInit();

// Apply migration: executes SQL and records atomically. If SQL fails, a tracking record is still created with status 'failed'
// SHA-256 dedup — submitting the same SQL twice is rejected as a duplicate
sqlite.migration.migrationApply({
  version: "2024-01-15-add-users",
  description: "Create users table",
  sql: "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE)",
  rollbackSql: "DROP TABLE users",
  sourceSystem: "agent",
  appliedBy: "ai-assistant",
});

// Record externally-applied migration (does NOT execute the SQL)
sqlite.migration.migrationRecord({
  version: "2024-01-10-initial",
  description: "Initial schema (pre-existing)",
  sql: "CREATE TABLE orders (...)",
  sourceSystem: "manual",
  appliedAt: "2024-01-10T08:00:00Z" // Optional: record the original application date
});

// Rollback by ID or version — requires rollbackSql to have been recorded
sqlite.migration.migrationRollback({ version: "2024-01-15-add-users" });
sqlite.migration.migrationRollback({ id: 3, dryRun: true }); // preview SQL without executing

// Query history with filters and pagination
sqlite.migration.migrationHistory({ status: "applied", limit: 10 });
sqlite.migration.migrationHistory({ sourceSystem: "agent", compact: true }); // compact omits hash and source system

// Summary: latest version, counts by status, unique source systems
sqlite.migration.migrationStatus();
```

## ⚠️ Gotchas

- Rollback requires `rollbackSql` to have been provided when the migration was recorded/applied
- Migration group is **opt-in** — not included by default. Enable via `--tool-filter` flag: use `dev-schema` (core+introspection+migration+codemode) or `full` (all groups)

