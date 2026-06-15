# db-mcp Advanced Stress Testing: [json] (Part 2)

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

## Group Focus: json (Part 2)

### Code Mode Methods
- `sqlite.json.storageInfo`
- `sqlite.json.normalizeColumn`
- `sqlite.json.insert`
- `sqlite.json.update`
- `sqlite.json.select`
- `sqlite.json.query`
- `sqlite.json.validatePath`
- `sqlite.json.merge`
- `sqlite.json.analyzeSchema`
- `sqlite.json.createJsonCollection`
- `sqlite.json.securityScan`
- `sqlite.json.diff`

## Phase 5: Query & Filters Stress (batched)
1. `sqlite.json.query({table: "test_jsonb_docs", column: "doc", filterPaths: {"$.type": "article"}})` → 4 rows
2. `sqlite.json.query({table: "test_jsonb_docs", column: "doc", filterPaths: {"$.type": "article", "$.author": "Alice"}, selectPaths: ["$.title", "$.views"]})` → 1 row
3. `sqlite.json.select({table: "test_jsonb_docs", column: "doc", selectPaths: ["$.title"]})` → all titles

## Phase 6: Merge Conflict Behavior (batched)
4. Insert test rows into `stress_json_test`: row 2 = `{"a": 1, "b": {"c": 2}}`, row 3 = `{"a": [1, 2]}`
5. `sqlite.json.merge({table: "stress_json_test", column: "tags", mergeData: {"b": {"d": 3}}, whereClause: "id = 2"})` → deep merge
6. `sqlite.json.merge({table: "stress_json_test", column: "tags", mergeData: {"a": [3, 4]}, whereClause: "id = 3"})` → arrays replaced

## Phase 7: Management & Security Stress (batched)
7. `sqlite.json.createJsonCollection({tableName: "stress_json_collection", idColumn: "id", dataColumn: "data"})` → success
8. `sqlite.json.analyzeSchema({table: "test_jsonb_docs", column: "doc"})` → type inference for keys
9. `sqlite.json.storageInfo({table: "test_jsonb_docs", column: "doc"})` → avgSize, jsonb stats
10. `sqlite.json.normalizeColumn({table: "stress_json_test", column: "tags"})` → success
11. `sqlite.json.securityScan({table: "test_jsonb_docs", column: "doc"})` → scan result with `riskLevel`
12. Create `stress_json_inject` with suspicious rows (`<script>`, `' OR 1=1`) → `sqlite.json.securityScan` → detection

## Phase 8: JSON Diff Edge Cases (batched)
13. `sqlite.json.diff({table: "test_jsonb_docs", column: "doc", path1: "$.type", path2: "$.nonexistent"})` → `identical: false`
14. `sqlite.json.diff({table: "test_jsonb_docs", column: "doc", path1: "$.missing_1", path2: "$.missing_2"})` → both null/missing, `identical: true`

## Phase 9: Error Message Quality (batched)
15. `sqlite.json.validatePath({path: ""})` → report behavior for empty path
16. `sqlite.json.query({table: "nonexistent_table_xyz", column: "doc", filterPaths: {}})` → structured error

### Final Cleanup
Drop all `stress_*` tables.
