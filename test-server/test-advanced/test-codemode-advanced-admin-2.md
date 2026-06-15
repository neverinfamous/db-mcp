# db-mcp Advanced Stress Testing: [admin] (Part 2)

> [!IMPORTANT]
> **Do not track progress in this file.** Track your test progress, coverage matrix, and findings in your internal task tracking system (artifact). However, you SHOULD edit this file to fix any factual errors, broken code, or incorrect assertions in the test prompts.
> If there are no changes/fixes, do not update UNRELEASED.md or create a memory-journal-mcp entry.
> **Adapter mode**: Call `list_adapters` at the start of testing to determine whether you are running against `native` or `wasm`. Apply the WASM Mode rules below if the adapter is `wasm`.

## WASM Mode

> When testing against a **WASM backend** (`sqlite-wasm` / sql.js): Tools marked `[NATIVE ONLY]` in the checklist are unavailable and should be skipped. All unmarked tools are fully WASM-compatible.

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

## Group Focus: admin (Part 2)

### Code Mode Methods
- `sqlite.admin.analyze`
- `sqlite.admin.optimize`
- `sqlite.admin.indexStats`
- `sqlite.admin.integrityCheck`
- `sqlite.admin.reindex`
- `sqlite.admin.attachDatabase`
- `sqlite.admin.detachDatabase`
- `sqlite.admin.wal`

## Phase 6: Index & Table Stats (batched)
1. `sqlite.admin.analyze({table: "test_orders"})` → success
2. `sqlite.admin.optimize()` → success
3. `sqlite.admin.indexStats({indexName: "idx_orders_status"})` → details
4. `sqlite.admin.integrityCheck()` → check passes
5. `sqlite.admin.reindex()` → full DB reindex
6. `sqlite.admin.reindex({target: "test_products"})` → table-specific reindex

## Phase 7: Attach / Detach Database (batched)
7. `sqlite.admin.attachDatabase({filepath: "C:\\Users\\chris\\Desktop\\db-mcp\\test-server\\test.db", alias: "stress_attached"})` → success
8. `sqlite.admin.detachDatabase({alias: "stress_attached"})` → success

## Phase 8: WAL mode (batched)
9. `sqlite.admin.wal({action: "status"})` → verify journalMode
10. `sqlite.admin.wal({action: "enable"})` → message if already enabled
11. `sqlite.admin.wal({action: "checkpoint", checkpointMode: "PASSIVE"})` → success

## Phase 9: Error Message Quality & WASM Boundaries
12. `sqlite.admin.createCsvTable({tableName: "stress_csv", filePath: "C:\\Windows\\System32\\system.csv"})` → structured error (ALLOWED_IO_ROOTS boundary rejection)
13. `sqlite.admin.attachDatabase({filepath: "../../../etc/passwd", alias: "evil"})` → structured error (path traversal)
14. WASM ONLY: verify backup/restore/verify, CSV, R-Tree, dump, and vacuumInto tools return `{success: false}` structured errors (not crashes).

### Final Cleanup
Drop all `stress_*` tables.
