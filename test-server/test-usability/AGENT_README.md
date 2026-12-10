# db-mcp Usability & Hallucination Testing Rules

<!-- [BOUNDARY]: Agent-optimized guide for Fuzzy Code Mode Usability Testing -->

> [!IMPORTANT]
> **GOAL:** Thoroughly harden Code Mode (`sqlite_execute_code`) against LLM hallucinations and parameter drift via intentional organic fuzzing — **Fuzzy Mode**.

## Execution Rules

- **Execution Constraint:** Execute ALL tests using **ONLY `sqlite_execute_code`**. Never call direct `sqlite_*` MCP tools.
- **Thorough Code Mode Fuzzing:** Do not limit tests to clean schema-compliant calls. Intentionally fuzz positional shorthands, swapped positional arguments, leading/trailing options objects, missing `await`, `METHOD_ALIASES`, parameter aliases/case-drift (`tableName`, `tbl`, `col`, `where`, `sql`), unexpected JS types (`"10"`, `"true"`, `Set`, `Map`, boxed primitives, `null`, `undefined`, `""`, `{}`), `readonly`/`readOnly`/`read_only` variants, and dotted identifiers (`main.table`, `table.column`, `dot.test`).
- **Healing & Isolation Mandate:** Harden Layers 1–4 permanently (`*ValidationSchema`, `src/codemode/normalization/**`, `METHOD_ALIASES`, sandbox proxies) while gating Code Mode heuristics strictly behind `context.isCodeMode === true` so `*DirectValidationSchema` strictness is never weakened. Every call must recover cleanly or return a structured `{ success: false, error, code, category, suggestion, recoverable }` error — never raw `-32602` or `"received symbol"`. Add targeted Vitest regression tests for every fix.
- **Targeted Live Server Refresh (Orchestrator-Only):** After rebuilding `dist/` (`pnpm run build:js`; `pnpm run build:types`), the **orchestrator** (never a subagent) refreshes `db-mcp` using non-interactive CLI flags (`bun <agent_scripts>/cleanup-processes.ts --mcp db-mcp --json`; NEVER `-i`/`--interactive`, `--mcp all`, `--all-node`, or raw `Stop-Process`; wait ~10s via `schedule` and verify `server_info`, never pausing to ask the user to click Refresh for a `dist/` reload).

## Commit Scope
Commit explicit modified paths locally (repeatable `--add <path1> [--add <path2>]`, never `--add .`, never push) via `commit.ts` with `--msg "fix(usability): ..."`.
