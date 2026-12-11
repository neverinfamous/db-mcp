# db-mcp Tool Group Audit Testing Rules

<!-- [BOUNDARY]: Agent-optimized guide for Determinative Direct Tool Group Audits -->

> [!IMPORTANT]
> **GOAL:** Thoroughly validate every individual MCP tool directly via `call_mcp_tool` across happy paths, options, boundaries, and structured errors — **Determinative Mode (Zero Fuzzing)**.

## Execution Rules

- **Execution Constraint:** Execute ALL tests using **ONLY direct MCP tool calls** (`call_mcp_tool` on `db-mcp`, e.g., `sqlite_read_query`). Never substitute `sqlite_execute_code` or shell scripts.
- **Zero Fuzzing:** Strictly adhere to documented tool schemas in `tool-reference.md`, `src/adapters/sqlite/schemas/`, and `src/adapters/sqlite-native/tools/`. Do NOT pass undocumented parameter aliases, wrong parameter types to test coercions, nested wrappers, or synthetic multi-dot collisions (`test-usability-direct/` covers Direct MCP fuzzing).
- **Thorough Determinative Coverage:** Test primary happy paths, optional parameters/enums/defaults, realistic data (no `foo`/`bar`), empty tables, `NULL`s, Unicode, boundary values, Native (`188`) vs. WASM (`168`) parity (on WASM, the `20` Native-only tools in `transactions`/`spatialite_*`/`fts_*` are absent and the 6 WASM window tools use `WASM_WINDOW_TOOLS` names `sqlite_stats_windowRowNumber`, `sqlite_stats_windowRank`, `sqlite_stats_windowLagLead`, `sqlite_stats_windowRunningTotal`, `sqlite_stats_windowMovingAvg`, `sqlite_stats_windowNtile`), Direct MCP isolation (`allowSwappedSchema = false`), and structured domain/Zod error payloads (never raw `-32602` or `"received symbol"`).
- **Targeted Live Server Refresh & Coordinator `--tool-filter` Switching (Orchestrator-Only):** After rebuilding `dist/` (`pnpm run build:js`; `pnpm run build:types`), the **orchestrator/coordinator** (never a subagent) refreshes `db-mcp` using non-interactive CLI flags (`bun <agent_scripts>/cleanup-processes.ts --mcp db-mcp --json`; NEVER `-i`/`--interactive`, `--mcp all`, `--all-node`, or raw `Stop-Process`; wait ~10s via `schedule` and verify `server_info`). Between phases, the **coordinator only** updates `mcpServers["db-mcp"].args` (`--tool-filter`) and `env.TRIGGER_RELOAD` in `~/.gemini/config/mcp_config.json` via temporary `<Artifact Directory>/scratch/switch-db-mcp-filter.ts` (`try/finally` cleanup, never echoing secrets, never direct `write_file`/`edit_file`) and refreshes `db-mcp` via non-interactive `cleanup-processes.ts --mcp db-mcp --json` (subagents never touch `mcp_config.json` or restart MCP servers).

## Commit Scope
Commit explicit modified paths locally (repeatable `--add <path1> [--add <path2>]`, never `--add .`, never push) via `commit.ts` with `--msg "fix(tool-groups): ..."`.
