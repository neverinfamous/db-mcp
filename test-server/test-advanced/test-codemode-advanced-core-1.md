# db-mcp Advanced Stress Testing: [core] (Part 1)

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

## Group Focus: core (Part 1)

### Code Mode Methods
- `sqlite.core.readQuery`
- `sqlite.core.writeQuery`
- `sqlite.core.createTable`
- `sqlite.core.describeTable`
- `sqlite.core.dropTable`
- `sqlite.core.getIndexes`
- `sqlite.core.createIndex`
- `sqlite.core.dropIndex`
- `sqlite.core.count`
- `sqlite.core.exists`
- `sqlite.core.upsert`
- `sqlite.core.batchInsert`
- `sqlite.core.truncate`

## Phase 1: Boundary Values & Empty States (batched)
**1.1 Empty Table Operations**
Create `stress_empty_table (id INTEGER PRIMARY KEY, name TEXT, value REAL)`, then test:
1. `sqlite.core.readQuery({query: "SELECT COUNT(*) AS n FROM stress_empty_table"})` → `{rows: [{n: 0}]}`
2. `sqlite.core.describeTable("stress_empty_table")` → valid schema with 3 columns
3. `sqlite.core.getIndexes({table: "stress_empty_table"})` → empty or primary key only
4. `sqlite.core.count({table: "stress_empty_table"})` → `{count: 0}`
5. `sqlite.core.exists({table: "stress_empty_table"})` → `{exists: false}` (no rows)

**1.2 Single-Row Table**
Insert one row: `(1, 'solo', 42.0)`, then:
6. `sqlite.core.readQuery({query: "SELECT * FROM stress_empty_table"})` → exactly 1 row
7. `sqlite.core.exists({table: "stress_empty_table"})` → `{exists: true}`
8. `sqlite.core.count({table: "stress_empty_table"})` → `{count: 1}`

**1.3 NULL-Heavy Data**
Insert 4 more rows: 3 with `name IS NULL AND value IS NULL`, 1 with actual values:
9. `sqlite.core.readQuery({query: "SELECT COUNT(*) AS n FROM stress_empty_table WHERE value IS NULL"})` → `{rows: [{n: 3}]}`
10. `sqlite.core.count({table: "stress_empty_table", column: "value"})` → 2 (non-null count)

## Phase 2: State Pollution & Idempotency (batched)
11. `sqlite.core.createTable(...)` → create `stress_cycle_table (id INTEGER PRIMARY KEY, data TEXT)`
12. `sqlite.core.createIndex({table: "stress_cycle_table", columns: ["data"], indexName: "stress_idx_cycle"})` → success
13. `sqlite.core.dropTable({table: "stress_cycle_table"})` → success
14. `sqlite.core.dropTable({table: "stress_cycle_table"})` → structured error or "not found"

## Phase 3: Error Message Quality (batched)
15. `sqlite.core.describeTable("nonexistent_table_xyz")` → error should mention table name
16. `sqlite.core.readQuery({query: "SELEKT * FROM test_products"})` → structured error with SQL syntax context
17. `sqlite.core.writeQuery("INSERT INTO test_products (id, name, price, category) VALUES (1, 'dup', 10.0, 'cat')")` → duplicate primary key error (id=1 exists)

## Phase 4: Large Payload & Truncation Verification (batched)
18. `sqlite.core.readQuery({query: "SELECT * FROM test_measurements"})` → exactly 50 rows (default limit applied), `nextCursor` provided
19. `sqlite.core.readQuery({query: "SELECT * FROM test_events LIMIT 100", stream: true, chunkSize: 10})` → returns rows successfully

### Final Cleanup
Drop all `stress_*` tables.
