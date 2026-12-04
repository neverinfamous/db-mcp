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
   - **Schema-Qualified Names**: An unquoted `prefix.name` (e.g. `sqlite_create_table({ table: "aux.t" })`, `sqlite_alter_table` `rename_table` `newName`) must use an attached schema (`main`, `temp`, or an `ATTACH` alias); an unknown prefix returns `DATABASE_NOT_FOUND` instead of silently creating a table literally named `prefix.name`. To create a literal dotted name, quote it: `'"zz.t"'`. Every schema tool reports unknown schemas/aliases as `DATABASE_NOT_FOUND` — including the drop tools with `ifExists: true` (`ifExists` only suppresses a missing object, never a missing database).
   - **ALTER TABLE ADD COLUMN**: `type` may include `NOT NULL`, `CHECK (...)`, `COLLATE name`, `REFERENCES parent(col) [ON DELETE ...]`, `CONSTRAINT name`, and `GENERATED ALWAYS AS (expr) [VIRTUAL]`. `PRIMARY KEY`, `UNIQUE`, and `STORED` generated columns are not allowed by SQLite in ADD COLUMN (`SQLITE_LIMITATION`); `DEFAULT` belongs in `defaultValue`. Malformed or unsafe types return `INVALID_COLUMN_TYPE` / `INVALID_EXPRESSION`.
   - **Constraints**: `sqlite_list_constraints` returns `foreignKeys` grouped per constraint (`columns` / `referencedColumns` arrays; `null` = implicit parent PK) and `uniqueIndexes` with `origin` (`pk` PRIMARY KEY, `u` UNIQUE constraint, `c` CREATE UNIQUE INDEX) and `partial` (true = `WHERE`-filtered index, uniqueness is NOT table-wide).
2. **Migrations**: For complex multi-step schema changes, prefer using the `migration` group tools if tracking is enabled.
3. **Indexes**: When adding indexes, verify usage using `admin` group tools (`sqlite_index_stats`).
   - **System Protection**: Indexes prefixed with `sqlite_` (`RESERVED_NAME`), SpatiaLite system indexes (`SYSTEM_INDEX_PROTECTED`), and indexes targeting SQLite or SpatiaLite system tables (`SYSTEM_TABLE_PROTECTED`) are protected and cannot be created or dropped.
   - **Idempotency & Conflicts**: `sqlite_create_index` defaults to `ifNotExists: true`, returning `(no changes made)` when the index already exists on the target table (after validating columns/expressions) or `INDEX_EXISTS_ON_DIFFERENT_TABLE` if the index name is already used by another table.
   - **Determinism**: Time-dependent functions (`date('now')`, `julianday()`, `CURRENT_TIMESTAMP`, etc.) in index expressions or partial-index `condition` are rejected up-front with `NON_DETERMINISTIC_FUNCTION` (SQLite would otherwise accept them on an empty table and then fail every later write).
4. **Views**: Use views to encapsulate complex queries rather than hardcoding them into application code.
   - **System Protection**: System views (prefixed with `sqlite_` or SpatiaLite system views/prefixes like `views_geometry_columns`, `v_spatial_...`) are protected and cannot be created or dropped.
   - **Idempotency**: `sqlite_create_view` with `ifNotExists: true` returns an idempotent `(no changes made)` message when the view already exists.
   - **Eager Validation**: The view definition is resolved immediately after creation; references to missing tables/columns/functions return `INVALID_VIEW_DEFINITION` (with the SQLite detail) and nothing is persisted — a view being replaced is restored along with its triggers. (SQLite would otherwise accept the broken view and later fail unrelated DDL such as `ALTER TABLE`.)
   - **Replacing Views with Triggers**: With `replace: true`, existing `INSTEAD OF` triggers are re-created on the new view. If a trigger references a `NEW.<col>` / `OLD.<col>` that the new SELECT no longer exposes, the replacement is rolled back (original view + triggers kept) and `INVALID_TRIGGER_REFERENCE` names the trigger — drop/recreate the trigger or keep the column.
   - **Dropping Views with Dependents**: SQLite drops a view even if other views still SELECT from it. `sqlite_drop_view` then probes those dependents and, if any no longer resolve, returns `warning` + `brokenDependents` (qualified names). Drop or recreate them promptly — broken views make later `ALTER TABLE` fail with `SCHEMA_CORRUPTION`. The view's `INSTEAD OF` triggers are dropped with it.
5. **Triggers**: Use triggers for audit logging (e.g., tracking `updated_at` or creating history tables) and complex validation.
   - **Timing & Targets**: `INSTEAD OF` triggers are only valid on views. `BEFORE` and `AFTER` triggers are only valid on tables.
   - **Event Columns**: The `columns` (or `updateColumns`) parameter can only be specified for `UPDATE` triggers (`UPDATE OF ...`). Duplicate columns are de-duplicated case-insensitively.
   - **NEW/OLD References**: `NEW.<col>` / `OLD.<col>` references in `whenClause` and `body` are validated up-front: unknown columns return `COLUMN_NOT_FOUND`, and `OLD` in `INSERT` triggers, `NEW` in `DELETE` triggers, or unquoted `NEW.*` / `OLD.*` wildcards return `INVALID_TRIGGER_REFERENCE` (SQLite would otherwise accept the trigger and then fail every later write on the table).
   - **System Protection**: System triggers prefixed with `ggi_` or `tmd_` (SpatiaLite) are protected and cannot be created or dropped.
   - **Idempotency**: `sqlite_create_trigger` with `ifNotExists: true` returns an idempotent `(no changes made)` message when the trigger already exists.
