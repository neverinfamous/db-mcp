# db-mcp Direct Usability & Hallucination Testing Rules

<!-- [BOUNDARY]: Agent-optimized guide for Fuzzy Direct MCP Usability Testing -->

> [!IMPORTANT]
> **GOAL:** Thoroughly harden Direct MCP tool contracts against LLM hallucinations and malformed JSON inputs while strictly preserving the Direct vs. Code Mode validation boundary — **Fuzzy Mode**.

## Execution Rules

- **Execution Constraint:** Execute ALL tests using **ONLY direct MCP tool calls** (`call_mcp_tool` on `db-mcp`, e.g., `sqlite_read_query`). Never use `sqlite_execute_code`.
- **Thorough Direct Fuzzing:** Do not limit tests to clean schema-compliant calls. Intentionally fuzz JSON arguments with parameter aliases (`tableName`, `tbl`, `col`, `where`, `sql`), case drift, nested `options`/`params` wrappers, unexpected JSON types (`"10"`, `"true"`, stringified arrays/objects, scalar-vs-array mismatches, `null`, `""`, `"   "`, `{}`), out-of-range numbers, invalid enums, and dotted identifiers (`main.table`, `table.column`, `dot.test`).
- **Direct Boundary & Healing Mandate:** Enforce Direct MCP strictness (`context.isCodeMode !== true`, `allowSwappedSchema = false`) — Direct MCP must **NOT** inherit Code Mode positional/swap/quote-stripping heuristics. Every fuzzed call must coerce safely via documented Zod preprocessors (`buildValidatedPreprocessSchema()`) OR fail with a structured `{ success: false, error, code, category, suggestion, recoverable }` error (never `"received symbol"`, raw Zod stack traces, or raw MCP `-32602`). Never wrap exported MCP `inputSchema` objects in top-level `z.preprocess`/`.transform`/`.default({})`. Add targeted Vitest regression tests (Native + WASM parity) for every fix.
- **Targeted Live Server Refresh & Coordinator `--tool-filter` Switching (Orchestrator-Only):** After rebuilding `dist/` (`pnpm run build:js`; `pnpm run build:types`), the **orchestrator/coordinator** (never a subagent) refreshes `db-mcp` using non-interactive CLI flags (`bun <agent_scripts>/cleanup-processes.ts --mcp db-mcp --json`; NEVER `-i`/`--interactive`, `--mcp all`, `--all-node`, or raw `Stop-Process`; wait ~10s via `schedule` and verify `server_info`). Between phases, the **coordinator only** updates `mcpServers["db-mcp"].args` (`--tool-filter`) and `env.TRIGGER_RELOAD` in `~/.gemini/config/mcp_config.json` via temporary `<Artifact Directory>/scratch/switch-db-mcp-filter.ts` (`try/finally` cleanup, never echoing secrets, never direct `write_file`/`edit_file`) and refreshes `db-mcp` via non-interactive `cleanup-processes.ts --mcp db-mcp --json` (subagents never touch `mcp_config.json` or restart MCP servers).

## Commit Scope
Commit explicit modified paths locally (repeatable `--add <path1> [--add <path2>]`, never `--add .`, never push) via `commit.ts` with `--msg "fix(usability): ..."`.
