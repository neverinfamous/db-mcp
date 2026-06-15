# db-mcp Advanced Stress Testing: [introspection] (Part 1)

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

## Group Focus: introspection (Part 1)

### Code Mode Methods
- `sqlite.introspection.dependencyGraph`
- `sqlite.introspection.topologicalSort`
- `sqlite.introspection.cascadeSimulator`
- `sqlite.introspection.schemaSnapshot`
- `sqlite.introspection.constraintAnalysis`
- `sqlite.introspection.storageAnalysis`
- `sqlite.introspection.indexAudit`

## Phase 1: Graph Analysis Edge Cases (batched)
1. `sqlite.introspection.dependencyGraph({})` → full graph. Verify edge `test_orders → test_products` present.
2. `sqlite.introspection.dependencyGraph({includeRowCounts: false})` → verify rowCount omitted.
3. Verify `stats.rootTables` and `stats.leafTables` are populated and disjoint.
4. `sqlite.introspection.topologicalSort({direction: "create"})` → `test_products` BEFORE `test_orders`
5. `sqlite.introspection.topologicalSort({direction: "drop"})` → `test_orders` BEFORE `test_products`
6. Verify both directions list the same set of tables (just reordered)
7. `sqlite.introspection.cascadeSimulator({table: "test_products"})` → affectedTables includes `test_orders`
8. `sqlite.introspection.cascadeSimulator({table: "test_measurements"})` → empty (leaf table)
9. `sqlite.introspection.cascadeSimulator({table: "test_orders"})` → empty

## Phase 2: Schema Snapshot Completeness (batched)
10. `sqlite.introspection.schemaSnapshot({})` → full snapshot (≥11 tables, ≥4 indexes)
11. `sqlite.introspection.schemaSnapshot({sections: ["indexes"]})` → only indexes section. Tables absent.
12. `sqlite.introspection.schemaSnapshot({sections: ["tables", "indexes"]})` → both sections present
13. `sqlite.introspection.schemaSnapshot({compact: true})` → tables present but columns arrays absent
14. `sqlite.introspection.schemaSnapshot({compact: false})` → column details present

## Phase 3: Constraint Analysis Stress (batched)
15. `sqlite.introspection.constraintAnalysis({})` → all tables analyzed. Verify summary format.
16. `sqlite.introspection.constraintAnalysis({checks: ["unindexed_fk"]})` → only unindexed FK findings.
17. `sqlite.introspection.constraintAnalysis({table: "test_users"})` → only test_users findings.
18. `sqlite.introspection.constraintAnalysis({table: "nonexistent_table_xyz"})` → structured error

## Phase 4: Storage Analysis & Index Audit Depth (batched)
19. `sqlite.introspection.storageAnalysis({})` → verify totalSizeBytes = pageSize × totalPages
20. `sqlite.introspection.storageAnalysis({})` → tables sorted by size descending
21. `sqlite.introspection.storageAnalysis({includeTableDetails: false})` → tables absent.
22. `sqlite.introspection.storageAnalysis({limit: 3})` → top 3 tables.
23. `sqlite.introspection.indexAudit({})` → flag `idx_orders_status` as redundant.
24. `sqlite.introspection.indexAudit({})` → redundantOf points to `idx_orders_status_date`
25. `sqlite.introspection.indexAudit({})` → check for `missing_fk_index` on `test_orders.product_id`
26. `sqlite.introspection.indexAudit({recommendComposite: true, queriesToAnalyze: ["SELECT * FROM test_users WHERE email = 'test@example.com' AND created_at > '2023-01-01'"]})` → missing_composite_index
27. `sqlite.introspection.indexAudit({table: "test_products"})` → only test_products findings. `idx_products_category` NOT redundant.
28. `sqlite.introspection.indexAudit({table: "test_measurements"})` → 200 rows, no finding expected.

### Final Cleanup
All tools read-only — no cleanup needed.
