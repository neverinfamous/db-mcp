# Agent Testing Guidelines & Setup (db-mcp)

<!-- [BOUNDARY]: This file defines the explicit architectural rules for db-mcp testing. -->

> [!CAUTION]
> **OPERATIONAL DIRECTIVE:**
> - **Never** edit the testing `.md` checklists in `test-advanced`, `test-codemode`, `test-tool-groups`, or `test-usability` directly.
> - **Always** edit the test manifests or generators in `scripts/` and run `generate-tests.ts`.

## Core Infrastructure

| Component | Path | Description |
| :--- | :--- | :--- |
| **Manifest Generator** | `scripts/generate-tests.ts` | Master generation engine for the modular checklists. |
| **Tool Taxonomy** | `src/filtering/tool-constants.ts` | The ultimate source of truth (SSoT) for tool mapping. |
| **SSoT Manifest** | `scripts/test-manifest.ts` | The manifest defining test checklist splits. |
| **Reference** | [`tool-reference.md`](tool-reference.md) | The generated full list of all 177 tools. |

## Test Scopes & Locations

| Scope | Location | Purpose | Execution Mode |
| :--- | :--- | :--- | :--- |
| **Usability & Hallucination** | `test-usability/` | Intentional fuzzing to trigger hallucinations and force the agent to use `sqlite_execute_code` organically. Fix root causes via Zod schema or domain errors. | **ONLY** `sqlite_execute_code` |
| **Advanced Stress** | `test-advanced/` | Second-pass stress testing. Validate deep edge cases (concurrency, JSON, Dates). | **ONLY** `sqlite_execute_code` |
| **Direct Audits** | `test-tool-groups/` | Systematic, boundary-condition audits for individual tools. | **ONLY** Direct tool calls |
| **Code Mode Logic** | `test-codemode/` | Validating the code sandbox logic, isolation, and type fidelity. | **ONLY** `sqlite_execute_code` |

## Code Mode Name Translation Rule
The translation from the direct MCP tool name (`sqlite_foo_bar`) to the Code Mode API (`sqlite.group.camelName`) follows these explicit mappings:
- `sqlite_read_query` -> `sqlite.core.readQuery`
- `sqlite_vector_search` -> `sqlite.vector.search`
(See `scripts/lib/namespace-transform.ts` for full logic).

## Reporting & Commits
- Use `commit.ts` to log changes.
- Ensure strict Zod schema compliance when fixing issues.
- Do not run full test suites for intermediate commits; only use targeted linters (`bun run lint`).
