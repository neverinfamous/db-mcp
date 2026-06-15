# db-mcp Advanced Stress Testing: [core] (Part 2)

> [!IMPORTANT]
> **Do not track progress in this file.** Track your test progress, coverage matrix, and findings in your internal task tracking system (artifact). However, you SHOULD edit this file to fix any factual errors, broken code, or incorrect assertions in the test prompts.
> If there are no changes/fixes, do not update UNRELEASED.md or create a memory-journal-mcp entry.
> **Adapter mode**: Call `list_adapters` at the start of testing to determine whether you are running against `native` or `wasm`. Apply the WASM Mode rules below if the adapter is `wasm`.

## WASM Mode

> When testing against a **WASM backend** (`sqlite-wasm` / sql.js): All tools are fully WASM-compatible.

## Setup & Pre-requisites

**Step 1:** Confirm you read the server help content sourced from `C:\Users\chris\Desktop\db-mcp\src\constants\server-instructions\gotchas.md` using `view_file` (not grep or search).

**Step 2:** Please conduct an exhaustive test of the tool group specified in the checklist below using live MCP server tool calls directly.

**Step 3:** Update `UNRELEASED.md`, `code-map.md`, and create a `memory-journal-mcp` entry summarizing fixes.

> [!WARNING]
> **Stale Build Issues:** The MCP server runs from the compiled `dist/` directory, NOT `src/`.

> **Note**: If temp tables are present from a previous test pass, it's because the database is locked. Ignore them. Use existing `test_*` tables for read operations.

### Test Schema Reference

> See `code-map.md` for the complete test database schema.

## Reporting Format

- ❌ **Fail**: Tool errors or produces incorrect results
- ⚠️ **Issue**: Unexpected behavior or improvement opportunity
- 📦 **Payload**: Unnecessarily large response that should be optimized
- ✅ **Confirmed**: (Use inline only during testing; omit from Final Summary)

## Testing Requirements & Error Standards

> [!CAUTION]
> **Zero tolerance for raw MCP errors.** ANY response that is a raw MCP error is a **bug that must be reported and fixed**.

1. **Test Realism**: Test each tool with realistic inputs.
2. **Error Path Testing**: For **every** tool, test at least **two** invalid inputs:
   - (a) A domain error (e.g., non-existent table).
   - (b) An **empty parameters test** (call the tool with `{}`).
3. **Output Schema Testing**: For **every** tool that has an `outputSchema`, confirm that at least one valid happy-path call returns a structured JSON response.
4. **Wrong-Type Coercion**: For every tool with optional numeric parameters (e.g., `limit`), call the tool with `param: "abc"` (string instead of number).

### Structured Error Response Pattern

```json
{
  "success": false,
  "error": "Human-readable error message",
  "code": "VALIDATION_ERROR",
  "category": "validation",
  "recoverable": false
}
```

## Naming & Cleanup

- **Temporary tables/views**: `temp_*` or `stress_*` prefix

---

## Group Focus: core (Part 2)

### Code Mode Methods
- `sqlite.core.listTables`
- `sqlite.core.dateAdd`
- `sqlite.core.dateDiff`
- `sqlite.core.listTriggers`
- `sqlite.core.listConstraints`
- `sqlite.core.alterTable`
- `sqlite.core.createTrigger`
- `sqlite.core.dropTrigger`
- `sqlite.core.enableVersioning`
- `sqlite.core.disableVersioning`
- `sqlite.core.checkVersion`
- `sqlite.core.conditionalUpdate`

## Phase 5: Trigger & Constraint Edge Cases (batched)
1. `sqlite.core.createTable({table: "stress_trigger_table", columns: [{name: "id", type: "INTEGER", primaryKey: true}, {name: "val", type: "INTEGER"}]})` → success
2. `sqlite.core.createTrigger({name: "stress_trg_b_ins", table: "stress_trigger_table", event: "INSERT", timing: "BEFORE", body: "SELECT 1;"})` → success
3. `sqlite.core.listTriggers({table: "stress_trigger_table"})` → verify trigger appears
4. `sqlite.core.dropTable({table: "stress_trigger_table"})` → success (drops table and triggers)
5. `sqlite.core.createTable({table: "stress_constraints_table", columns: [{name: "id", type: "INTEGER", primaryKey: true}, {name: "pid", type: "INTEGER"}], foreignKeys: [{column: "pid", targetTable: "test_products", targetColumn: "id"}]})` → success
6. `sqlite.core.listConstraints({table: "stress_constraints_table"})` → verify PK and FK detected

## Phase 6: Date Math Edge Cases (batched)
7. `sqlite.core.dateAdd({table: "test_events", column: "event_date", amount: -9999, unit: "years"})` → should handle extreme negative dates
8. `sqlite.core.dateDiff({table: "test_events", column1: "event_date", column2: "invalid_date_col", unit: "days"})` → structured error

## Phase 7: ALTER TABLE Edge Cases (batched)
9. Create `stress_alter_table (id INTEGER PRIMARY KEY, name TEXT)`
10. `sqlite.core.alterTable({table: "stress_alter_table", operation: "add_column", column: "ts", type: "TEXT", nullable: true, defaultValue: "CURRENT_TIMESTAMP"})` → success
11. `sqlite.core.alterTable({table: "stress_alter_table", operation: "add_column", column: "bad_pk", type: "INTEGER PRIMARY KEY"})` → structured error (SQLITE_LIMITATION)

## Phase 8: Versioning Edge Cases (batched)
12. Create `stress_version_table (id INTEGER PRIMARY KEY, name TEXT)`
13. `sqlite.core.enableVersioning({table: "stress_version_table"})` → success
14. Insert row with id=1, name='test'.
15. `sqlite.core.checkVersion({table: "stress_version_table", id: 1})` → gets version (should be 1)
16. `sqlite.core.conditionalUpdate({table: "stress_version_table", id: 1, expectedVersion: 1, updates: {name: 'test2'}})` → success
17. `sqlite.core.conditionalUpdate({table: "stress_version_table", id: 1, expectedVersion: 1, updates: {name: 'test3'}})` → error (version mismatch, expected 1 but db has 2)
18. `sqlite.core.disableVersioning({table: "stress_version_table"})` → success

### Final Cleanup
Drop all `stress_*` tables.
