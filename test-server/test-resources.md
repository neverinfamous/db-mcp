# db-mcp Resource Testing Plan

Please test all db-mcp resources (11 data + up to 14 help + 3 SEP-2640 bundled skills: `skill://sqlite/SKILL.md`, `skill://opentelemetry/SKILL.md`, and `skill://datadog/...` in `resources/list`) using the test database (`data/test.db`) and concisely report any issues.

## Resources to Test

| #   | Resource Name          | URI                          | Type      | Expected Data Source                       |
| --- | ---------------------- | ---------------------------- | --------- | ------------------------------------------ |
| 1   | sqlite_schema          | sqlite://schema              | Static    | Full schema via adapter.getSchema()        |
| 2   | sqlite_tables          | sqlite://tables              | Static    | Table list via adapter.listTables()        |
| 3   | sqlite_table_schema    | sqlite://table/{tableName}/schema | Templated | Specific table via adapter.describeTable() |
| 4   | sqlite_indexes         | sqlite://indexes             | Static    | All indexes via adapter.getAllIndexes()    |
| 5   | sqlite_views           | sqlite://views               | Static    | Views from sqlite_master                   |
| 6   | sqlite_health          | sqlite://health              | Static    | Connection health via adapter.getHealth()  |
| 7   | sqlite_meta            | sqlite://meta                | Static    | Adapter info, database_list, journal_mode  |
| 8   | sqlite_compile_options | sqlite://compile_options     | Static    | SQLite compile-time build options          |
| 9   | sqlite_pragma          | sqlite://pragma              | Static    | Runtime PRAGMA config snapshot             |
| 10  | sqlite_audit           | sqlite://audit               | Static    | Audit log access (if enabled)              |
| 11  | sqlite_metrics         | sqlite://metrics             | Static    | Streaming metrics, percentiles, token usage|

---

## Test Procedures

### 1. sqlite_schema — Full Database Schema

**URI:** `sqlite://schema`  
**Test:** Read the schema resource and verify it contains the baseline tables and view (`12` tables + `test_view_jsonb_docs`).

**Expected Output:**

- YAML (`text/yaml`) with table definitions including columns, types, and constraints
- **Note:** FTS5 virtual tables (`test_articles_fts` and shadow tables) are intentionally filtered out

---

### 2. sqlite_tables — List All Tables

**URI:** `sqlite://tables`  
**Test:** Read the tables resource and count entries.

**Expected Output:**

- YAML (`text/yaml`) list of baseline objects
- Lists **13 entries** (`12` tables + `1` view `test_view_jsonb_docs`; FTS5 virtual tables are filtered)
- Each entry should have: name, type, columns (array with full column definitions)

---

### 3. sqlite_table_schema — Table-Specific Schema (Templated)

**URI Template:** `sqlite://table/{tableName}/schema`  
**Tests:** Multiple table names to verify URI parsing.

**Test Cases:**

| URI                                       | Expected Result                           |
| ----------------------------------------- | ----------------------------------------- |
| `sqlite://table/test_products/schema`     | ✅ Returns 6 columns                      |
| `sqlite://table/test_orders/schema`       | ✅ Returns 7 columns                      |
| `sqlite://table/test_embeddings/schema`   | ✅ Returns 4 columns                      |
| `sqlite://table/nonexistent_table/schema` | ✅ Graceful error: "Table does not exist" |

**Expected Output per table:**

- Column definitions with names, types, nullability, default values
- Primary key information

---

### 4. sqlite_indexes — All Database Indexes

**URI:** `sqlite://indexes`  
**Test:** Read indexes resource.

**Expected Output:**

- YAML (`text/yaml`) grouped by table name
- Should include at minimum:
  - idx_orders_status on test_orders(status)
  - idx_orders_date on test_orders(order_date)
  - idx_products_category on test_products(category)
- Each index should have: name, tableName, columns, unique flag

---

### 5. sqlite_views — All Views

**URI:** `sqlite://views`  
**Test:** Read views resource.

**Expected Output:**

- YAML (`text/yaml`) list of view objects
- Pre-seeded `data/test.db` includes 1 view (`test_view_jsonb_docs`), and `reset-database.mjs` seeds 2 views (`test_view_jsonb_docs`, `test_json_docs`)
- Optionally: Create a test view, verify it appears, then clean up

**Optional Setup/Cleanup:**

```sql
-- Setup (if testing view detection)
CREATE VIEW test_view_order_summary AS
SELECT product_id, SUM(total_price) as total FROM test_orders GROUP BY product_id;
-- Cleanup
DROP VIEW IF EXISTS test_view_order_summary;
```

---

### 6. sqlite_health — Database Health

**URI:** `sqlite://health`  
**Test:** Read health resource.

**Expected Output:**

- YAML (`text/yaml`) with connection status information
- Should indicate: connected/healthy status
- May include: database path, backend type (sql.js for WASM, better-sqlite3 for native), version info

---

### 7. sqlite_meta — Database Metadata

**URI:** `sqlite://meta`  
**Test:** Read meta resource.

**Expected Output:**

- YAML (`text/yaml`) with:
  - `adapter` — Adapter info with backend type and capabilities
  - `database_list` — Attached databases (file paths redacted)
  - `journal_mode` — Should be `wal` or `delete`
- Full PRAGMA tuning snapshot (`page_count`, `page_size`, `synchronous`, `foreign_keys`, `wal_autocheckpoint`) is served by `sqlite://pragma`.

---

### 8. sqlite_compile_options — Compile-Time Options

**URI:** `sqlite://compile_options`  
**Test:** Read the compile options resource.

**Expected Output:**

- YAML (`text/yaml`) with an `options` array, `count`, and `highlights` array.
- Should contain fundamental build options (e.g., `THREADSAFE`).

---

### 9. sqlite_pragma — Runtime Configuration Snapshot

**URI:** `sqlite://pragma`  
**Test:** Read the pragma configuration resource.

**Expected Output:**

- YAML (`text/yaml`) with a `settings` object grouping configuration into categories (storage, performance, safety, behavior).
- Each setting should include `value`, `category`, and `description`.

---

### 10. sqlite_audit — Audit Trail Resource

**URI:** `sqlite://audit`  
**Test:** Read the audit resource (registered when `--audit-log` is configured; requires `admin` scope).

**Expected Output:**

- YAML (`text/yaml`) with recent audit log entries and session summary

---

### 11. sqlite_metrics — Observability Metrics

**URI:** `sqlite://metrics`  
**Test:** Read the metrics resource.

**Expected Output:**

- YAML (`text/yaml`) with streaming metrics summary
- Should include latency percentiles (e.g., p50, p95, p99) and token usage details

---

### 12. Help Resources — On-Demand Reference Documentation

**Test A — sqlite://help (always registered):**

Read `sqlite://help` and verify it contains critical reference content:

| Check                          | Expected                                       |
| ------------------------------ | ---------------------------------------------- |
| Resource exists                | ✅ Always registered regardless of tool filter |
| Contains "Server-Level Rules"  | ✅ Section header present                      |
| Contains "Code Mode API"       | ✅ Section header present                      |
| Contains "WASM vs Native"      | ✅ Comparison section present                  |
| Content is markdown            | ✅ mimeType: text/markdown                     |

**Test B — Group-specific help resources:**

Verify that group-specific help resources are only registered when the corresponding group is enabled. These tests depend on the `--tool-filter` configuration:

| Resource                    | URI                           | Registered When             |
| --------------------------- | ----------------------------- | --------------------------- |
| `sqlite_help_core`          | `sqlite://help/core`          | core group enabled          |
| `sqlite_help_json`          | `sqlite://help/json`          | json group enabled          |
| `sqlite_help_text`          | `sqlite://help/text`          | text group enabled          |
| `sqlite_help_stats`         | `sqlite://help/stats`         | stats group enabled         |
| `sqlite_help_vector`        | `sqlite://help/vector`        | vector group enabled        |
| `sqlite_help_geo`           | `sqlite://help/geo`           | geo group enabled           |
| `sqlite_help_admin`         | `sqlite://help/admin`         | admin group enabled         |
| `sqlite_help_transactions`  | `sqlite://help/transactions`  | transactions group enabled  |
| `sqlite_help_introspection` | `sqlite://help/introspection` | introspection group enabled |
| `sqlite_help_migration`     | `sqlite://help/migration`     | migration group enabled     |
| `sqlite_help_schema`        | `sqlite://help/schema`        | schema group enabled        |
| `sqlite_help_performance`   | `sqlite://help/performance`   | performance group enabled   |
| `sqlite_help_monitoring`    | `sqlite://help/monitoring`    | monitoring group enabled    |

If a group-specific help resource is available, read it and verify it contains relevant tool reference content (tool names, parameters, usage notes).

> **Note:** Help resources are tested via Playwright (`tests/e2e/help-resources.spec.ts`) and MCP SDK calls across tool filter configurations.

**Test C — Tool Annotations (`openWorldHint`, `idempotentHint`):**

Call `tools/list` and verify that tools accurately report `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint` in their annotations. `openWorldHint` should be `true` for tools that interact with the external file system (e.g., `ADMIN_FS`, `WRITE_FS`) or execute arbitrary logic (`CODEMODE`), and `false` for all standard database operations.

| Check                               | Expected                                        |
| ----------------------------------- | ----------------------------------------------- |
| All tools have `annotations` object | ✅ Present on every tool                        |
| `openWorldHint` values              | `true` for FS/CodeMode tools, `false` otherwise |
| `idempotentHint` values             | Explicitly defined on every tool                |

---

### 13. Resource Subscriptions & Live Updates

> **Note:** Resource subscriptions are fully supported over both HTTP and STDIO transports. Although the STDIO transport operates statelessly (no persistent `sessionId`), the server explicitly manages it as a singleton session to enable live update notifications.

**Test A — Valid Subscriptions:**

Subscribe to the dynamic schema resources and verify the server accepts the subscription.

| Action                                             | Expected Result             |
| -------------------------------------------------- | --------------------------- |
| Subscribe to `sqlite://schema`                     | ✅ Success (empty response) |
| Subscribe to `sqlite://tables`                     | ✅ Success (empty response) |
| Subscribe to `sqlite://table/test_products/schema` | ✅ Success (empty response) |
| Subscribe to `sqlite://health`                     | ✅ Success (empty response) |

**Test B — Live Update Notifications:**

Once subscribed, mutate the database schema and verify the server emits an `notifications/resources/updated` event.

| Action                                                                  | Expected Notification Payload                                                                         |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Create a new table using `sqlite_create_table` (`test_live_sub`)        | Event fired with `uri: sqlite://schema`, `sqlite://tables`, and `sqlite://table/.../schema`           |
| Add a column using `sqlite_alter_table` (`test_products.sub_test TEXT`) | Event fired with `uri: sqlite://schema`, `sqlite://tables`, and `sqlite://table/test_products/schema` |
| Cleanup: Drop table using `sqlite_drop_table` (`test_live_sub`)         | Event fired with `uri: sqlite://schema`, `sqlite://tables`, and `sqlite://table/.../schema`           |
| Wait up to 60 seconds (background health polling)                       | Event fired with `uri: sqlite://health`                                                               |

**Test C — Invalid Subscriptions:**

Attempt to subscribe to static or non-subscribable resources.

| Action                              | Expected Result                     |
| ----------------------------------- | ----------------------------------- |
| Subscribe to `sqlite://meta`        | ❌ Error: Resource not subscribable |
| Subscribe to `sqlite://help`        | ❌ Error: Resource not subscribable |
| Subscribe to `sqlite://invalid_uri` | ❌ Error: Resource URI is not subscribable |

**Test D — Unsubscribe:**

| Action                                       | Expected Result                       |
| -------------------------------------------- | ------------------------------------- |
| Unsubscribe from `sqlite://schema`           | ✅ Success (empty response)           |
| Mutate database (e.g. `sqlite_create_table`) | ❌ No notification should be received |

---

## Verification Plan

### Execution Method

Use live MCP resource reads via the `read_resource` tool against the running sqlite MCP server.

### Test Commands

For manual data validation, use the `read_resource` tool:

```
# Resources being tested use the read_resource tool with:
# ServerName: "db-mcp"
# Uri: "<resource-uri>"
```

For testing subscription mechanics and tool annotations, execute the automated Playwright/Vitest specs:

```bash
# From project root:
pnpm exec playwright test tests/e2e/resources.spec.ts --workers=1
pnpm exec vitest run tests/adapters/tool-annotations.test.ts
```

### Pass/Fail Criteria

| Symbol | Meaning                                        |
| ------ | ---------------------------------------------- |
| ✅     | Resource returns expected data structure       |
| ❌     | Resource errors or returns unexpected format   |
| ⚠️     | Unexpected behavior or improvement opportunity |
| 📦     | Response payload is larger than necessary      |

---

## Summary

| Metric                    | Value                                        |
| ------------------------- | -------------------------------------------- |
| Data resources to test    | 11                                           |
| Help resources to test    | 1 (sqlite://help) + up to 13 group-specific  |
| Static resources          | 10                                           |
| Templated resources       | 1 (sqlite_table_schema with URI parameter)   |
| Protocol validation tests | 2 (help resource content + tool annotations) |
| Error cases to test       | 1 (nonexistent table in template)            |
| Bundled skills (SEP-2640) | 3 (`sqlite`, `opentelemetry`, `datadog`; see `tests/bundled-skills.test.ts`) |

---

## Design Notes

- **FTS5 Table Filtering:** FTS5 virtual tables (`*_fts`) and shadow tables (`*_fts_*`) are intentionally hidden from `sqlite_schema` and `sqlite_tables` resources. This keeps table listings clean since shadow tables are internal implementation details. FTS5 tables are still fully accessible via `sqlite_fts_*` tools.
