# db-mcp Advanced Stress Testing: [admin] (Part 1)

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

> **CSV testing**: Use absolute path `C:\Users\chris\Desktop\db-mcp\test-server\sample.csv`.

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

## Group Focus: admin (Part 1)

### Code Mode Methods
- `sqlite.admin.createView`
- `sqlite.admin.listViews`
- `sqlite.admin.dropView`
- `sqlite.admin.listVirtualTables`
- `sqlite.admin.virtualTableInfo`
- `sqlite.admin.dropVirtualTable`
- `sqlite.admin.createCsvTable`
- `sqlite.admin.analyzeCsvSchema`
- `sqlite.admin.createRtreeTable`
- `sqlite.admin.createSeriesTable`
- `sqlite.admin.generateSeries`
- `sqlite.admin.backup`
- `sqlite.admin.restore`
- `sqlite.admin.verifyBackup`
- `sqlite.admin.dump` `[NATIVE ONLY]`
- `sqlite.admin.vacuumInto`
- `sqlite.admin.pragmaCompileOptions`
- `sqlite.admin.pragmaDatabaseList`
- `sqlite.admin.pragmaOptimize`
- `sqlite.admin.pragmaSettings`
- `sqlite.admin.pragmaTableInfo`
- `sqlite.admin.dbstat`
- `sqlite.admin.vacuum`

## Phase 1: View Lifecycle Stress (batched)
1. `sqlite.admin.createView({viewName: "stress_view_orders", selectQuery: "SELECT product_id, COUNT(*) as cnt FROM test_orders GROUP BY product_id"})` → success
2. `sqlite.admin.listViews()` → verify `stress_view_orders` present
3. `sqlite.admin.dropView({viewName: "stress_view_orders"})` → success
4. `sqlite.admin.dropView({viewName: "stress_view_orders"})` → structured error or "not found"

## Phase 2: Virtual Table & Extensions Edge Cases (batched)
5. `sqlite.admin.createRtreeTable({tableName: "stress_rtree_test", dimensions: 2})` → success
6. `sqlite.admin.listVirtualTables()` → verify `stress_rtree_test` present
7. `sqlite.admin.virtualTableInfo({tableName: "stress_rtree_test"})` → correct module and column info
8. `sqlite.admin.dropVirtualTable({tableName: "stress_rtree_test"})` → success
9. `sqlite.admin.virtualTableInfo({tableName: "nonexistent_vtable_xyz"})` → structured error
10. `sqlite.admin.createSeriesTable({tableName: "stress_series", start: 1, stop: 10, step: 1})` → success
11. `sqlite.admin.dropVirtualTable({tableName: "stress_series"})` → success
12. `sqlite.admin.analyzeCsvSchema({filePath: "C:\\Users\\chris\\Desktop\\db-mcp\\test-server\\sample.csv"})` → inferred types
13. `sqlite.admin.createCsvTable({tableName: "stress_csv", filePath: "C:\\Users\\chris\\Desktop\\db-mcp\\test-server\\sample.csv"})` → success
14. `sqlite.admin.dropVirtualTable({tableName: "stress_csv"})` → success
15. `sqlite.admin.generateSeries({start: 1, stop: 100, step: 1})` → 100 values

## Phase 3: Backup & Restore Integrity (batched)
> Use absolute path: `C:\Users\chris\Desktop\db-mcp\test-server\stress-backup.db`
16. `sqlite.admin.backup({targetPath: "C:\\Users\\chris\\Desktop\\db-mcp\\test-server\\stress-backup.db"})` → success
17. `sqlite.admin.verifyBackup({backupPath: "C:\\Users\\chris\\Desktop\\db-mcp\\test-server\\stress-backup.db"})` → integrity verified
18. `sqlite.admin.restore({sourcePath: "C:\\Users\\chris\\Desktop\\db-mcp\\test-server\\stress-backup.db"})` → success
19. `sqlite.admin.dump({outputPath: "C:\\Users\\chris\\Desktop\\db-mcp\\test-server\\stress-dump.sql"})` → success `[NATIVE ONLY]`
20. `sqlite.admin.vacuumInto({outputPath: "C:\\Users\\chris\\Desktop\\db-mcp\\test-server\\stress-vacuum.db"})` → success

## Phase 4: Pragma Edge Cases (batched)
21. `sqlite.admin.pragmaCompileOptions({filter: "THREAD"})` → filtered result subset
22. `sqlite.admin.pragmaDatabaseList()` → list databases
23. `sqlite.admin.pragmaSettings({pragma: "journal_mode"})` → `{value: "wal"}`
24. `sqlite.admin.pragmaTableInfo({table: "test_orders"})` → details
25. `sqlite.admin.pragmaOptimize()` → run optimization

## Phase 5: DBStat & Vacuum (batched)
26. `sqlite.admin.dbstat({tableName: "test_orders"})` → storage details
27. `sqlite.admin.vacuum()` → success

### Final Cleanup
Remove generated backup/dump files.
