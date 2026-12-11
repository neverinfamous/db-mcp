# db-mcp Code Mode Integration Testing Rules

<!-- [BOUNDARY]: Agent-optimized guide for Determinative Code Mode Testing -->

> [!IMPORTANT]
> **GOAL:** Thoroughly validate V8 `isolated-vm` sandbox isolation, fail-closed `readonly` barriers, multi-step logic execution, and JS-to-SQLite type fidelity — **Determinative Mode (Zero Fuzzing)**.

## Execution Rules

- **Execution Constraint:** Execute ALL tests using **ONLY `sqlite_execute_code`** (`call_mcp_tool` on `db-mcp`). Do NOT call direct `sqlite_*` tools or shell scripts as a substitute.
- **Zero Fuzzing:** Adhere strictly to documented `sqlite_execute_code` parameters (`code`, `timeout`, `readonly`) and documented `sqlite.<group>.*` signatures in `tool-reference.md`, `src/adapters/sqlite/schemas/`, and `src/adapters/sqlite-native/tools/`. Open-ended fuzzing belongs exclusively in `test-usability/`.
- **Thorough Coverage:** Exercise ephemeral V8 isolate separation, blocked Node/host escapes & prototype/global manipulation patterns (`require`, `process`, `import()`, `Function`, `eval`, `__proto__`, `constructor`, `Reflect`, `Object.getPrototypeOf`, `globalThis`), `timeout` / memory / `maxResultSize` caps, `readonly: true` blocking, Native (`177` canonical Code Mode tools + aliases in `sqlite.help().totalMethods` / `188` MCP total) vs. WASM (`157` canonical Code Mode tools + aliases / `168` MCP total) namespace discovery, multi-step transactions, JS-to-SQLite round-trips (`NULL`, ints, floats, Unicode, `Uint8Array`, JSONB, ISO dates), and structured domain errors.
- **Targeted Live Server Refresh (Orchestrator-Only):** When `src/` or compiled instructions change and live verification is needed, run `pnpm exec vitest run <affected>`, `pnpm run lint`, `pnpm run typecheck`, `pnpm run build:js`, and `pnpm run build:types` sequentially; then the **orchestrator** (never a subagent) refreshes `db-mcp` using non-interactive CLI flags (`bun <agent_scripts>/cleanup-processes.ts --mcp db-mcp --json`; NEVER `-i`/`--interactive`, `--mcp all`, `--all-node`, or raw `Stop-Process`; wait ~10s via `schedule` and verify `server_info`, never pausing to ask the user to click Refresh for a `dist/` reload).

## Commit Scope
Commit explicit modified paths locally (repeatable `--add <path1> [--add <path2>]`, never `--add .`, never push) via `commit.ts` with `--msg "fix(codemode): ..."`.
