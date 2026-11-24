# db-mcp Direct Usability & Hallucination Testing Rules

<!-- [BOUNDARY]: Agent-optimized guide for Fuzzy Direct MCP Usability Testing -->

> [!IMPORTANT]
> **GOAL:** Thoroughly harden Direct MCP tool contracts against LLM hallucinations and malformed JSON inputs while strictly preserving the Direct vs. Code Mode validation boundary — **Fuzzy Mode**.

## Execution Rules

- **Execution Constraint:** Execute ALL tests using **ONLY direct MCP tool calls** (`call_mcp_tool` on `db-mcp`, e.g., `sqlite_read_query`). Never use `sqlite_execute_code`.
- **Thorough Direct Fuzzing:** Do not limit tests to clean schema-compliant calls. Intentionally fuzz JSON arguments with parameter aliases (`tableName`, `tbl`, `col`, `where`, `sql`), case drift, nested `options`/`params` wrappers, unexpected JSON types (`"10"`, `"true"`, stringified arrays/objects, scalar-vs-array mismatches, `null`, `""`, `"   "`, `{}`), out-of-range numbers, invalid enums, and dotted identifiers (`main.table`, `table.column`, `dot.test`).
- **Direct Boundary & Healing Mandate:** Enforce Direct MCP strictness (`context.isCodeMode !== true`, `allowSwappedSchema = false`) — Direct MCP must **NOT** inherit Code Mode positional/swap/quote-stripping heuristics. Every fuzzed call must coerce safely via documented Zod preprocessors (`buildValidatedPreprocessSchema()`) OR fail with a structured `{ success: false, error, code, category, suggestion, recoverable }` error (never `"received symbol"`, raw Zod stack traces, or raw MCP `-32602`). Never wrap exported MCP `inputSchema` objects in top-level `z.preprocess`/`.transform`/`.default({})`. Add targeted Vitest regression tests (Native + WASM parity) for every fix.
- **Targeted Live Server Refresh vs. `--tool-filter` Stops:** After rebuilding `dist/` (`pnpm run build:js`; `pnpm run build:types`), refresh `db-mcp` using non-interactive CLI flags (`bun C:\Users\chris\Desktop\adamic\.agents\scripts\cleanup-processes.ts --mcp db-mcp`; NEVER use `-i`/`--interactive`, which requires a human TTY; wait ~10s via `schedule` and verify `server_info`; never `--mcp all`/`--all-node`/raw `Stop-Process`). Pause for user action **only** at phase boundaries where `mcp_config.json` `--tool-filter` must be switched + UI Refresh clicked.

## Commit Scope
Commit explicit modified paths locally (`--add <paths...>`, never `--add .`, never push) via `commit.ts` with `--msg "fix(usability): ..."`.
