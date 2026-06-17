## [Unreleased]

> **Agent Context**: This file tracks unreleased changes. For historical release context, read [`CHANGELOG.md`](CHANGELOG.md).
> - **Search**: Entries are prefixed with exact file paths to enable rapid `grep` correlation.
> - **Tags**: `[BREAKING]`, `[MIGRATION]`, `[SECURITY]`, `[PERFORMANCE]`, `[FEATURE]`, `[BUGFIX]`


### Added
- Harmonized `db-mcp` with MySQL/Postgres tool grouping by adding `performance`, `schema`, and `monitoring` tool groups.
- Added `sqlite_explain_query`, `sqlite_query_cost`, and `sqlite_index_hit_rate` tools to the `performance` group.
- Added `sqlite_active_locks`, `sqlite_wal_size`, `sqlite_memory_usage`, and `sqlite_database_stats` tools to the `monitoring` group.

### Changed
- Updated Playwright E2E configuration to output its results JSON to `logs/.playwright-results.json` and adjusted `update-badges.ts` to read from the new location.
- Updated Playwright E2E configuration to output its audit database to `logs/playwright-audit.db` instead of `test-server/audit.db` to prevent workspace clutter.
- Configured dynamic version injection in `docker-publish.yml` to automatically substitute `<version>` in `DOCKER_README.md` before publishing to Docker Hub.
**Dependency Updates**
- Bump `better-sqlite3` from `12.10.0` to `12.10.1`
- Bump `acorn` from `8.16.0` to `8.17.0`
- Bump `github/codeql-action` from `4.35.5` to `4.36.2`

- Performed a comprehensive audit of all `db-mcp` testing prompts (`test-codemode`, `test-advanced`, `test-tool-groups`), splitting oversized files to prevent context window exhaustion for test-runner subagents.
- Extracted and consolidated DDL schema tools (tables, indexes, triggers, constraints, views) from `core` and `admin` into the new `schema` group.
- Moved anomaly and bloat detection tools from `stats` to the `performance` group, renaming them for structural parity (`sqlite_detect_query_anomalies`, `sqlite_detect_bloat_risk`, `sqlite_detect_schema_risks`).
- Regenerated `server-instructions.ts` to reflect the audited prompt files and ensure documentation synchronization.
- Added CONTEXT BLOAT WARNING on server start when loading without a tool filter, establishing parity with `mysql-mcp`.
- Re-distributed the `starter` and `analytics` meta-group shortcuts to strictly adhere to the 70-tool maximum limit by removing `text` from `starter` and `json` from `analytics`.

### Fixed
- Fixed NativeSqliteAdapter tool registration failing to load the new `schema`, `performance`, and `monitoring` tool groups.
- Removed `isError: true` override for structured error responses (`success: false`) in tool registration, ensuring LLM clients correctly parse P154-style logical errors as structured JSON.
- Resolved cross-test sidecar pollution in `rate-limiting.spec.ts` by correctly isolating it to single-worker runs and ignoring the redundant `native` pass.
