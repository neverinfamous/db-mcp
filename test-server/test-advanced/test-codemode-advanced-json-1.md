# db-mcp Advanced Stress Testing: [json] (Part 1)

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

## Group Focus: json (Part 1)

### Code Mode Methods
- `sqlite.json.valid`
- `sqlite.json.extract`
- `sqlite.json.set`
- `sqlite.json.remove`
- `sqlite.json.type`
- `sqlite.json.arrayLength`
- `sqlite.json.arrayAppend`
- `sqlite.json.keys`
- `sqlite.json.each`
- `sqlite.json.groupArray`
- `sqlite.json.groupObject`
- `sqlite.json.pretty`
- `sqlite.json.jsonbConvert`

## Phase 1: Deep JSON Operations (batched)
1. `sqlite.json.extract({table: "test_jsonb_docs", column: "doc", path: "$.nested.level1.level2", whereClause: "id = 4"})` → `"deep value"`
2. `sqlite.json.extract({table: "test_jsonb_docs", column: "doc", path: "$.nested.level1.nonexistent", whereClause: "id = 4"})` → null or empty
3. `sqlite.json.type({table: "test_jsonb_docs", column: "doc", path: "$.views", whereClause: "id = 1"})` → `"integer"`
4. `sqlite.json.type({table: "test_jsonb_docs", column: "doc", path: "$.nested", whereClause: "id = 4"})` → `"object"`

## Phase 2: Array & Object Manipulation Edge Cases (batched)
5. `sqlite.json.arrayLength({table: "test_jsonb_docs", column: "tags", whereClause: "id = 3"})` → 3
6. Create `stress_json_test` with a row containing `tags = '[]'` → `sqlite.json.arrayLength` → 0
7. `sqlite.json.each` on an empty array → 0 expanded rows
8. `sqlite.json.arrayAppend({table: "stress_json_test", column: "tags", path: "$", value: "\"new\"", whereClause: "id = 1"})` → success
9. `sqlite.json.keys({table: "test_jsonb_docs", column: "doc", path: "$", whereClause: "id = 1"})` → list of root keys
10. `sqlite.json.groupArray({table: "test_jsonb_docs", column: "doc", path: "$.type"})` → JSON array of types
11. `sqlite.json.groupObject({table: "test_jsonb_docs", keyColumn: "id", valueColumn: "doc", valuePath: "$.title"})` → JSON object mapping id to title

## Phase 3: Format & Validation (batched)
12. `sqlite.json.valid({json: "{\"a\": 1}"})` → `{valid: true}`
13. `sqlite.json.valid({json: "{\"a\": 1"})` → `{valid: false}`
14. `sqlite.json.pretty({table: "test_jsonb_docs", column: "doc", whereClause: "id = 1"})` → formatted JSON string
15. `sqlite.json.jsonbConvert({table: "test_jsonb_docs", column: "doc", whereClause: "id = 1"})` → Blob format representation

## Phase 4: Write Operation Safety (batched)
16. Insert 3 JSON documents into `stress_json_test` → perform `sqlite.json.set`, `sqlite.json.remove` → verify mutations

### Final Cleanup
Drop all `stress_*` tables. Confirm `test_jsonb_docs` row count is still 6 and contents unchanged.
