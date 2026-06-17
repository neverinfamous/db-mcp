## [Unreleased]

### Added
- Harmonized `db-mcp` with MySQL/Postgres tool grouping by adding `performance`, `schema`, and `monitoring` tool groups.
- Added `sqlite_explain_query`, `sqlite_query_cost`, and `sqlite_index_hit_rate` tools to the `performance` group.
- Added `sqlite_active_locks`, `sqlite_wal_size`, `sqlite_memory_usage`, and `sqlite_database_stats` tools to the `monitoring` group.

### Changed
- Standardized Playwright and Vitest test configurations to enforce strict timeouts, isolation, and consistent artifact paths for ecosystem parity. (`4dbfc7a`)
- Updated Playwright E2E configuration to output its results JSON to `logs/.playwright-results.json` and adjusted `update-badges.ts` to read from the new location.
- Updated Playwright E2E configuration to output its audit database to `logs/playwright-audit.db` instead of `test-server/audit.db` to prevent workspace clutter.
- Removed hardcoded `v5.0.1` version strings from `DOCKER_README.md` and `server.json` in favor of `<version>` and `latest` tags respectively to reduce maintenance overhead during releases.
- Configured dynamic version injection in `docker-publish.yml` to automatically substitute `<version>` in `DOCKER_README.md` before publishing to Docker Hub.
**Dependency Updates**
- Bump `better-sqlite3` from `12.10.0` to `12.10.1`
- Bump `acorn` from `8.16.0` to `8.17.0`
- Bump `eslint` from `10.4.1` to `10.5.0`
- Bump `github/codeql-action` from `4.35.5` to `4.36.2`

- Performed a comprehensive audit of all `db-mcp` testing prompts (`test-codemode`, `test-advanced`, `test-tool-groups`), splitting oversized files to prevent context window exhaustion for test-runner subagents.
- Corrected test file misclassifications: moved WASM-compatible advanced stats tools into `test-stats-advanced.md` and removed erroneous `[NATIVE ONLY]` tags (e.g., `sqlite_hybrid_search`).
- Added missing explicit tool coverage tests for `enableVersioning`, `disableVersioning`, `checkVersion`, `conditionalUpdate`, and 12 JSON tools.
- Extracted and consolidated DDL schema tools (tables, indexes, triggers, constraints, views) from `core` and `admin` into the new `schema` group.
- Moved anomaly and bloat detection tools from `stats` to the `performance` group, renaming them for structural parity (`sqlite_detect_query_anomalies`, `sqlite_detect_bloat_risk`, `sqlite_detect_schema_risks`).
- Generated new standalone testing prompts (`test-schema.md`, `test-performance.md`, `test-monitoring.md`) and regenerated server instructions to reflect the new groupings.
- Regenerated `server-instructions.ts` to reflect the audited prompt files and ensure documentation synchronization.
- Added CONTEXT BLOAT WARNING on server start when loading without a tool filter, establishing parity with `mysql-mcp`.
- Exhaustive codemode test prompt restructuring and Zod validation audits across the `db-mcp` testing infrastructure, splitting large test files to prevent context exhaustion and maintaining strict adherence to `prompt-template.md`.
- Re-distributed the `starter` and `analytics` meta-group shortcuts to strictly adhere to the 70-tool maximum limit by removing `text` from `starter` and `json` from `analytics`.

### Fixed
- Fixed NativeSqliteAdapter tool registration failing to load the new `schema`, `performance`, and `monitoring` tool groups.
- Fixed 115 test failures resulting from missing schemas in `toolSchemaMapping` and missing group declarations on the native and WASM adapters.
- Removed unneeded defensive code checks in stateful HTTP sessions (`js/unneeded-defensive-code`)
- Removed `isError: true` override for structured error responses (`success: false`) in tool registration, ensuring LLM clients correctly parse P154-style logical errors as structured JSON.
- Fixed Playwright E2E tests incorrectly asserting `isError: true` for expected structured logic errors.
- Resolved cross-test sidecar pollution in `rate-limiting.spec.ts` by correctly isolating it to single-worker runs and ignoring the redundant `native` pass.
