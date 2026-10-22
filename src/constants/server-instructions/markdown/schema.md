# Schema DDL Group

Tools for managing database schema and structure safely.

## Core Capabilities

- **Tables**: `sqlite_create_table`, `sqlite_list_tables`, `sqlite_describe_table`, `sqlite_drop_table`, `sqlite_alter_table`
- **Indexes**: `sqlite_get_indexes`, `sqlite_create_index`, `sqlite_drop_index`
- **Views**: `sqlite_create_view`, `sqlite_list_views`, `sqlite_drop_view`
- **Triggers**: `sqlite_list_triggers`, `sqlite_create_trigger`, `sqlite_drop_trigger`
- **Constraints**: `sqlite_list_constraints`
- **Sequences/Series**: `sqlite_generate_series`

## Best Practices

1. **Safety First**: Always verify table existence and contents before dropping tables or views.
2. **Migrations**: For complex multi-step schema changes, prefer using the `migration` group tools if tracking is enabled.
3. **Indexes**: When adding indexes, verify usage using `admin` group tools (`sqlite_index_stats`).
   - **System Protection**: Indexes prefixed with `sqlite_` (`RESERVED_NAME`), SpatiaLite system indexes (`SYSTEM_INDEX_PROTECTED`), and indexes targeting SQLite or SpatiaLite system tables (`SYSTEM_TABLE_PROTECTED`) are protected and cannot be created or dropped.
   - **Idempotency & Conflicts**: `sqlite_create_index` defaults to `ifNotExists: true`, returning `(no changes made)` when the index already exists on the target table (after validating columns/expressions) or `INDEX_EXISTS_ON_DIFFERENT_TABLE` if the index name is already used by another table.
   - **Determinism**: Time-dependent functions (`date('now')`, `julianday()`, `CURRENT_TIMESTAMP`, etc.) in index expressions or partial-index `condition` are rejected up-front with `NON_DETERMINISTIC_FUNCTION` (SQLite would otherwise accept them on an empty table and then fail every later write).
4. **Views**: Use views to encapsulate complex queries rather than hardcoding them into application code.
   - **System Protection**: System views (prefixed with `sqlite_` or SpatiaLite system views/prefixes like `views_geometry_columns`, `v_spatial_...`) are protected and cannot be created or dropped.
   - **Idempotency**: `sqlite_create_view` with `ifNotExists: true` returns an idempotent `(no changes made)` message when the view already exists.
   - **Eager Validation**: The view definition is resolved immediately after creation; references to missing tables/columns/functions return `INVALID_VIEW_DEFINITION` (with the SQLite detail) and nothing is persisted — a view being replaced is restored along with its triggers. (SQLite would otherwise accept the broken view and later fail unrelated DDL such as `ALTER TABLE`.)
5. **Triggers**: Use triggers for audit logging (e.g., tracking `updated_at` or creating history tables) and complex validation.
   - **Timing & Targets**: `INSTEAD OF` triggers are only valid on views. `BEFORE` and `AFTER` triggers are only valid on tables.
   - **Event Columns**: The `columns` (or `updateColumns`) parameter can only be specified for `UPDATE` triggers (`UPDATE OF ...`). Duplicate columns are de-duplicated case-insensitively.
   - **NEW/OLD References**: `NEW.<col>` / `OLD.<col>` references in `whenClause` and `body` are validated up-front: unknown columns return `COLUMN_NOT_FOUND`, and `OLD` in `INSERT` triggers or `NEW` in `DELETE` triggers return `INVALID_TRIGGER_REFERENCE` (SQLite would otherwise accept the trigger and then fail every later write on the table).
   - **System Protection**: System triggers prefixed with `ggi_` or `tmd_` (SpatiaLite) are protected and cannot be created or dropped.
   - **Idempotency**: `sqlite_create_trigger` with `ifNotExists: true` returns an idempotent `(no changes made)` message when the trigger already exists.
