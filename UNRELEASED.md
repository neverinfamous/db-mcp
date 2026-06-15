## [Unreleased]

### Changed

**Dependency Updates**
- Bump `better-sqlite3` from `12.10.0` to `12.10.1`
- Bump `acorn` from `8.16.0` to `8.17.0`
- Bump `eslint` from `10.4.1` to `10.5.0`
- Bump `github/codeql-action` from `4.35.5` to `4.36.2`

- Performed a comprehensive audit of all `db-mcp` testing prompts (`test-codemode`, `test-advanced`, `test-tool-groups`), splitting oversized files to prevent context window exhaustion for test-runner subagents.
- Corrected test file misclassifications: moved WASM-compatible advanced stats tools into `test-stats-advanced.md` and removed erroneous `[NATIVE ONLY]` tags (e.g., `sqlite_hybrid_search`).
- Added missing explicit tool coverage tests for `enableVersioning`, `disableVersioning`, `checkVersion`, `conditionalUpdate`, and 12 JSON tools.
- Regenerated `server-instructions.ts` to reflect the audited prompt files and ensure documentation synchronization.
- Added CONTEXT BLOAT WARNING on server start when loading without a tool filter, establishing parity with `mysql-mcp`.
- Exhaustive codemode test prompt restructuring and Zod validation audits across the `db-mcp` testing infrastructure, splitting large test files to prevent context exhaustion and maintaining strict adherence to `prompt-template.md`.
- Re-distributed the `starter` and `analytics` meta-group shortcuts to strictly adhere to the 70-tool maximum limit by removing `text` from `starter` and `json` from `analytics`.

### Fixed
- Removed unneeded defensive code checks in stateful HTTP sessions (`js/unneeded-defensive-code`)
- Removed `isError: true` override for structured error responses (`success: false`) in tool registration, ensuring LLM clients correctly parse P154-style logical errors as structured JSON.
- Fixed Playwright E2E tests incorrectly asserting `isError: true` for expected structured logic errors.
- Resolved cross-test sidecar pollution in `rate-limiting.spec.ts` by correctly isolating it to single-worker runs and ignoring the redundant `native` pass.
