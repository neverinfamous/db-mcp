# db-mcp Tool Group Audit Testing Rules

<!-- [BOUNDARY]: Agent-optimized guide for Determinative Direct Tool Group Audits -->

> [!IMPORTANT]
> **GOAL:** Thoroughly validate every individual MCP tool directly via `call_mcp_tool` across happy paths, options, boundaries, and structured errors — **Determinative Mode (Zero Fuzzing)**.

## Execution Rules

- **Execution Constraint:** Execute ALL tests using **ONLY direct MCP tool calls** (`call_mcp_tool` on `db-mcp`, e.g., `sqlite_read_query`). Never substitute `sqlite_execute_code` or shell scripts.
- **Zero Fuzzing:** Strictly adhere to documented tool schemas in `tool-reference.md` and `src/adapters/sqlite/schemas/`. Do NOT pass undocumented parameter aliases, wrong parameter types to test coercions, nested wrappers, or synthetic multi-dot collisions (`test-usability-direct/` covers Direct MCP fuzzing).
- **Thorough Determinative Coverage:** Test primary happy paths, optional parameters/enums/defaults, realistic data (no `foo`/`bar`), empty tables, `NULL`s, Unicode, boundary values, Native (`188`) vs. WASM (`162`) parity, Direct MCP isolation (`allowSwappedSchema = false`), and structured domain/Zod error payloads (never raw `-32602` or `"received symbol"`).
- **Targeted Live Server Refresh vs. `--tool-filter` Stops:** After rebuilding `dist/` (`pnpm run build:js`; `pnpm run build:types`), refresh `db-mcp` using non-interactive CLI flags (`bun C:\Users\chris\Desktop\adamic\.agents\scripts\cleanup-processes.ts --mcp db-mcp`; NEVER use `-i`/`--interactive`, which requires a human TTY; wait ~10s via `schedule` and verify `server_info`; never `--mcp all`/`--all-node`/raw `Stop-Process`). Pause for user action **only** at phase boundaries where `mcp_config.json` `--tool-filter` must be switched + UI Refresh clicked.

## Commit Scope
Commit explicit modified paths locally (`--add <paths...>`, never `--add .`, never push) via `commit.ts` with `--msg "fix(tool-groups): ..."`.
