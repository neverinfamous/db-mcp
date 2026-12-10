# db-mcp Advanced Stress Testing Rules

<!-- [BOUNDARY]: Agent-optimized guide for Determinative Advanced Stress Testing -->

> [!IMPORTANT]
> **GOAL:** Thoroughly validate second-pass stress scenarios, edge cases, Native vs. WASM parity, and structured error contracts via `sqlite_execute_code` — **Determinative Mode (Zero Fuzzing)**.

## Execution Rules

- **Execution Constraint:** Execute ALL tests using **ONLY `sqlite_execute_code`**. Do NOT call direct `sqlite_*` tools or substitute shell scripts.
- **Zero Fuzzing:** Strictly adhere to documented `sqlite.<group>.*` signatures and schemas in `tool-reference.md`, `src/adapters/sqlite/schemas/`, and `src/adapters/sqlite-native/tools/`. Do NOT pass undocumented aliases, positional swaps, or malformed wrapper types (`Set`, `Map`, boxed primitives) — fuzzing belongs exclusively in `test-usability/` and `test-usability-direct/`.
- **Thorough Determinative Coverage:** Do not skip listed tools. Validate realistic multi-step workflows, empty tables, `NULL`s, numeric/vector/date boundaries, Unicode/quoted identifiers, valid nested JSON/JSONB, Native (`188` MCP / `177` Code Mode) vs. WASM (`168` MCP / `157` Code Mode; `20` Native-only tools absent, 6 WASM `sqlite.stats.window*`) graceful degradation, and structured `{ success: false, error, code, category, suggestion, recoverable }` errors. Return an aggregated `failures` array.
- **Targeted Live Server Refresh (Orchestrator-Only):** When `src/` or compiled instructions change and live verification is needed, run targeted Vitest, `pnpm run lint`, `pnpm run typecheck`, `pnpm run build:js`, and `pnpm run build:types` sequentially; then the **orchestrator** (never a subagent) refreshes `db-mcp` using non-interactive CLI flags (`bun <agent_scripts>/cleanup-processes.ts --mcp db-mcp --json`; NEVER `-i`/`--interactive`, `--mcp all`, `--all-node`, or raw `Stop-Process`; wait ~10s via `schedule` and verify `server_info`, never pausing to ask the user to click Refresh for a `dist/` reload).

## Commit Scope
Commit explicit modified paths locally (repeatable `--add <path1> [--add <path2>]`, never `--add .`, never push) via `commit.ts` with `--msg "fix(advanced): ..."`.
