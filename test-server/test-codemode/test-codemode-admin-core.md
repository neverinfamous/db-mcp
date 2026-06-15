# db-mcp Code Mode Testing: [admin-core]

> [!IMPORTANT]
> **Do not track progress in this file.** Track your test progress, coverage matrix, and findings in your internal task tracking system (artifact). However, you SHOULD edit this file to fix any factual errors, broken code, or incorrect assertions in the test prompts.
> If there are no changes/fixes, do not update UNRELEASED.md or create a memory-journal-mcp entry.
> **Adapter mode**: Call `list_adapters` at the start of testing to determine whether you are running against `native` or `wasm`. Apply the WASM Mode rules below if the adapter is `wasm`.

## WASM Mode

> When testing against a **WASM backend** (`sqlite-wasm` / sql.js): Tools marked `[NATIVE ONLY]` in the checklist are unavailable and should be skipped. All unmarked tools are fully WASM-compatible.

## Setup & Pre-requisites

**Step 1:** Confirm you read the server help content sourced from `C:\Users\chris\Desktop\db-mcp\src\constants\server-instructions\gotchas.md` using `view_file` (not grep or search) — to understand documented behaviors, edge cases, and response structures for this tool group.

**Step 2:** Please conduct an exhaustive test of the tool group specified in the checklist below using live MCP server tool calls directly — not scripts/terminal.

**Step 3:** The agent should update `C:\Users\chris\Desktop\db-mcp\UNRELEASED.md`, update `C:\Users\chris\Desktop\db-mcp\test-server\code-map.md` if appropriate, and create a `memory-journal-mcp` entry summarizing the changes/fixes.

> [!WARNING]
> **Stale Build Issues:** The MCP server runs from the compiled `dist/` directory, NOT `src/`. If you encounter inexplicable behavior (e.g., tools executing old logic or throwing validation errors for things already fixed in the source code), the server might be running a stale build. Check if the compiled code in `dist/` matches the source code in `src/`. If out of sync, stop and instruct the user to run `npm run build` and restart the server before continuing testing.

> **Note**: If temp tables are present from a previous test pass, it's because the database is locked. Ignore them. Use existing `test_*` tables for read operations.

### Test Schema Reference

> See [`code-map.md`](file:///C:/Users/chris/Desktop/db-mcp/test-server/code-map.md) for the complete test database schema (`test_*` tables).

> **CSV testing**: Use `C:\Users\chris\Desktop\db-mcp\test-server\sample.csv` (columns: id, name, category, price, quantity, created_at). **Absolute paths only** — relative paths resolve from IDE CWD.

## Reporting Format

- ❌ **Fail**: Tool errors or produces incorrect results (include error message)
- ⚠️ **Issue**: Unexpected behavior or improvement opportunity
- 📦 **Payload**: Unnecessarily large response that should be optimized — **blocking, equally important as ❌ bugs**. Oversized payloads waste LLM context window tokens and degrade downstream tool-calling quality. Report the response size in KB and suggest a concrete optimization.
- ✅ **Confirmed**: (Use inline only during testing; omit from Final Summary)

### Error Message Quality Rating

| Level                                  | Verdict |
| -------------------------------------- | ------- |
| 5 - Excellent (name + code + context)  | ✅      |
| 4 - Good (name)                        | ✅      |
| 3 - Adequate (raw SQLite, informative) | ⚠️      |
| 2 - Poor (no object name)              | ⚠️      |
| 1 - Useless (generic)                  | ❌      |

## Testing Requirements & Error Standards

> [!NOTE]
> **Tool Availability & Code Mode**: The `sqlite_execute_code` tool is globally injected and always available across all test groups for multi-step test logic or setup. However, if a test step requires a setup tool from a _different_ group (e.g., `sqlite_write_query`) that is missing from the active MCP registry due to injection scoping, do not fail the group. Use `sqlite_execute_code`, existing seed data, or backups if possible, note the missing tool as an expected ⚠️ finding, and proceed with testing.

> [!IMPORTANT]
> **Testing Code Mode**: Do NOT write test scripts to the filesystem. Pass your JavaScript snippets directly to the `sqlite_execute_code` tool's `code` parameter. Do NOT wrap your tests in monolithic `try/catch` blocks that suppress or transform the server's natural error output. You must allow the server to return its native structured error responses so you can evaluate them against the standards below.

> [!CAUTION]
> **Zero tolerance for raw MCP errors.** ANY response that is a raw MCP error (e.g., `-32602`, or a raw text string wrapped in `isError: true` with no `success` field) is a **bug that must be reported and fixed** — never an acceptable design choice, SDK limitation, or expected behavior. If you see one, report it as ❌ immediately. Do not rationalize it as "the SDK rejecting at the boundary" or "by design for range-constrained params." The handler MUST catch it.
>
> ⚠️ **ARCHITECTURAL NOTE — `isError: true` rules for tools with `outputSchema`**: The MCP SDK uses `isError` to decide whether to validate `structuredContent` against the `outputSchema`. Getting this wrong causes either raw `-32602` crashes or valid responses wrapped in error frames. **This is now handled automatically by the server framework in `tools.ts`**, but as a tester, you must verify the SDK output matches this rule:
>
> | Response         | `isError: true` | SDK behavior                                              | Verdict                                |
> | ---------------- | --------------- | --------------------------------------------------------- | -------------------------------------- |
> | `success: true`  | **Absent**      | Validates `structuredContent` → passes                    | ✅ Correct                             |
> | `success: true`  | **Present**     | Skips validation, wraps in error frame                    | ❌ Bug — valid response shown as error |
> | `success: false` | **Present**     | Skips validation (error shape won't match success schema) | ✅ Correct                             |
> | `success: false` | **Absent**      | Validates error against success schema → fails            | ❌ Bug — raw `-32602`                  |
>
> **TL;DR**: `isError: true` on errors, absent on successes. The framework handles this automatically when your handler returns `success: false`.

1. **Test Realism**: Test each tool with realistic inputs based on the schema above.
2. **Error Path Testing**: For **every** tool, test at least **two** invalid inputs:
   - (a) A domain error (e.g., non-existent table).
   - (b) An **empty parameters test** (call the tool with `{}`).
     Both must return a **structured handler error** (`{success: false, error: "..."}`) — NOT a raw MCP error frame.
     > **Note on Aliases & Zod**: Tools that support legacy parameter aliases (e.g. `tableName` instead of `table`) often use `.default("")` in their Zod schema so the SDK validation lets the payload reach the handler's alias-resolution logic. For these tools, calling with `{}` will pass Zod validation and correctly trigger a handler-level domain error (e.g. `TABLE_NOT_FOUND`) instead of a strict Zod `invalid_type` error. **This is expected behavior.** Do NOT remove `.default("")` from schemas to force a Zod error, as this will break alias compatibility.
3. **Output Schema Testing**: For **every** tool that has an `outputSchema`, confirm that at least one valid happy-path call returns a structured JSON response — NOT a raw MCP `-32602` "output schema" error. Output schema mismatches produce the same `-32602` code as input errors but are only caught with valid inputs.
4. **Wrong-Type Coercion**: For every tool with optional numeric parameters (e.g., `limit`), call the tool with `param: "abc"` (string instead of number). The tool must NOT return a raw MCP `-32602` error.
   > **Note on Zod Coercion & Validation Errors**: When passing `"abc"` to a numeric field, receiving a structured handler error like `{ success: false, error: "limit: Expected number, received string", code: "VALIDATION_ERROR" }` is **correct**. This proves the global SDK monkey-patch successfully intercepted Zod's `invalid_type` error and transformed it into a structured domain error. Do NOT attempt to "fix" `coerceNumber` or schema definitions to bypass this Zod validation or force a silent fallback to `undefined`.
5. **Proactive Improvements**: You are highly encouraged to proactively improve functionality, performance, security, agent experience, and token/payload efficiency whenever you see an opportunity during your testing and handler code review.
   > **CRITICAL**: Architectural consistency is paramount. Do not introduce undocumented architectural deviations. If you implement a structural or architectural improvement in one tool, you must apply it symmetrically to other applicable tools in the group or project.
6. **Code Over Docs**: Fix the handler code if standards (Structured Errors/Zod) are violated. Do NOT change docs/prompts to accommodate broken code.
7. **Token Tracking**: Monitor `metrics.tokenEstimate` to detect payload issues.
8. **Coverage Matrix**: Maintain a coverage matrix: `| Tool | Happy Path | Domain Error | Zod Error |`

### Structured Error Response Pattern

All tools should return errors as strongly-typed structured objects instead of throwing. The expected pattern:

```json
{
  "success": false,
  "error": "Human-readable error message",
  "code": "VALIDATION_ERROR",
  "category": "validation",
  "recoverable": false,
  "metrics": { ... }
}
```

| Type                 | Source                                                                          | What you see                                                                                                              | Verdict            |
| -------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| **Handler error** ✅ | Handler catches error and returns `{success: false, error: "...", code: "..."}` | Parseable JSON object with `success`, `error`, `code` (e.g., `VALIDATION_ERROR`, `CONFLICT_ERROR`), and `category` fields | Correct            |
| **MCP error** ❌     | Uncaught throw propagates to MCP framework                                      | Raw text error string, often prefixed with `Error:`, wrapped in an `isError: true` content block — no `success` field     | Bug — report as ❌ |

## Naming & Cleanup

- **Temporary tables**: `temp_*` (or `stress_*`) prefix
- **Temporary views**: `temp_view_*` (or `stress_view_*`) prefix
- Drop at the end of the script. If DROP fails due to lock, note and move on.
  

---

## Group Focus: admin-core

> **Instructions**: Execute every numbered checklist item with the exact inputs shown. Compare responses against the expected results. Report any deviation.

### Code Mode Methods

- \`sqlite.admin.pragmaDatabaseList\`
- \`sqlite.admin.pragmaCompileOptions\`
- \`sqlite.admin.pragmaSettings\`
- \`sqlite.admin.pragmaTableInfo\`
- \`sqlite.admin.indexStats\`
- \`sqlite.admin.integrityCheck\`
- \`sqlite.admin.analyze\`
- \`sqlite.admin.dbstat\`
- \`sqlite.admin.backup\` \`[NATIVE ONLY]\`
- \`sqlite.admin.verifyBackup\` \`[NATIVE ONLY]\`
- \`sqlite.admin.restore\` \`[NATIVE ONLY]\`
- \`sqlite.admin.dump\` \`[NATIVE ONLY]\`
- \`sqlite.admin.vacuum\`
- \`sqlite.admin.optimize\`
- \`sqlite.admin.pragmaOptimize\`
- \`sqlite.admin.reindex\`
- \`sqlite.admin.wal\`
- \`sqlite.admin.attachDatabase\`
- \`sqlite.admin.detachDatabase\`
- \`sqlite.admin.vacuumInto\` \`[NATIVE ONLY]\`
- _(cross-group helpers used in test procedures)_
- \`sqlite.core.describeTable\`
- \`sqlite.core.dropTable\`

## Phase 1: Pragma & Inspection — Happy Paths (batched)

1. \`sqlite.admin.pragmaDatabaseList()\` → verify database path matches \`test-encrypted.db\`
2. \`sqlite.admin.pragmaCompileOptions()\` → list of compile options
3. \`sqlite.admin.pragmaCompileOptions({filter: "FTS"})\` → filtered to FTS options
4. \`sqlite.admin.pragmaSettings({pragma: "journal_mode"})\` → \`{value: "wal"}\`
5. \`sqlite.admin.pragmaTableInfo({table: "test_products"})\` → columns: id, name, description, price, category, created_at
6. \`sqlite.admin.indexStats()\` → index statistics
7. \`sqlite.admin.integrityCheck()\` → \`ok\`
8. \`sqlite.admin.analyze()\` → success
9. \`sqlite.admin.dbstat({summarize: true})\` → per-table storage

## Phase 2: Backup/Restore (batched)

> Use absolute path for backup: \`C:\\\\Users\\\\chris\\\\Desktop\\\\db-mcp\\\\test-server\\\\test-backup.db\`

10. \`sqlite.admin.backup({targetPath: "C:\\\\Users\\\\chris\\\\Desktop\\\\db-mcp\\\\test-server\\\\test-backup.db"})\` → Native: success. WASM: \`{success: false}\`
11. \`sqlite.admin.verifyBackup({backupPath: "C:\\\\Users\\\\chris\\\\Desktop\\\\db-mcp\\\\test-server\\\\test-backup.db"})\` → Native: integrity verified. WASM: \`{success: false}\`
12. \`sqlite.admin.restore({sourcePath: "C:\\\\Users\\\\chris\\\\Desktop\\\\db-mcp\\\\test-server\\\\test-backup.db"})\` → Native: restore success. WASM: \`{success: false}\`
13. \`sqlite.admin.dump({outputPath: "C:\\\\Users\\\\chris\\\\Desktop\\\\db-mcp\\\\test-server\\\\test-dump.sql"})\` → success with \`path\` and \`durationMs\`

## Phase 3: Optimization (batched)

14. \`sqlite.admin.vacuum()\` → success
15. \`sqlite.admin.optimize()\` → optimization details
16. \`sqlite.admin.pragmaOptimize()\` → distinct from \`optimize\` — runs \`PRAGMA optimize\`

## Phase 4: REINDEX & WAL Management (batched)

17. \`sqlite.admin.reindex()\` → reindex entire database, success with \`durationMs\`
18. \`sqlite.admin.reindex({target: "test_products"})\` → reindex all indexes on specific table, success
19. \`sqlite.admin.reindex({target: "idx_orders_status"})\` → reindex specific index, success
20. \`sqlite.admin.wal({action: "status"})\` → \`{success: true, journalMode: "wal"}\` (test.db uses WAL mode)
21. \`sqlite.admin.wal({action: "disable"})\` → \`{success: true}\` (Native succeeds if no other connections are holding locks). Then \`sqlite.admin.wal({action: "enable"})\` → \`{success: true}\`
22. \`sqlite.admin.wal({action: "enable"})\` → \`{success: true}\` with "already enabled" message (already WAL)
23. \`sqlite.admin.wal({action: "checkpoint"})\` → \`{success: false}\` with \`DB_QUERY_FAILED\` "database table is locked" (due to active Code Mode connection in both Native and WASM). Then \`sqlite.admin.wal({action: "checkpoint", checkpointMode: "FULL"})\` → success

## Phase 5: Database Management (batched)

> Use absolute paths where required

24. \`sqlite.admin.attachDatabase({filepath: "C:\\\\Users\\\\chris\\\\Desktop\\\\db-mcp\\\\test-server\\\\test-backup.db", alias: "temp_attached"})\` → Depends on backup file existing from Phase 2. If not present, note dependency. Expect structured success with \`alias\` and \`filepath\`. (Note: In WASM mode, this succeeds by transparently creating an empty virtual file in the WASM virtual filesystem).
25. \`sqlite.admin.pragmaDatabaseList()\` → verify \`temp_attached\` appears in attached databases list
26. \`sqlite.admin.detachDatabase({alias: "temp_attached"})\` → success with \`message\`
27. \`sqlite.admin.vacuumInto({outputPath: "C:\\\\Users\\\\chris\\\\Desktop\\\\db-mcp\\\\test-server\\\\test-vacuum-copy.db"})\` → Native: success with \`outputPath\` and \`sizeBytes\`. WASM: \`{success: false}\` with \`VALIDATION_ERROR\`

## Phase 6: Admin Domain Errors (batched)

🔴 28. \`sqlite.admin.pragmaTableInfo({table: "nonexistent_xyz"})\` → \`{success: false}\` with \`TABLE_NOT_FOUND\` error
🔴 29. \`sqlite.admin.verifyBackup({backupPath: "nonexistent_file.db"})\` → \`{success: false}\`
🔴 30. \`sqlite.admin.attachDatabase({filepath: "nonexistent_file.db", alias: "bad_db"})\` → \`{success: false}\`
🔴 31. \`sqlite.admin.attachDatabase({filepath: "../../../etc/passwd", alias: "evil"})\` → \`{success: false}\` (path traversal rejection)
🔴 32. \`sqlite.admin.detachDatabase({alias: "main"})\` → \`{success: false}\` (cannot detach main)
🔴 33. \`sqlite.admin.detachDatabase({alias: "nonexistent_alias"})\` → \`{success: false}\`
🔴 34. \`sqlite.admin.vacuumInto({outputPath: "../../../tmp/evil.db"})\` → \`{success: false}\` (path traversal rejection)
🔴 35. \`sqlite.admin.dump({outputPath: "../../../tmp/evil.sql"})\` → \`{success: false}\` (path traversal rejection)
🔴 36. \`sqlite.admin.reindex({target: "nonexistent_xyz"})\` → \`{success: false}\` (no such index or table)
🔴 37. \`sqlite.admin.reindex({target: "../../etc/passwd"})\` → \`{success: false}\` (identifier validation)
🔴 38. \`sqlite.admin.attachDatabase({filepath: "C:\\\\Windows\\\\System32\\\\calc.exe", alias: "evil"})\` → \`{success: false}\` (ALLOWED_IO_ROOTS boundary rejection)
🔴 39. \`sqlite.admin.dump({outputPath: "C:\\\\Windows\\\\System32\\\\dump.sql"})\` → \`{success: false}\` (ALLOWED_IO_ROOTS boundary rejection)
🔴 40. \`sqlite.admin.vacuumInto({outputPath: "C:\\\\Windows\\\\System32\\\\vacuum.db"})\` → \`{success: false}\` (ALLOWED_IO_ROOTS boundary rejection)

## Phase 7: Gotcha Edge Cases (batched)

41. \`sqlite.admin.pragmaSettings({pragma: "cache_size", value: "2000"})\` → set cache_size, then \`sqlite.admin.pragmaSettings({pragma: "cache_size"})\` → verify read-back returns the set value

## Phase 8: Multi-Step Workflow

### 8.1 — Database health check pipeline

\`\`\`javascript
const failures = [];
const integrity = await sqlite.admin.integrityCheck();
if (integrity.integrity !== "ok") failures.push("integrity check failed");

const journal = await sqlite.admin.pragmaSettings({ pragma: "journal_mode" });
if (journal.value !== "wal")
  failures.push(\`expected WAL, got \${journal.value}\`);

const storage = await sqlite.admin.dbstat({ summarize: true });

return {
  failures,
  success: failures.length === 0,
  summary: {
    integrity: "ok",
    journalMode: journal.value
  },
};
\`\`\`

## Phase 9: Zod Validation Sweep

🔴 42. \`sqlite.admin.backup({})\` → \`{success: false}\`
🔴 43. \`sqlite.admin.restore({})\` → \`{success: false}\`
🔴 44. \`sqlite.admin.verifyBackup({})\` → \`{success: false}\`
🔴 45. \`sqlite.admin.pragmaTableInfo({})\` → \`{success: false}\`
🔴 46. \`sqlite.admin.pragmaSettings({})\` → \`{success: false}\`
🔴 47. \`sqlite.admin.dbstat({})\` → \`{success: false}\` or success (no required params)
🔴 48. \`sqlite.admin.attachDatabase({})\` → \`{success: false}\` handler error
🔴 49. \`sqlite.admin.detachDatabase({})\` → \`{success: false}\` handler error
🔴 50. \`sqlite.admin.vacuumInto({})\` → \`{success: false}\` handler error
🔴 51. \`sqlite.admin.dump({})\` → \`{success: false}\` handler error
🔴 52. \`sqlite.admin.reindex({})\` → success (target is optional — reindexes entire database)
🔴 53. \`sqlite.admin.wal({})\` → \`{success: false}\` handler error (action is required)

---

## Post-Test Procedures

### Reporting Rules

- Use ✅ only in inline notes during testing; omit from Final Summary
- Do not mention what already works well or issues already documented in help resources and runtime hints

### After Testing

1. **Triage findings**: If issues were found, create an implementation plan, making sure they are consistent with working patterns in other tools/tool groups. If the plan requires no user decisions, proceed directly to implementation.
2. **Scope of fixes** includes corrections to any of:
   - Handler code
   - `src/constants/server-instructions/*.md` (per-group help files) — run `npm run generate:instructions` after editing to regenerate `server-instructions.ts`
   - Test database (`test-server/test.db`)
   - This prompt

### After Implementation

3. **Document**: Update `UNRELEASED.md`, `code-map.md` (if appropriate), and create a `memory-journal-mcp` entry detailing the changes and improvements made.
4. **Commit**: Stage and commit all changes — do NOT push.
5. **Validate**: Halt your work and instruct the user to validate the changes by running the test suite (Vitest/Playwright), lint, and typecheck. Do NOT run them yourself. Also instruct the user to rebuild and restart the server.
6. **Live re-test**: Once the user confirms the server is restarted, test the fixes with direct MCP tool calls to confirm they are working.
7. **Final summary**: If no issues found, provide the final summary. If issues were fixed, provide the summary after live MCP re-testing confirms fixes are working.
