# Agent Testing Guidelines & Setup (db-mcp)

<!-- [BOUNDARY]: This file defines the explicit architectural rules for db-mcp testing. -->

> [!CAUTION]
> **OPERATIONAL DIRECTIVE:**
> - **Never** edit the testing `.md` checklists or `coordinator-workflow.md` files in `test-advanced/`, `test-codemode/`, `test-tool-groups/`, `test-usability/`, or `test-usability-direct/` directly.
> - **Always** edit the test manifests, partials, or templates in `test-server/scripts/` and run `pnpm exec tsx test-server/scripts/generate-tests.ts`.

## Core Infrastructure

| Component | Path | Description |
| :--- | :--- | :--- |
| **Manifest Generator** | `scripts/generate-tests.ts` | Master generation engine for modular checklists and `coordinator-workflow.md` files. |
| **Tool Taxonomy** | `src/filtering/tool-constants.ts` | The ultimate source of truth (SSoT) for tool mapping. |
| **SSoT Manifest** | `scripts/test-manifest.ts` | Manifest defining all 365 checklist splits across the 5 testing suites. |
| **Dynamic & SSoT Auditors** | `scripts/verify-ssot.ts`, `scripts/dynamic-audit.ts` | Verify 100% tool parity (`178` total: `177` group tools + `sqlite_execute_code`) and strict deterministic-vs-fuzzing taxonomy. |
| **Reference** | [`tool-reference.md`](tool-reference.md) | Generated catalog of all `178` tools (`188` Native / `162` WASM total MCP tools). |

## Test Scopes & Locations (Strict Determinative vs. Fuzzy Separation)

| Scope | Location | Mode | Purpose | Execution Mode |
| :--- | :--- | :--- | :--- | :--- |
| **Code Mode Integration** | `test-codemode/` | **Determinative (Zero Fuzzing)** | Validate `isolated-vm` sandbox isolation, fail-closed `readonly` barriers, multi-step workflows, JS-to-SQLite type fidelity, and structured errors. | **ONLY** `sqlite_execute_code` |
| **Advanced Stress** | `test-advanced/` | **Determinative (Zero Fuzzing)** | Second-pass stress testing with strict schema adherence across boundaries, edge cases, and Native vs. WASM parity. | **ONLY** `sqlite_execute_code` |
| **Direct Tool Audits** | `test-tool-groups/` | **Determinative (Zero Fuzzing)** | Systematic happy-path, options, boundary-condition, and Direct-vs-Code-Mode isolation audits with zero fuzzing. | **ONLY** Direct `sqlite_*` calls |
| **Code Mode Usability & Fuzzing** | `test-usability/` | **Fuzzy (Thorough Fuzzing)** | Thorough organic Code Mode fuzzing (positional/swapped args, missing `await`, `METHOD_ALIASES`, parameter aliases, type/wrapper coercions, dotted identifiers, `readonly` barriers) to harden Layers 1–4. | **ONLY** `sqlite_execute_code` |
| **Direct Usability & Fuzzing** | `test-usability-direct/` | **Fuzzy (Thorough Fuzzing)** | Thorough organic Direct MCP JSON fuzzing (aliases, case-drift, wrappers, type coercions, empty/malformed values, dotted identifiers) enforcing `allowSwappedSchema = false` and sentinel-free `buildValidatedPreprocessSchema()`. | **ONLY** Direct `sqlite_*` calls |

## Code Mode Name Translation Rule
The translation from the direct MCP tool name (`sqlite_foo_bar`) to the Code Mode API (`sqlite.group.camelName`) follows these explicit mappings:
- `sqlite_read_query` -> `sqlite.core.readQuery`
- `sqlite_vector_search` -> `sqlite.vector.search`
(See `scripts/lib/namespace-transform.ts` for full logic.)

## Live MCP Server Self-Refresh (Antigravity)
- After rebuilding `dist/` (`pnpm run build:js`; `pnpm run build:types`), **do NOT stop to ask the user to click Refresh**. Antigravity auto-respawns and reconnects targeted MCP servers in ~5–15 seconds when terminated using **non-interactive CLI flags only** (e.g., `--mcp db-mcp`, `--list-mcp --json`, `--dry-run --json`):
  ```powershell
  bun C:\Users\chris\Desktop\adamic\.agents\scripts\cleanup-processes.ts --mcp db-mcp
  ```
- Wait ~10s via `schedule` (`DurationSeconds: 10`; never `Start-Sleep`/`sleep`) and verify `server_info` reports `adapters[0].connected === true`.
- **NEVER use `-i` / `--interactive`** (requires a human TTY and fails/hangs for agents), `--mcp all`, `--all-node`, `process.exit(0)`, or raw `Stop-Process -Name node`.
- Stop for user action **only** when `mcp_config.json` (`--tool-filter`) must be edited or a tool-list schema refresh is required after editing `mcp_config.json`.

## Reporting & Local Commits
- Use `pnpm` exclusively (`pnpm run lint`, `pnpm run typecheck`, `pnpm exec vitest run <file>`, sequentially — never `bun test` or `pnpm run check`).
- Write temporary scratch files only to `<Artifact Directory>/scratch/` (never inside the repository).
- Commit explicit modified paths locally (`--add <paths...>`, never `--add .`, never push) via `bun C:\Users\chris\Desktop\adamic\.agents\scripts\commit.ts --cwd C:\Users\chris\Desktop\db-mcp ...`.
