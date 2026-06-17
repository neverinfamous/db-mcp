# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased](https://github.com/neverinfamous/db-mcp/compare/v5.0.1...HEAD)

## [5.0.1](https://github.com/neverinfamous/db-mcp/releases/tag/v5.0.1) - 2026-06-12


**Dependency Updates**



## [5.0.0](https://github.com/neverinfamous/db-mcp/releases/tag/v5.0.0) - 2026-06-06


- `TimeoutError`, `RateLimitError`, and `ConflictError` typed error classes. (`3ca1afa`)
- WASM adapter request serialization via reader-writer lock. (`311ab83`, `e3b3869`)
- HTTP stateful session enforcement with 30-minute idle timeout and in-flight request locks. (`96c5865`)


- Deprecated `worker` Code Mode isolation options in `.env.example`. (`1fbca56`)
- Updated server instructions (`gotchas.md`) to formally document structured `ValidationError` responses. (`ac15202`)


- `ci-health-monitor` permissions in strict mode. (`f069f97`)
- Structured error responses in vector tool handlers. (`328735a`)
- Structured error responses in the `admin-audit` tool group. (`f36d185`)
- Case-insensitive `operation` parsing in `sqlite_cascade_simulator`. (`221e283`)
- Coerce empty arrays in `sqlite_schema_diff` schema. (`d0986a4`, `7e3c26e`)
- Optional `table` parameter filtering in `sqlite_dependency_graph`. (`c422eb8`)
- **src/adapters/sqlite-native/tools/transactions.ts**: Strict validation in `transactions` tool schemas. (`50c66a4`)
- `ifExists` default in `DisableVersioningSchema`. (`bb71e15`, `79793ef`)
- Structured error fields in `sqlite_virtual_table_info`. (`aec951a`)


- **Hard Gate**: Code Mode strictly fail-closes if `isolated-vm` native bindings fail to load. (`4d12a80`, `c43ea78`)
- **Hard Gate**: HTTP transports fail to start if `ALLOWED_IO_ROOTS` is omitted. (`c43ea78`)
- Stdio transport defaults to no filesystem access if omitted. (`91148d3`)

## [4.0.0](https://github.com/neverinfamous/db-mcp/releases/tag/v4.0.0) - 2026-06-03


- SystemDb observability architecture with structured SQLite sidecar (`system.db`) and `MetricsRegistry` persistence. (`79bb08b`)
- Encryption at rest (SQLCipher) for Native backend and `SystemDb` logs via `--encryption-key` or `DB_ENCRYPTION_KEY`. (`9438cf7`)
- Capacity Planning Guide covering scaling, memory requirements, and token budgets. (`cb541dc`)
- Data Privacy, Compliance policies, and Supply Chain Security guidance in `SECURITY.md`. (`a71894e`)


- `mcp-config-example.json` populated with meaningful placeholder values. (`d2cf845`)


- `sqlite_append_insight` tool and `memo://insights` resource. (`87393e5`)


- Native build failure on Node 26 for Windows caused by LLVM/Clang LTO flags. (`90ab1ee`)
- SQLCipher `PRAGMA key` syntax errors causing "file is not a database" failures. (`5c5275b`)
- Defunct `--auth-token` argument remaining in `cli.ts` help text. (`7552820`)



## [3.0.2](https://github.com/neverinfamous/db-mcp/releases/tag/v3.0.2) - 2026-05-31




- **Docker:** Fixed ARM64 `better-sqlite3` native addon crash (`Could not locate the bindings file`) by switching from QEMU-emulated cross-compilation to native ARM64 runners. Added explicit `npm rebuild better-sqlite3` in Dockerfile for defense-in-depth (`ffe8228`, `cca2c82`, `90f14f2`)

## [3.0.1](https://github.com/neverinfamous/db-mcp/releases/tag/v3.0.1) - 2026-05-30





## [3.0.0](https://github.com/neverinfamous/db-mcp/releases/tag/v3.0.0) - 2026-05-29


- `onlyDifferences` flag in `sqlite_json_diff` tool to filter identical rows. (`8583a30`)






- Fixed raw `-32602` MCP errors by enforcing structured Zod validation across all tools. (`7e3c26e`)
- Fixed Windows SpatiaLite loading by replacing `process.env.PATH` mutations with a native C++ addon. (`48063e5`)
- Fixed false-positive path traversal violations on Windows caused by drive letter case sensitivity. (`345fbb1`)


- **DoS**: Upgraded rate limiters, capped Code Mode payloads to 50MB, and implemented 10KB query string bounds. (`eb071b7`)
- **Path Traversal**: Blocked `:memory:`, symlinks, and `..` sequence bypasses, and added filesystem boundary validations. (`562aaaa`)

## [2.0.0](https://github.com/neverinfamous/db-mcp/releases/tag/v2.0.0) - 2026-05-21



- **Convenience Tools**: Added 5 new tools to the `core` group (`sqlite_upsert`, `sqlite_batch_insert`, `sqlite_count`, `sqlite_exists`, `sqlite_truncate`) to achieve complete feature parity with `postgres-mcp`. These tools are available in both Native and WASM backends, with `sqlite_upsert` utilizing SQLite's native `INSERT ON CONFLICT DO UPDATE` or `INSERT OR REPLACE` fallback. (`eb93c6d`)
- **DDL Backup Snapshots**: Pre-mutation DDL capture for destructive operations (`sqlite_drop_table`, `sqlite_drop_index`, `sqlite_drop_view`, `sqlite_import_csv`, `sqlite_backup`). Gzip-compressed snapshots with retention policy (age + count limits). Tools: `sqlite_audit_list_backups`, `sqlite_audit_get_backup`, `sqlite_audit_cleanup`. Enabled via `--audit-backup` / `AUDIT_BACKUP`. (`677bbd4`, `592ff54`)
- **Token Burn-Rate**: Every tool response now includes `_meta.tokenEstimate` (~4 bytes/token heuristic). Code Mode responses include `metrics.tokenEstimate`. Matches postgres-mcp and mysql-mcp for cross-server parity. (`592ff54`)
- **JSON Security Scan**: New `sqlite_json_security_scan` tool for cross-server parity with `pg_jsonb_security_scan`. Scans JSON columns for sensitive keys (password, token, ssn, etc.), SQL injection patterns, and XSS attack vectors. Returns `riskLevel` (low/medium/high) and detailed issue breakdown. Uses JS-side regex scanning on sampled rows. Available in both WASM and Native backends. (`eb93c6d`)
- **Text Sentiment**: New `sqlite_text_sentiment` tool for cross-server parity with `pg_text_sentiment`. Basic keyword-based sentiment analysis on raw text input. Returns sentiment classification (very_positive/positive/neutral/negative/very_negative), score, confidence, and optionally matched words. Pure JS implementation — available in both WASM and Native backends. (`3c67f92`)
- **Introspection Resources**: Added `sqlite://compile_options` (compile-time build features) and `sqlite://pragma` (runtime configuration snapshot) resources to achieve resource count parity with `postgres-mcp`. Both are read-only and available unconditionally via the `read_resource` MCP tool. (`4d0b2aa`)





- **OAuth Identity in Audit Logs**: Audit log entries now capture the authenticated user's identity (`user` field from `claims.sub`) and granted scopes (`scopes` array) when OAuth 2.1 is configured. Previously hardcoded as `null`/`[]`. Identity is read from `AsyncLocalStorage` via `getAuthContext()`, matching the postgres-mcp reference implementation. When OAuth is not configured (stdio transport, no auth), fields remain `null`/`[]` as before. (`0443fb2`)

- **Zero-Suppression Architecture**: Finalized the Zod Schema Registry by completely purging all inline `z.object` definitions and Zod imports from the `src/adapters/sqlite/tools/` directory. All schemas (including `geo`, `fts`, `admin`, `json-operations`, and `vector`) and their associated coercion utilities (`coerceNumber`, `coerceUnit`, `coerceEnumValues`) are now strictly centralized within `src/adapters/sqlite/schemas/`, ensuring 100% modular decoupling and zero-suppression compliance. (`e62e855`)





- **json-read**: Fixed a Zod validation leak in `sqlite_json_query` where `filterPaths` would throw a raw MCP `-32602` error if a client or LLM sent it as a stringified object instead of a record. (`1dbd14f`)
- **JSON Group Object Defaults**: Fixed an issue in `sqlite_json_group_object` where `keyColumn` was strictly required by Zod. It now correctly defaults to `"rowid"` when omitted, allowing queries to easily map values without specifying a key column. (`16c4790`, `21d669a`, `5f17c37`)
- **Resource Error Quality**: Improved the error mapping logic in `query-executor.ts` to intercept raw SQLite errors (`Query execution failed: no such table/column`) and translate them into strongly-typed `ResourceNotFoundError` objects. This elevates the error message quality from Level 3 (adequate) to Level 5 (excellent) by embedding the exact table/column name, appropriate `TABLE_NOT_FOUND` / `COLUMN_NOT_FOUND` codes, and actionable suggestions, completely replacing the raw SQLite fallback. (`99980f3`, `9574f5a`, `3329c6e`)
- **JSON Security Scan Parity**: Fixed an issue in `sqlite_json_security_scan` where the ported SQL injection pattern did not detect `' OR 1=1` variants and command/template injection patterns (`${cmd}`) were missing entirely. Added a new `cmd_injection_pattern` to the Zod schema and expanded regex matching. (`1b8fbc8`, `eb93c6d`)
- **Code Mode Undefined Serialization**: Fixed an issue where returning `undefined` from the sandbox resulted in a serialized error object (`{"_error":"Result could not be serialized","_type":"undefined"}`) rather than properly handling it as an empty result. `sanitizeResult` now explicitly handles `undefined` while preserving the serialization catch for unsupported types like functions or symbols. (`657713c`)
- Fixed OAuth scope enforcement gap where tools were missing authorization level verification at the HTTP transport layer before being dispatched to the MCP handler. (`89b3793`)
- **Code Mode last-expression auto-return** — Bare expressions like `sqlite.help()` now correctly surface their return value from `sqlite_execute_code`. Previously, the async IIFE wrapper silently returned `undefined` for non-`return` statements. New `transformAutoReturn()` utility prepends `return` to the last expression statement, mimicking Node REPL semantics. Applied to both VM and Worker sandbox paths. (`7c504e8`)
- **Structured Error Parity** — Fixed an issue in `sqlite_generate_series` and `sqlite_create_series_table` where validation errors for missing parameters (due to SDK compatibility constraints) bypassed Zod and returned ad-hoc objects missing `code` (`VALIDATION_ERROR`) and `category` fields. (`5dce757`)
- **Sentiment Tool Parity**: Refactored the `sqlite.text.sentiment` handler and associated schemas to process a pure JS `text` string rather than executing database queries, resolving schema mismatch errors and aligning the SQLite implementation with the `postgres-mcp` parity standard. (`f864ee0`, `f2a2108`)
- **RowID Aliasing Bug**: Fixed an issue in `sqlite_text_normalize`, `sqlite_text_validate`, and `sqlite_text_sentiment` where the `rowid` property was missing or returned `0` for tables with `INTEGER PRIMARY KEY`. Properly aliased `rowid as id` in the read queries to ensure consistent row identification. (`d545128`)
- **RowID Aliasing Bug (Part 2)**: Extended the rowid aliasing fix (`SELECT rowid as __rowid`) to `sqlite_text_trim`, `sqlite_text_case`, and `sqlite_text_substring` tools to ensure consistent row identification across the entire text group, preventing `better-sqlite3` from overriding the `rowid` alias with the primary key name. (`d545128`)
- **WASM Code Mode Capability Filtering**: Fixed a bug where `sqlite.help()` within Code Mode exposed empty namespaces (like `transactions`) or incorrectly filtered out the 4 basic geo tools (distance, nearby, bounding box, cluster) on the WASM backend. Updated `SqliteAdapter.getAvailableToolDefinitions()` to strictly filter out only SpatiaLite tools and FTS5 tools, correctly reporting 9 accessible groups in WASM. (`3e47cf4`)
- **Introspection Graph Row Counts**: Fixed a bug where `sqlite_dependency_graph` hardcoded `rowCount` to `0` by default. Modified `buildForeignKeyGraph` to explicitly query actual row counts when `includeRowCounts` is true. This also resolves an issue where `sqlite_cascade_simulator` erroneously reported `estimatedRows: 0` for all cascaded table actions. (`190148f`)
- **Introspection Payload Bloat**: Fixed an issue where `sqlite_schema_snapshot` and `sqlite_dependency_graph` included all FTS5 shadow tables (e.g., `*_fts_data`, `*_fts_idx`), unnecessarily bloating payload sizes. FTS shadow tables are now explicitly filtered out from tables, views, indexes, and triggers arrays. (`d7f6588`)
- **Pragma Settings Exception Leak**: Fixed an issue in `sqlite_pragma_settings` where writing to pragmas that do not return data (e.g., `cache_size`) threw an internal "does not return data" `better-sqlite3` exception. The error was incorrectly caught and returned as a `VALIDATION_ERROR`. The handler now properly delegates PRAGMA writes to `executeWriteQuery`, ensuring successful writes complete without errors and no validation payload is incorrectly emitted. (`52c7b53`)
- **Code Mode Timeout Enforcement**: Fixed an issue where the `timeout` parameter in `sqlite_execute_code` enforced a minimum of `1000ms`, despite allowing configurations down to `500ms`. Updated both the Zod schema (`ExecuteCodeSchema`) and the handler-level guard in `codemode.ts` to correctly allow timeouts down to `500ms`. (`647c98f`, `5072179`)
- **Code Mode Silent Failures**: Fixed an issue in the Code Mode Sandbox (`sqlite_execute_code`) where tool handlers that encountered validation errors or query failures silently returned an object `{ success: false, error: ... }` instead of throwing a JavaScript exception. The API wrapper in `src/codemode/api.ts` now inspects handler results and explicitly throws an `Error` on failure, ensuring scripts fail fast natively and errors bubble up correctly without requiring explicit `if (!res.success)` checks. (`ad9d78e`)
- **Code Mode RPC Error Masking**: Fixed an issue in `sqlite_execute_code` where validation errors for tools returning a `message: ""` property inadvertently overwrote the internal `err.message` during Sandbox proxy mapping, causing silent `undefined` resolutions. Additionally, upgraded the `WorkerSandbox` RPC payload (`RpcResponse`) to extract and transmit custom Error properties (e.g., `code`, `category`, `sql`), ensuring that structured errors correctly traverse the `worker_threads` boundary into the user's sandbox code. (`5278cda`)
- **Code Mode Error Throw Reversion**: Reverted a previous change in `src/codemode/api.ts` that caused Code Mode to throw JS exceptions on domain/validation errors. To comply with the Structured Error standard, Code Mode API now correctly returns the `{ success: false, error: ... }` object directly rather than throwing, allowing scripts to inspect errors natively without `try/catch` and preventing raw MCP errors from unhandled exceptions. (`e196c2e`, `ad9d78e`)
- **Nested Transaction Execution**: Fixed an issue in `sqlite_transaction_execute` where executing multiple statements inside an already-active manual transaction failed with `TRANSACTION_CONFLICT`. The tool now detects active transactions, skips the redundant `BEGIN` / `COMMIT`, executes the statements seamlessly within the parent transaction context, and correctly triggers a full rollback if any statement fails and `rollbackOnError` is enabled, eliminating lingering aborted states. (`0939e14`)
- **Core Convenience Schema Return Values**: Fixed an issue where `sqlite_upsert` and `sqlite_batch_insert` triggered raw MCP validation errors when passed `returning: true` as a boolean. Updated schemas to accept boolean OR array of strings, and improved handler to support `RETURNING *`. (`eb93c6d`)
- **Core Write Query Output Schema Parity**: Fixed an issue where the `WriteQueryOutputSchema` lacked the `rows` property. It now explicitly declares `rows: z.array(RowRecordSchema).optional()` to ensure returned rows from INSERT/UPDATE... RETURNING statements are correctly validated by the SDK and not rejected as unexpected additional properties. (`65afaaf`, `3000973`, `441761f`)
- **Core Write Query Return Rows**: Fixed an issue in `query-executor.ts` (WASM) and `native-query-executor.ts` (Native) where `executeWriteQuery` failed to actually return the rows affected by `RETURNING` clauses because they defaulted to `db.run()` instead of `.exec()` or `.all()`. Handlers now correctly inspect the query or statement reader and extract the inserted/updated rows. (`65afaaf`)
- **Storage Analysis Limit Leak**: Fixed an issue in `StorageAnalysisSchema` where the `.min(1)` and `.max(500)` Zod refinements on the `limit` parameter bypassed the try/catch handler and leaked as raw MCP framework errors. The refinements were removed from the schema and boundary validation logic was moved inside the `sqlite_storage_analysis` handler using `ValidationError` to guarantee strict structured `{success: false, error: ..., code: "VALIDATION_ERROR"}` responses. (`715e205`)
- **SpatiaLite GeoJSON Validation**: Fixed an issue in `sqlite_spatialite_import` where invalid GeoJSON input (such as a FeatureCollection) silently resulted in a `NULL` geometry insertion because the SQLite `GeomFromGeoJSON` function quietly returns null for invalid formats. Added a pre-validation query to ensure the parsed geometry is strictly valid before executing the `INSERT`, matching the existing WKT validation pipeline. (`d672a54`, `2593197`, `caa729f`)
- **Zod Schema Numeric Validation Leak**: Fixed a major framework-level validation bypass where passing invalid string inputs to `.optional().default(x)` numeric properties (e.g., `buckets: "four"`) resulted in a raw MCP SDK error (`-32602 Input validation error: expected number, received string`) rather than a structured internal error. This occurred because `coerceNumber` returned the invalid string directly to the schema instead of returning `undefined`. Updated `coerceNumber` across all 10 schema files (`stats.ts`, `geo.ts`, `window.ts`, etc.) to return `undefined` for `isNaN` inputs, ensuring Zod gracefully falls back to default values or emits proper handler-level `VALIDATION_ERROR` responses. (`17b2eac`, `0b06e09`)
- **Code Mode Schema Mismatch**: Added missing `tokenEstimate` field to `ExecuteCodeOutputSchema` metrics object to prevent silent output schema omissions and correctly validate `metrics.tokenEstimate` in Code Mode execution results. (`859b01d`)


  - Added `secrets-scanning.yml` (TruffleHog + Gitleaks on every push/PR) (`1ee12cb`)
- **Docker Image Hardening**: Pinned Alpine edge packages (`openssl`, `musl`, `nghttp2`) and manually updated npm's bundled `brace-expansion` to resolve multiple Docker Scout CVEs. (`fc2d291`, `3f45975`)

## [1.1.1](https://github.com/neverinfamous/db-mcp/releases/tag/v1.1.1) - 2026-03-18




- **Prompt Handler**: Made `args` optional in `handleResult` to prevent crash when SDK invokes prompts with `undefined` args (`b1fe94f`)
- **Transaction Methods**: Replaced generic `Error` with `ValidationError` + `INVALID_SAVEPOINT_NAME` code for savepoint name validation (`45c98af`)
- **Index Tools**: Centralized table existence checks via `validateTableExists()` from `column-validation.ts` (`49817fc`, `105e3fb`, `f41ccd5`)

## [1.1.0](https://github.com/neverinfamous/db-mcp/releases/tag/v1.1.0) - 2026-03-18


- **Error Handling — `formatHandlerError` Export** — Canonical cross-project name for the primary error formatter; `formatError` remains as an alias (`e748620`)
- **OAuth — Scope Utilities** — Added `hasScope()`, `hasAnyScope()`, `hasAllScopes()`, `getScopeForToolGroup()`, `getScopeDisplayName()` for hierarchical scope checks (`89b3793`, `6e0d3c1`)
- **OAuth — Scope Map** — New `scope-map.ts` with `getRequiredScope()` for O(1) tool-name-to-scope reverse lookup (`89b3793`, `6e0d3c1`)
- **Transport Feature Backport** — `trustProxy` config option for X-Forwarded-For client IP extraction behind reverse proxies (`b3b4474`)
- **Transport Feature Backport** — `enableHSTS` / `hstsMaxAge` config options (HSTS now opt-in, was always-on) (`b3b4474`)
- **Transport Feature Backport** — Wildcard subdomain CORS matching (e.g., `*.example.com`) (`b3b4474`)
  - `security.spec.ts`: 404 handler, 413 payload limit, security headers, CORS preflight, OAuth status, Referrer-Policy (`1b080ce`, `c439869`)
  - `resources.spec.ts`: All 7 static MCP resources (`sqlite://schema`, `tables`, `health`, `indexes`, `views`, `meta`, `memo://insights`) and resource templates via SDK Client (`4d0b2aa`, `d6b5bd9`)
  - `prompts.spec.ts`: List + get all 10 MCP prompts with representative arguments (`b7a21ef`, `e792c4c`)
  - `streamable-http.spec.ts`: Streamable HTTP transport (MCP 2025-03-26) — init, tools, resources, prompts via modern transport (`e792c4c`)
  - `native.spec.ts`: Native-only tools — transactions (begin/rollback), FTS5 search, window functions (row_number) (`d66db0a`, `76cd13f`)
  - `errors.spec.ts`: Structured error response contract — TABLE_NOT_FOUND, COLUMN_NOT_FOUND, statement type mismatches, coordinate validation, non-numeric column detection (`5b23bd0`, `e229aa5`)
- **Performance Benchmark Suite** — 9 benchmark files measuring framework overhead on critical hot paths (`7d9eba0`)
  - `tool-filtering.bench.ts`: Filter parsing, group lookups, meta-group catalog generation (`4de44fd`, `60b4b6b`, `39b4c3f`)
  - `transport-auth.bench.ts`: Token extraction, scope checking, error formatting, rate limiting (`3458ff7`)
  - `resource-prompts.bench.ts`: Resource URI matching, content assembly, prompt generation, tool index generation (`f58ffcd`, `8dab821`)
- **Introspection Tool Group (6 tools)** — Read-only schema analysis and dependency mapping (`49817fc`, `45e9f80`)
- **Migration Tool Group (6 tools)** — Opt-in schema migration lifecycle management (`45e9f80`)
  - All tools require `write` or `admin` scope (`9a63198`, `2642b35`)
- **Code Mode Introspection/Migration Support** — `sqlite.introspection.*` and `sqlite.migration.*` groups added to sandbox API (`e229aa5`)
  - Positional parameter support and help() examples for both groups (`f91bd4c`)
- **Tool Icons (MCP 2025-11-25)** — All tools, resources, and prompts now include visual icons (`7e9a478`)
  - Built-in server tools (`server_info`, `server_health`, `list_adapters`) get a server icon (`0b6b4c8`)
  - **Dual HTTP Transport** — HTTP transport now supports both Streamable HTTP (MCP 2025-03-26) and Legacy SSE (MCP 2024-11-05) protocols simultaneously (`36aefc0`, `8bb0f28`)
- **Security Headers** — All HTTP responses now include 7 security headers: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Cache-Control: no-store`, `Content-Security-Policy`, `Permissions-Policy`, `Referrer-Policy`, `Strict-Transport-Security` (`8bb0f28`)
- **Rate Limiting** — Per-IP sliding-window rate limiting (100 requests/minute, health endpoint exempt) (`6d87432`, `3a77406`, `8bb0f28`)
- **Body Size Enforcement** — JSON body limited to 1 MB via `express.json({ limit })`, returns 413 for oversized payloads (`8bb0f28`)
- **Code Mode (Sandboxed Execution)** — New `sqlite_execute_code` tool for executing JavaScript in a sandboxed environment (`db373a4`)
  - Positional parameter support: `sqlite.core.readQuery("SELECT 1")` maps to `{ query: "SELECT 1" }` (`f91bd4c`)
  - New `codemode` tool group added to all meta-group shortcuts (starter, analytics, search, spatial, minimal, full) (`96fe304`, `2a2f428`, `598539d`)
  - Environment variable `CODEMODE_ISOLATION=vm|worker` to select sandbox mode (default: `worker`) (`ee05001`)
  - Core tool count: 8 → 9 (minimal meta-group: 9 → 10) (`8d9f807`, `fa8d076`, `3a8c893`)
- **src/cli.ts**: **Server Host Binding** — New `--server-host` CLI option and `MCP_HOST` environment variable (`ee05001`)
  - Use `--server-host 127.0.0.1` to restrict to local connections only (`7e9a478`, `ee05001`)


- **Complexity Refactor**: Addressed source code complexity by splitting files exceeding logical grouping boundaries into modular directories with barrel exports: (`491ff45`)
- **Code Quality Audit**: Removed dead code by deleting unused barrel files (`src/auth/index.ts` and `src/transports/index.ts`). (`5d57598`)
- **Unified Audit**: Enabled code splitting in `tsup.config.ts` to deduplicate shared modules across the 3 entry points. (`011cbbb`)
- **MCP Compliance**: Added `title` to built-in server tools (`server_info`, `server_health`, `list_adapters`). (`513c3fd`)
- **MCP Compliance**: Added `error` field to `ErrorResponseFields` mixin (was 5 fields, now 6 per mcp-builder §2.2.2). (`2130005`)
- **Help Resource Architecture**: Replaced tiered `--instruction-level` CLI flag and `INSTRUCTION_LEVEL` env var with pull-based `sqlite://help` resources. Removed `instructionLevel` from `McpServerConfig`. Replaced monolithic `server-instructions.md` with per-group `.md` files in `src/constants/server-instructions/`. Generate script updated to produce slim `INSTRUCTIONS` constant + `HELP_CONTENT` map. (`d84692b`, `cd61f8e`)
- **src/adapters/sqlite/output-schemas/admin.ts**: **Error Handling — Output Schema Migration** — All 10 output schema files (~115 schemas) now include `ErrorFieldsMixin` via `.extend(ErrorFieldsMixin.shape)` (`e748620`)
  - New `error-mixin.ts` defines shared mixin with all 6 `ErrorResponse` fields (`error`, `code`, `category`, `suggestion`, `recoverable`, `details`) (`2130005`, `513c3fd`, `e748620`)
- **src/adapters/sqlite/output-schemas/admin.ts**: **Error Handling — Handler Migration to `formatHandlerError`** — ~108 catch blocks across ~25 handler files migrated to use `formatHandlerError()` directly (`e748620`)
- **Code Quality Audit — Logger Module Split** — Split monolithic `logger.ts` (543 lines) into `utils/logger/` directory (`a6e9bb1`)
- **Code Quality Audit — JSON-RPC Constants** — Added `JSONRPC_SERVER_ERROR` and `JSONRPC_INTERNAL_ERROR` to `transports/http/types.ts` (`a6e9bb1`)
- **Code Quality Audit — Base Class `ensureConnected()`** — Concrete `ensureConnected()` method on `DatabaseAdapter` with `ConnectionError` (`5d57598`)
- **Code Quality Audit — Extension Loading Extraction** — Created `sqlite-native/extensions.ts` with `loadSpatialite()` and `loadCsvExtension()` (`bbeab9d`)
- **Code Quality Audit — Row Mapping Deduplication** — Extracted `rowsFromSqlJsResult()` helper in `sqlite-adapter.ts` (`bbeab9d`)
  - `database.ts`, `server.ts`, `auth.ts`, `filtering.ts`, `adapter.ts` with barrel re-export (`ff23ada`)
- **Code Quality Audit** — Fixed stale `--postgresql` reference in CLI no-database warning; server only supports SQLite (`5d57598`)
- **Code Quality Audit — Extension Loading Deduplication** — Extracted `tryLoadExtension()` helper and `EXTENSIONS_DIR` constant in `native-sqlite-adapter.ts` (`bbeab9d`)
  - SpatiaLite and CSV extension loading shared identical try-next-path loop, logging, and `__dirname` computation (`6811ef3`, `b68a6f7`)
- **Code Quality Audit — Migration Record Mapping** — Extracted `toMigrationRecord()` into `migration/schemas.ts` (`bbeab9d`)
- **Code Quality Audit — API Constants Extraction** — Moved `METHOD_ALIASES`, `GROUP_EXAMPLES`, `POSITIONAL_PARAM_MAP`, `GROUP_PREFIX_MAP`, `KEEP_PREFIX_GROUPS` from `api.ts` to new `codemode/api-constants.ts` (`bbeab9d`)
- **Code Quality Audit — `validateColumnExists` Deduplication** — Extracted shared `validateColumnExists()` and `validateColumnsExist()` into `adapters/sqlite/tools/column-validation.ts` (`5d57598`)
- **Code Quality Audit — `DatabaseType` Narrowing** — Narrowed `DatabaseType` union from 6 variants (`sqlite | postgresql | mysql | mongodb | redis | sqlserver`) to `"sqlite"` only (`5d57598`)
  - SQLite uses `connectionString` (file path) and `options`; relational connection fields were never referenced (`88a39e6`)
- **Code Quality Audit — Magic Values Named** — Replaced inline magic numbers with named constants (`5d57598`)
- **Code Quality Audit — Stale TODO Removed** — Removed misleading `TODO: Add other database adapters` from `cli.ts` (`5d57598`)
  - Updated 6 files with corrected import paths (`3f57849`, `c400994`)
  - Updated 82 files with corrected import paths (`3f57849`, `c400994`)
- **Dead Code Cleanup** — Removed extra blank lines in `native-sqlite-adapter.ts` (`5d57598`)
- **Dockerfile Builder Stage** — Removed unnecessary `apk upgrade --no-cache` from builder stage (DK-3) (`89269a4`, `65342b8`)
- **Dockerfile Label Accuracy** — Fixed tool count in LABEL from 124 to 139 (DK-2) (`011cbbb`)
- **Tier 2 File Refactoring** — Split 4 large files (700–986 lines) into modular directory structures (`0cfecdf`)
  - **Phase 1 — Adapter Deduplication**: Extracted shared `registerTool`/`registerResource`/`registerPrompt` logic into `DatabaseAdapter` base class, reducing `NativeSqliteAdapter.ts` (956→727) and `SqliteAdapter.ts` (945→721) (`1dc88c4`)
  - **Phase 3 — Tool File Splits**: Split 3 tool files into directory modules: (`8e0e595`)
- **Deterministic Error Handling** — Structured error responses across all tools (`a0cd242`)
- **Core Tool Handler-Level Error Handling** — 5 core tool handlers now catch errors locally and return `{success: false}` responses (`d142036`)
- **Text Tool Handler-Level Error Handling** — All 13 text tool handlers now catch errors locally and return `{success: false}` responses (`56fc4f0`)
- **Text Tool Column Existence Validation** — All 13 text tools now validate column existence before query execution (`9832a5c`)
  - Identifier validation (`sanitizeIdentifier`) runs first for security, then column existence check (`92d3d5c`)
- **Stats Tool Column Existence Validation** — All 13 stats tools now validate column existence before query execution (`fa09cb4`)

  - Tool definitions are immutable per adapter instance; avoids 13-way array spread on repeat calls (`bd41ce1`)
- **Logger Taint-Breaking Optimization** — `writeToStderr()` uses `"".concat()` instead of per-character copy (`002973d`)
- **Logger Regex Pre-Compilation** — `sanitizeMessage()` and `sanitizeStack()` regex patterns hoisted to module scope (`a6e9bb1`)
- **SQL Validation Regex Pre-Compilation** — `DANGEROUS_SQL_PATTERNS` hoisted to module scope in `DatabaseAdapter.ts` (`08f3434`)


---


- **Missing Annotations**: Added `readOnly(...)` MCP annotations to all 6 window function tools (`sqlite_window_row_number`, `sqlite_window_rank`, `sqlite_window_lag_lead`, `sqlite_window_running_total`, `sqlite_window_moving_avg`, `sqlite_window_ntile`) — these were the only stats-group tools without `annotations`, causing the code mode readonly guard (fail-closed `isWriteTool()`) to incorrectly block them in `readonly: true` mode despite being pure SELECT queries. (`426c6b7`)
- **Input Coercion**: Added `z.preprocess()` coercion for numeric parameters (`limit`, `gridSize`, `srid`, `distance`, `simplifyTolerance`, `centerLat`, `centerLon`, `radius`, `minLat`, `maxLat`, `minLon`, `maxLon`, `lat1`–`lon2`) and enum parameters (`unit`, `geometryType`, `analysisType`, `action`, `format`, `operation`) in geo and SpatiaLite schemas — 22 params total. Non-numeric strings fall back to defaults, invalid enum values fall back to defaults instead of producing raw MCP `-32602` validation frames. (`17b2eac`)
- **Input Coercion**: Added `z.preprocess(coerceBoolean, ...)` coercion for boolean parameters (`forceReload`, `excludeSelf`, `includeGeometry`) in SpatiaLite schemas — non-boolean strings now coerce to defaults instead of producing raw MCP `-32602` validation frames. (`17b2eac`)
- **Validation Leaks**: Fixed Zod output schema errors in JSON tools (`sqlite_json_valid`, `sqlite_json_validate_path`) and core tools (`sqlite_drop_table`, `sqlite_create_index`, `sqlite_drop_index`) that caused the server to return raw MCP `-32602` validation frames instead of structured domain errors, by marking conditional message fields as optional. (`17b2eac`, `e9978af`)
- **Input Coercion**: Handled invalid numeric input types gracefully in JSON operations (`sqlite_json_each`, `sqlite_json_query`, `sqlite_json_analyze_schema`, `sqlite_json_storage_info`) and migration tools (`sqlite_migration_rollback`, `sqlite_migration_history`) by replacing `z.coerce.number()` with `z.preprocess()` for `limit`, `sampleSize`, `id`, and `offset` parameters — non-numeric values now silently fall back to defaults instead of producing raw MCP `-32602` validation frames. (`17b2eac`)
- **Validation Leaks**: Fixed Zod output schema errors in text tools (`sqlite_regex_match`, `sqlite_regex_extract`, `sqlite_text_split`, `sqlite_text_replace`, `sqlite_text_normalize`, `sqlite_text_validate`) and FTS tools (`sqlite_fts_create`, `sqlite_fts_search`, `sqlite_fts_rebuild`, `sqlite_fts_match_info`) that caused raw MCP `-32602` output validation errors on error paths, by marking non-error fields as optional so `{success: false, error: "..."}` responses pass output validation. (`17b2eac`, `e9978af`)
- **Input Coercion**: Added `z.preprocess()` coercion for all numeric parameters in text tool schemas (`limit`, `maxDistance`, `groupIndex`, `start`, `length`, `fuzzyThreshold`, `maxInvalid`) and FTS search `limit` — non-numeric string values now silently fall back to defaults instead of producing raw MCP `-32602` input validation frames. (`17b2eac`)
- **Input Coercion**: Added `z.preprocess()` coercion for all numeric parameters in stats schemas (`limit`, `buckets`, `n`, `threshold`, `maxOutliers`, `degree`, `expectedMean`) and window function schemas (`limit`, `offset`, `windowSize`, `buckets`) — 19 params total. Moved `maxOutliers` min/max refinements (`.min(1).max(500)`) to handler validation to avoid Zod refinement leaks. (`17b2eac`)
- **Input Coercion**: Added `z.preprocess()` coercion for numeric parameters (`limit`, `sampleSize`, `dimensions`) and enum parameters (`metric`) in vector tool schemas — non-numeric strings fall back to defaults, invalid metric values fall back to `"cosine"` default instead of producing raw MCP `-32602` validation frames. (`17b2eac`)
- **Input Coercion**: Added `z.preprocess()` coercion for required array parameters in vector tool schemas (`vector`, `queryVector`, `vector1`, `vector2`, `items`, `ids`) — non-array inputs are coerced to empty arrays to pass SDK `.partial()` validation, then handler-level guards reject them with structured errors instead of raw MCP `-32602` validation frames. (`17b2eac`)
- **Dimension Validation**: Fixed `sqlite_vector_batch_store` only validating the first item's vector dimensions against the table schema — now validates all items individually with per-item error reporting (e.g., `"Dimension mismatch at item[1]"`). (`adef29b`, `ea70099`, `328735a`)
- **Input Coercion**: Added `z.preprocess()` coercion for numeric parameters in admin schemas (`maxErrors`, `mask`) and virtual table schemas (`limit`, `start`, `stop`, `step`, `sampleRows`, `dimensions`) — 12 params total. Moved `dimensions` min/max refinements (`.min(2).max(5)`) to handler validation to prevent Zod refinement leaks. (`17b2eac`)
- **Input Coercion**: Added `z.preprocess()` coercion for `timeout` parameter in `sqlite_execute_code` and moved `.int().min(1000).max(30000)` refinements to handler validation. (`17b2eac`)
- **Refinement Leaks**: Removed `.regex()` from `SavepointSchema.name` in transaction tools — handler already validates with inline regex check. Prevents raw MCP `-32602` on invalid savepoint names. (`6478bbd`)
- **Refinement Leaks**: Added `z.preprocess()` enum coercion for `BeginTransactionSchema.mode` — invalid enum values now coerce to `undefined` and fall to the `"deferred"` default instead of producing raw MCP `-32602` validation frames. (`6478bbd`)
- **JSON Serialization**: Fixed an issue in `sqlite_json_query` where querying a column converted to JSONB would return the raw binary Buffer instead of the parsed JSON string by explicitly wrapping the column selection in `json()`. (`52f4f48`)
- **PRAGMA/EXPLAIN LIMIT**: Fixed `sqlite_read_query` appending `LIMIT 1000` to PRAGMA and EXPLAIN statements, causing syntax errors. Safety limit injection now only applies to SELECT and WITH queries. (`4007068`)
- **Instruction Generation**: Fixed `enabledTools` set in server constructor passing group names (e.g., `"core"`, `"json"`) instead of actual tool names, causing the Active Tools summary at `full` instruction level to never match any tools. (`660d8ee`)
- **Restore Data Loss**: Fixed `sqlite_restore` silently dropping user-created indexes, views, and triggers during backup→restore cycles. The handler only restored tables (`type='table'` from `sqlite_master`), permanently losing all other schema objects. Now restores indexes, views, and triggers from the backup source after table restoration. (`e21be62`)
- **Error Formatting**: Standardized error handling across 11 admin/virtual tool handlers (`create_view`, `drop_view`, `generate_series`, `create_rtree_table`, `create_series_table`, `virtual_table_info`, `drop_virtual_table`, `pragma_table_info`, `append_insight`, `dbstat`, `vacuum`, `analyze_csv_schema`, `create_csv_table`, `list_virtual_tables`, `list_views`, `transaction_execute`) — replaced raw `error.message` (which produces unreadable Zod JSON arrays for validation errors) with `formatHandlerError()` for clean structured error responses. (`65afaaf`, `b3c194e`)
- **Empty Path Validation**: Added pre-validation guards to `sqlite_backup`, `sqlite_restore`, and `sqlite_verify_backup` — empty/blank path strings now return clear `"targetPath/sourcePath/backupPath is required"` errors instead of confusing CWD resolution errors. (`fa7ba18`)
- **Extension Path Resolution**: Fixed `EXTENSIONS_DIR` in `extensions.ts` resolving to the wrong directory after tsup code splitting — the relative path `../../../extensions` was correct for the source tree depth (3 levels) but wrong for compiled output in `dist/` (1 level). Replaced with `findProjectRoot()` that walks up from the compiled file's directory to locate `package.json`, making CSV and future extension loading resilient to any bundler output structure. SpatiaLite was unaffected because it loaded via `SPATIALITE_PATH` env var. (`18bc756`)
- **Error Field Consistency**: Changed error field from `message` to `error` in `{success: false}` responses for `sqlite_verify_backup`, `sqlite_create_rtree_table`, `sqlite_create_series_table`, and `sqlite_transaction_execute` — all error responses now consistently use the `error` field per structured error convention. (`6d6b38a`, `ce4c373`, `ccad74e`)
- **Misleading Note**: Fixed `sqlite_pragma_database_list` showing a "WASM virtual filesystem paths" note in Native mode on Windows — the path comparison now normalizes slashes before comparing, so the note only appears when internal paths genuinely differ (i.e., in WASM mode). (`2927879`)
- **Error Field Consistency**: Fixed `sqlite_append_insight` empty-insight error response using `message` instead of `error` field for `{success: false}` responses — now consistent with the structured error convention used by all other tools. (`6d6b38a`, `ce4c373`, `ccad74e`)
- **Input Coercion**: Added `z.preprocess()` coercion for enum parameters in introspection tool schemas — `operation` (`sqlite_cascade_simulator`), `direction` (`sqlite_topological_sort`), `sections` array (`sqlite_schema_snapshot`), and `checks` array (`sqlite_constraint_analysis`). Invalid enum values now coerce to defaults or are filtered out instead of producing raw MCP `-32602` validation frames. (`17b2eac`)
- **Error Message Leak**: Fixed `sqlite_spatialite_query` exposing internal better-sqlite3 implementation detail ("This statement does not return data. Use run() instead") when called with non-SELECT statements — now returns a clear `"This tool only supports SELECT queries"` message with `QUERY_NOT_SELECT` error code. (`9d94d41`)
- **Phantom Tool Names**: Fixed 11 non-existent tool names in help resource source files (`stats.md`, `text.md`, `geo.md`) that would mislead agents into calling tools that don't exist. Removed `sqlite_stats_covariance`, `sqlite_stats_z_score`, `sqlite_stats_moving_average`, `sqlite_text_pad`, `sqlite_text_template`, `sqlite_text_similarity`, `sqlite_text_word_count`, `sqlite_fts_count`, `sqlite_spatialite_status`. Renamed `sqlite_window_lead_lag` → `sqlite_window_lag_lead`. Added missing real tools to help content. (`4d0b2aa`)
- **Code Mode Groups**: Fixed `gotchas.md` listing only 7 Code Mode API groups — added missing `sqlite.introspection` and `sqlite.migration` which are real groups exposed by the sandbox API. (`96fe304`, `45e9f80`)
- **Output Schema Alignment**: Added missing `warning` field to `JsonSetOutputSchema` and `JsonRemoveOutputSchema` — handlers return a `warning` property when 0 rows are affected, but the output schema did not declare it. Added missing `firstErrorDetail` field to `JsonNormalizeColumnOutputSchema`. Changed `outputFormat` in `JsonNormalizeColumnOutputSchema` from `z.enum()` to `z.string()` to match the input schema change. (`adef29b`)
- **Missing Value Guards**: Added explicit `undefined` guards for payload parameters (`value` in `sqlite_json_set`, `sqlite_json_array_append`, `sqlite_json_update`; `mergeData` in `sqlite_json_merge`; `data` in `sqlite_json_insert`) — the SDK's `.partial()` makes all params optional, so omitting these previously caused a cryptic `"Cannot read properties of undefined"` error instead of a clear `"Missing required parameter: <name>"` structured response. (`ae0dc62`)
- **Input Coercion**: Fixed `sqlite_text_substring` `start` parameter producing a raw MCP `-32602` error when receiving wrong-type input (e.g., `"abc"`). Changed inner schema from required `z.number()` to `z.number().optional()` and added handler-side validation so the preprocess coercion-to-undefined path returns a structured error. (`17b2eac`)
- **Dead Schema Removal**: Deleted 25 orphaned output schemas that had no corresponding tools: 9 vector (`VectorCreate`, `VectorInsert`, `VectorUpsert`, `CosineSimilarity`, `EuclideanDistance`, `DotProduct`, `VectorMagnitude`, `HybridSearch` + result), 3 stats (`StatsDescribe`, `StatsMode`, `StatsMedian`), 3 virtual (`GenerateDates`, `CteRecursive`, `PivotTable`), 3 geo (`GeoNearest` + result, `GeoPolygonContains`, `GeoEncode`), 2 text (`Levenshtein`, `TrigramSimilarity`), 2 JSON (`JsonTree`, `JsonPatch`), 1 FTS (`FtsOptimize`), 3 server (`ServerInfo`, `ServerHealth`, `ListAdapters` — built-in tools use `content` pattern, not `structuredContent`). (`c92847e`)
- **Input Coercion**: Added case-insensitive coercion to `TextNormalizeSchema.mode` — uppercase values like `"NFC"` now coerce to `"nfc"` instead of failing Zod enum validation. (`17b2eac`)
- **Stale References**: Fixed `sqlite://help/stats` referencing `valueColumn` instead of `column` in `running_total` and `moving_avg` examples (both `stats.md` source and compiled `server-instructions.ts`). Fixed codemode `POSITIONAL_PARAM_MAP` and `GROUP_EXAMPLES` still using `tableName` for core tools after the rename to `table`. (`0b7a3a2`)
- **Error Quality**: Added `sqlite_master` table existence validation and `pragma_table_info` column existence validation to all 6 window function tools (`sqlite_window_row_number`, `sqlite_window_rank`, `sqlite_window_lag_lead`, `sqlite_window_running_total`, `sqlite_window_moving_avg`, `sqlite_window_ntile`) — previously relied on SQL execution errors which leaked raw SQL in the error `details` field. Now returns clean `TABLE_NOT_FOUND` / `COLUMN_NOT_FOUND` structured errors consistent with all other tool groups. (`ea0f70d`)
- **Output Schema Alignment**: Added missing `message` field to `VectorBatchStoreOutputSchema` — handler returns `message: "No items provided"` on empty-items path but the output schema did not declare it. (`adef29b`)
- **Dimension Validation**: Fixed `sqlite_vector_store` and `sqlite_vector_batch_store` silently accepting mismatched vector dimensions when the table lacks a `dimensions` column (e.g., tables not created via `sqlite_vector_create_table`). Added a third fallback to `validateDimensions()` that samples an existing vector from the actual vector column to infer expected dimensions. (`adef29b`, `ea70099`, `328735a`)
- **Output Schema Alignment**: Fixed `sqlite_list_views` error path returning bare `formatHandlerError(error)` without required output schema fields (`count`, `views`) — now merges `{count: 0, views: []}` to pass `ListViewsOutputSchema` validation on error paths. (`adef29b`)
- **Output Schema Alignment**: Added missing `skipped` and `warning` fields to `VectorSearchOutputSchema` — handler returns these fields when unparseable vectors are encountered during search, but the output schema did not declare them, causing raw MCP `-32602` errors on direct tool calls that trigger the skip path. (`adef29b`)
- **Missing Annotations**: Added MCP annotations to all 7 SpatiaLite tools (`spatialite_load`, `spatialite_create_table`, `spatialite_query`, `spatialite_index`, `spatialite_analyze`, `spatialite_transform`, `spatialite_import`) — these were the only tools without `annotations`, causing the code mode readonly guard to classify write tools as read-safe. (`426c6b7`)
- **Readonly Guard**: Fixed code mode `isWriteTool()` using fail-open logic (`readOnlyHint !== false`) that treated unannotated tools as read-safe. Inverted to fail-closed (`readOnlyHint === true`) — tools are now assumed to be write tools unless explicitly marked as read-only. Removed redundant `READ_SAFE_PATTERNS` heuristic. Added defense-in-depth warning logging for any unannotated tool blocked in readonly mode. (`cbbad19`)
- **Enum Coercion**: Added `z.preprocess(coerceEnum, ...)` to 6 optional `z.enum()` params that leaked raw MCP `-32602` on explicit empty strings: `orderBy` and `stat` in `GroupByStatsSchema`, `orderDirection` in `TopNSchema`, `method` in `OutlierSchema`, `mode` in `TextTrimSchema`, `tokenizer` in `FtsCreateSchema`, `format` in `FtsMatchInfoSchema`. Empty strings now coerce to `undefined` so `.default()` kicks in. (`c912f07`, `def92ce`)
- **Payload Optimization**: `sqlite_stats_top_n` now auto-excludes long-content TEXT/BLOB columns (matching names like `description`, `body`, `notes`, `content`, `summary`, etc.) when `selectColumns` is not specified. Short identifier columns (`name`, `category`, `email`, etc.) are preserved. A `hint` field in the response lists excluded columns. Use `selectColumns` to override and include specific text columns. (`b559d31`)
- **Code Mode Alias**: Changed `sqlite.stats.describe()` alias mapping from `statsBasic` → `statsSummary` — calling `describe({table: 'foo'})` now returns a table-level summary of all numeric columns, matching the intuitive expectation of "describe a table" rather than requiring a `column` parameter. (`b0d31bb`, `0b7a3a2`, `d959e6f`)
- **Error Field Consistency**: Fixed `sqlite_create_csv_table` using `message` instead of `error` for failure text in two early-return paths (relative path rejection and WASM/CSV unavailability) — now consistent with the structured error convention used by all other tools. (`6d6b38a`, `ce4c373`, `ccad74e`)
- **Input Coercion**: Fixed required numeric parameters in geo tools (`lat1`, `lon1`, `lat2`, `lon2`, `centerLat`, `centerLon`, `radius`, `minLat`, `maxLat`, `minLon`, `maxLon`) producing raw MCP `-32602` errors when receiving wrong-type string inputs (e.g., `"abc"`). Changed schema inner types from required `z.number()` to `z.number().optional()` so `coerceNumber`'s `undefined` fallback passes the SDK boundary, then added `requireCoordinate()` and `requireNumber()` handler-level validators that return structured `{success: false}` errors with `GEO_INVALID_COORDINATES` code. (`17b2eac`)
- **Error Quality**: Added table existence pre-validation to `sqlite_fts_search`, `sqlite_fts_rebuild`, and `sqlite_fts_match_info` — previously, querying a nonexistent FTS table produced a generic `DB_QUERY_FAILED` error with leaked SQL. Now returns a clean `TABLE_NOT_FOUND` structured error consistent with all other text group tools. Extracted reusable `validateTableExists()` from `column-validation.ts`. (`ea0f70d`)
- **Case Sensitivity**: Fixed `sqlite_window_lag_lead` rejecting uppercase `"LAG"`/`"LEAD"` direction values despite the schema description suggesting them. The handler now normalizes direction to lowercase before validation, so `"LAG"`, `"lag"`, and `"Lag"` are all accepted. (`4f66e8c`)
- **Error Field Consistency**: Added missing `code: "VALIDATION_ERROR"` and `category: "validation"` to `sqlite_create_csv_table` and `sqlite_analyze_csv_schema` relative path rejection responses — previously returned bare `{success: false, error: "..."}` without structured error metadata. (`6d6b38a`, `ce4c373`, `ccad74e`)
- **Limit After Filter**: Fixed `sqlite_storage_analysis` `limit` parameter being applied at the SQL level before SpatiaLite system table filtering — `limit: 3` with `excludeSystemTables: true` could return fewer tables than requested because system tables consumed slots in the SQL result set before being filtered out. Limit is now applied via `.slice()` after filtering in both the `dbstat` and fallback code paths. (`b9aa883`)
- **Migration Status Semantics**: `sqlite_migration_record` now inserts with `status: 'recorded'` instead of `'applied'` — distinguishes externally-recorded migrations from those actually executed by `sqlite_migration_apply`. Added `recorded` count to `sqlite_migration_status` output. Status output schema updated to include the new count field. (`672ff38`)
- **Rollback Safety**: `sqlite_migration_rollback` now rejects re-rolling back an already `rolled_back` migration with `ALREADY_ROLLED_BACK` error code — previously would silently re-execute the rollback SQL, which could cause errors for non-idempotent rollback statements. (`f033eeb`)
- **History Filter Completeness**: Added `"recorded"` to `MigrationHistorySchema.status` enum — previously only `["applied", "rolled_back", "failed"]` were available, making it impossible to filter history by `recorded` status. (`adf91fa`)
- **Rollback on Recorded-Only Migrations**: `sqlite_migration_rollback` now handles `recorded`-only migrations (never applied) by marking them as `rolled_back` without executing rollback SQL — previously would blindly execute the rollback SQL even though the migration was never applied, which could cause errors or unintended side effects. Returns `warning` explaining the behavior. (`adf91fa`)
- **Error Suggestion**: Added `MALFORMED_JSON` error suggestion pattern for `"malformed JSON"` errors — commonly triggered when `json_extract()` receives a nonexistent column name (SQLite treats the unresolved identifier as a string literal and attempts to parse it as JSON). The suggestion now guides the agent to verify the column exists with `sqlite_describe_table`, instead of returning a generic `DB_QUERY_FAILED` with no guidance. (`9c3065f`)
- **Error Field Consistency**: Added missing `code: "VALIDATION_ERROR"` and `category: "validation"` to WASM limitation error responses in `sqlite_verify_backup`, `sqlite_create_rtree_table`, `sqlite_create_csv_table`, and `sqlite_analyze_csv_schema` — previously returned bare `{success: false, error: "...", wasmLimitation: true}` without structured error metadata, inconsistent with `sqlite_backup` and `sqlite_restore` which used `formatHandlerError(new ValidationError(...))`. (`6d6b38a`, `ce4c373`, `ccad74e`)
- **Code Quality Audit — Magic JSON-RPC Error Code** — Replaced 4 remaining inline `-32000` literals with `JSONRPC_SERVER_ERROR` constant in `session.ts` (`5d57598`)
- **Transport Feature Backport** — Changed `Referrer-Policy` from `strict-origin-when-cross-origin` to `no-referrer` (API server has no referrer to share) (`b3b4474`)
  - SQLite uses "has no column named X" for INSERT/UPDATE column errors, distinct from "no such column" used by SELECT (`88a39e6`)
  - Changed to throw `ValidationError` with proper `VALIDATION_ERROR` code and `validation` category (`84dd1ad`)
- **Introspection Tools WASM FTS5 Crash** — 5 introspection tools no longer crash when the database contains FTS5 virtual tables in WASM mode (`279b7fa`)
- **`sqlite_json_normalize_column` WASM Compatibility** — Fixed all rows silently failing in WASM mode (`6ad438a`)
- **src/adapters/sqlite/output-schemas.ts**: **Text/FTS Tool Zod Validation Error Handling** — All 17 text and FTS tool handlers now catch Zod validation errors as structured `{success: false}` responses (`328735a`, `4085f2f`)
- **Introspection Tool Zod Validation Error Handling** — All 9 introspection tool handlers now catch Zod validation errors as structured `{success: false}` responses (`0d8823e`)
- **Admin Tool Zod Validation Error Handling** — 11 admin tool handlers now catch Zod/sanitizeIdentifier errors as structured `{success: false}` responses (`b2c4816`, `6853e94`, `3b5c7b4`)
- **Code Mode `log` Alias Mapping** — Fixed `sqlite.migration.log()` pointing to `migrationRecord` instead of `migrationHistory` (`d959e6f`)
- **src/adapters/sqlite/output-schemas.ts**: **JSON Tool Zod Validation Error Handling** — All 23 JSON tool handlers now catch Zod validation errors as structured `{success: false}` responses (`328735a`, `4085f2f`)
- **Core Table Tool Zod Validation Error Handling** — 3 table handlers (`sqlite_create_table`, `sqlite_describe_table`, `sqlite_drop_table`) now catch Zod validation errors as structured `{success: false}` responses (`fcad666`, `c389cd2`)
  - Now returns `valid: null` with message "Spatial index exists (validation inconclusive — common in SpatiaLite 5.x)" (`84dd1ad`)
- **src/adapters/sqlite-native/tools/spatialite.ts**: **SpatiaLite Tool Structured Error Responses** — All 7 SpatiaLite handlers now return structured errors instead of throwing raw MCP exceptions (`cbe8708`)
- **src/utils/errors/suggestions.ts**: **Transaction Tool Structured Error Responses** — All 6 transaction handlers now return structured errors instead of throwing raw MCP exceptions (`257f280`, `8cb5bfe`, `f36d185`)
  - Negative cosine similarity is valid (ranges from -1 to 1) and should be returned when within the limit (`328735a`)
- **src/adapters/sqlite/tools/vector.ts**: **`sqlite_vector_distance` Cosine Metric** — Now returns cosine distance (`1 - similarity`) instead of raw cosine similarity (`8e723f2`)
  - Now returns cosine distance (1.0 for orthogonal, 0 for identical) consistent with euclidean distance semantics (`8e723f2`)
- **Window Function Structured Error Responses** — All 6 window function handlers now return structured errors instead of throwing raw MCP exceptions (`207c852`)
- **`server_health` FTS5 Detection False Negative** — Health check now correctly reports `fts5: true` when FTS5 is compiled in (`c039e08`)
  - Added optional `code` field to `ERROR_SUGGESTIONS` entries; `formatError` prefers `match.code` over category default (`fea917a`)
  - Consistent across all tool groups: core `read_query`/`write_query`, text `fts_search`, vector `search`, JSON `extract` (`acf3870`)
  - `incomplete input` → `QUERY_ERROR` with suggestion to check for missing clauses or closing parentheses (`ac9f4ad`)
- **`sqlite_read_query` Statement Type Validation** — Now rejects non-SELECT statements with clear error messages (`4007068`)
  - WASM adapter (`SqliteAdapter`) already included it via `getAllToolDefinitions()` (`e3b3869`)
- **`sqlite_geo_nearby` `returnColumns` Column Leakage** — Lat/lon columns no longer leak into results when `returnColumns` is specified (`500ecc3`)
- **Geo Tool Structured Error Responses** — All 3 database-accessing geo handlers now return structured errors instead of throwing raw MCP errors (`71a38b7`, `4085f2f`)
  - Added `validateColumnExists()` to validate lat/lon column existence before query execution; previously nonexistent columns silently returned 0 results (`5d57598`)
- **Admin Tool Structured Error Responses** — 4 admin tool handlers now return structured errors instead of throwing raw MCP errors (`b2c4816`, `3b5c7b4`, `cc3b804`)
- **Admin Code Mode Positional Parameters** — Added 12 missing entries in `api.ts` for admin group methods (`f56e5ec`)
  - Example: `sqlite.admin.createView("my_view", "SELECT 1")` now works instead of requiring object syntax (`7fad067`, `0906193`)
- **src/adapters/sqlite/tools/stats/basic.ts**: **Stats Tool Zod Refinement Leak Fixes** — Moved `.min()/.max()` refinements from Zod schemas to handler-level validation for 3 tools (`acd3aed`)
- **Code Mode `help()` Write Method Discoverability** — `help()` now lists all methods regardless of `readonly` flag (`4468ff0`)
  - Nonexistent table errors now return `DB_QUERY_FAILED` code instead of `UNKNOWN_ERROR` (`f4fdd6e`)
- **`createIndex` Code Mode Positional Parameter** — Added missing `indexName` to positional parameter mapping (`105e3fb`)
- **Text Tool `TABLE_NOT_FOUND` Error Priority** — `validateColumnExists` now checks table existence before column existence (`105e3fb`)
- **src/adapters/sqlite/output-schemas.ts**: **Stats Tool Output Schema Error Responses** — All 13 stats output schemas now accommodate `{success: false}` error responses (`774a21f`)
- **Stats Code Mode Help Examples** — Fixed incorrect method names in `GROUP_EXAMPLES` for stats group (`d8cce04`)
- **Codemode Positional Parameter Mapping** — Fixed incorrect parameter name mappings in `api.ts` (`f56e5ec`, `0c24f8f`, `e26a7af`)
  - `ServerInstructions.ts` examples updated to match corrected mappings (`a13b7c0`)
  - `insert` missing `data`, `select` missing `paths`, `query` missing `filterPaths` params (`c883077`)
  - When an index name already exists, `CREATE INDEX IF NOT EXISTS` silently does nothing but the handler always reported "created on table(column)" (`ef92838`, `04b5ce7`, `0203cb3`)
  - WASM tool counts corrected: `starter` 48→44, `search` 36→32, `full` 102→98, `text` group 17→13 (`353ebbe`, `9a25589`, `34113df`)
  - An invalid index path returned `{success: false}` but left the table behind (partial creation) (`1144a78`)
  - Added Resources (8) table with efficiency tip and Prompts (10) table (`99045ad`, `99980f3`)
  - Added stateless mode section for serverless Docker deployments (`96c5865`)
  - Added performance tuning tip for schema cache TTL configuration (`7de4a2a`)
  - Removed Tool Categories table (redundant with Tool Groups table in Tool Filtering) (`dfcf047`)
- **Statement Validation**: Removed `UPSERT` from allowed write prefixes — it is not a valid SQLite leading keyword (`35dc6f0`, `e9b2da9`, `c8711e4`)
- **WASM Capability**: Corrected `fullTextSearch` capability flag to `false` for WASM/sql.js builds (FTS5 is not available) (`3e47cf4`)
- **Verify Backup**: Use structured `formatHandlerError` in `sqlite_verify_backup` early-return error paths (empty path, file not found, ATTACH failure) (`f36d185`)
- **Transaction Methods**: Throw `ValidationError` instead of generic `Error` for invalid savepoint names in native transaction methods (`45c98af`)
- **Index Detection**: Case-insensitive `UNIQUE` detection in `sqlite_get_indexes` (normalize DDL to uppercase before matching) (`51223c4`)
- **PRAGMA Safety**: Block mutating PRAGMAs (assignment form with `=`) in `sqlite_read_query` to prevent privilege escalation via `writable_schema`, `journal_mode`, etc. (`f033eeb`, `0aeac88`, `4fe94bc`)
- **Structured Errors**: Added `structuredContent` to error responses in the tool registration wrapper when tools have `outputSchema`, ensuring clients receive machine-readable error payloads (`b2c4816`)
- **PRAGMA Safety**: Block mutating PRAGMAs in `sqlite_read_query` — assignment form (`=`) always blocked; function-call form (`PRAGMA name(...)`) checked against read-only allowlist (table_info, index_list, foreign_key_list, etc.) (`f033eeb`, `0aeac88`, `4fe94bc`)
- **Transaction Methods**: Removed local `ValidationError` class in favor of plain `Error` — callers already wrap with `formatHandlerError` (`45c98af`)
- **Transaction Rollback**: Preserved `formatted.error` in rollback catch block instead of overwriting with generic rollback message (`66a4f44`, `0939e14`)
- **Transaction Rollback**: Wrapped `rollbackTransaction()` in try/catch to preserve original error context if rollback itself fails (`66a4f44`, `0939e14`)


- **CTE Write-Bypass**: `sqlite_read_query` now blocks `WITH ... INSERT/UPDATE/DELETE` — parses past CTE preamble to verify main statement is `SELECT` or `EXPLAIN` (`f033eeb`)
- **PRAGMA Hardening**: Assignment detection uses anchored regex (`^PRAGMA\s+name\s*=`) instead of `includes("=")` to avoid false positives in string literals; function-call regex handles schema-qualified names (`PRAGMA main.table_info(...)`) (`f033eeb`)
- **Strict Validation**: Removed `.strict()` from all Zod tool input schemas across all tool groups. `.strict()` maps to `additionalProperties: false` in JSON Schema, which causes the MCP SDK to reject unrecognized keys at the framework boundary before handlers can catch, producing raw `-32602` errors instead of structured responses. Handler-level validation (regex, enum checks) already guards against malformed input. (`8d9f807`)
  - `express-rate-limit`: IPv4-mapped IPv6 addresses bypassing per-client rate limiting on dual-stack networks. (`6d87432`)
- **Code Quality Audit — Table Name Validation** — Added regex guard (`/^[a-zA-Z_][a-zA-Z0-9_]*$/`) to native adapter's `describeTable` fallback (`a6e9bb1`)
  - WASM adapter already had this guard; native adapter's fallback path was missing it (`311ab83`, `e3b3869`)
  - **UNRELEASED.md**: `hono`: updated to 4.12.5 (`f05b04b`, `1820303`, `e6346a1`)
- **Docker CVE Remediation** — Patched npm-bundled transitive dependencies in Dockerfile (both stages) (`ad23af5`)
  - CI `npm audit` gate now hard-fails on moderate+ vulnerabilities (removed `continue-on-error`) (`c43ea78`)
  - Added `Referrer-Policy` and `Strict-Transport-Security` HTTP security headers (5 → 7 total) (`b3b4474`)
  - WHERE clause validation now blocks `; SELECT` stacked query injection (`d65b7d4`, `7cb3ae5`, `a1d5d0a`)

## [1.0.2] - 2026-02-04



---

## [1.0.1] - 2026-02-04




- MIT license badge color (yellow → blue) for consistency (`92782da`)

---

## [1.0.0] - 2026-02-04




- **`sqlite_spatialite_analyze` Geometry Output Control** — New `includeGeometry` parameter to reduce payload size (`2642b35`)
  - When `false` (default), omits full WKT geometry from `nearest_neighbor` and `point_in_polygon` results (`79793ef`)

- **`sqlite_dbstat` System Table Filter** — New `excludeSystemTables` parameter to hide SpatiaLite metadata (`478fc5d`)
  - Default is `false` to preserve backward compatibility (`79793ef`)

- **src/constants/ServerInstructions.ts**: **`sqlite_list_tables` Tool Description** — Fixed misleading "row counts" description (`dc32bfe`)

- **`sqlite_json_normalize_column` Output Format Control** — New `outputFormat` parameter for normalization output (`7cce8e4`)
  - `preserve` (default): Keeps original format (text→text, JSONB→JSONB) (`0facf1a`)

- **`sqlite_list_views` System View Filter** — New `excludeSystemViews` parameter to hide SpatiaLite views (`6d70e15`)

- **`sqlite_get_indexes` System Index Filter** — New `excludeSystemIndexes` parameter to hide SpatiaLite indexes (`4458c55`)

- **`sqlite_list_tables` System Table Filter** — New `excludeSystemTables` parameter to hide SpatiaLite metadata (`64fe7d0`)


- **Polynomial Regression Support** — `sqlite_stats_regression` now supports degree 1-3 polynomial fits (`d3da3d2`)

  - FTS5 shadow tables (`_fts_*`) are automatically skipped in table listings (`c96b65c`, `23b1cb9`)
  - Tables that fail `PRAGMA table_info()` are skipped rather than failing the entire operation (`23b1cb9`)
  - `COUNT(*)` errors on virtual tables return `rowCount: 0` instead of throwing (`353ebbe`)

- **MCP Resource Template Registration** — Fixed `sqlite_table_schema` templated resource not matching client requests (`d54fd53`, `1e3ef59`)


- **PRAGMA Compile Options Filter** — `sqlite_pragma_compile_options` now supports `filter` parameter (`353ebbe`)
  - Case-insensitive substring match to limit returned options (e.g., `filter: "FTS"` returns only FTS-related options) (`221e283`)


- **Stats Tool Column Selection** — `sqlite_stats_top_n` now supports `selectColumns` parameter (`fa09cb4`)

- **FTS5 Auto-Sync Triggers** — `sqlite_fts_create` now automatically creates sync triggers (`4d66f05`, `fcce71a`)

- **FTS5 Wildcard Query Support** — `sqlite_fts_search` now supports list-all queries (`cc6ca0e`)
  - Query `*` or empty string returns all FTS table contents without MATCH filtering (`3000973`)
  - Returns rows ordered by rowid with `rank: null` (`67e3cdd`)

- **Phonetic Match Verbosity Control** — `sqlite_phonetic_match` now supports `includeRowData` option (`69dfa93`, `09df383`, `6c62ec7`)
  - Backward compatible: existing calls behave identically (`5f7d17b`)

  - `--csv` flag to load CSV extension for CSV virtual tables (`8583a30`, `c982a89`)
  - `--spatialite` flag to load SpatiaLite extension for GIS capabilities (`90ab1ee`, `b68a6f7`)


- **HTTP/SSE Streaming Transport** — Enhanced HTTP transport with session management and SSE (`96c5865`)
  - **Stateful mode (default)**: Multi-session management with SSE streaming for notifications (`96c5865`)
  - **Stateless mode (`--stateless`)**: Lightweight serverless-compatible mode for Lambda/Workers (`96c5865`)
  - Health endpoint reports active session count and transport mode (`56ec758`)
  - `sqlite_append_insight` tool: Add business insights discovered during data analysis (`87393e5`)
  - `memo://insights` resource: Synthesized memo of all captured insights (`748772c`)
  - Insights manager singleton for in-memory insight storage (`485413c`)
- **Advanced Search Tool** — Multi-mode text search (`086c22c`, `86185ab`)
- **Interactive Demo Prompt** — Flagship MCP demonstration (`5147a54`)
  - `sqlite_demo` prompt for interactive capability walkthrough (`5147a54`)
- **Modern Tool Registration** — Migrated from deprecated `server.tool()` to `server.registerTool()` API (`aa4f5a8`)
  - Progress token extraction from `extra._meta` enables progress notifications (`231efbd`)
  - Schema, tables, and indexes cached to reduce repeated introspection queries (`7310db8`, `a4338cc`, `2dc0042`)
  - Fixed N+1 query pattern in `sqlite://indexes` resource (`055f318`, `ac9f4ad`)

  - `sqlite_spatialite_analyze` — Spatial analysis (nearest neighbor, point-in-polygon) (`2642b35`)
  - `sqlite_spatialite_transform` — Geometry operations (buffer, union, intersection) (`2642b35`)

- **Admin/PRAGMA Tools** — Added 8 new database administration tools (100 total) (`61dc56e`)
  - `sqlite_restore`: Restore database from backup file (`444c85e`)
  - `sqlite_pragma_database_list`: List all attached databases (`7c16645`)
  - `sqlite_pragma_settings`: Get or set PRAGMA values (`c6fbde9`)
- **MCP Tool Annotations (2025-11-25 spec)** — Added behavioral hints to all 73 tools (`53bb5e8`)
- **src/adapters/sqlite/resources.ts**: **MCP Resource Annotations (2025-11-25 spec)** — Added metadata hints to all 7 resources (`d6b5bd9`)
- **Whitelist-Style Tool Filtering** — Enhanced tool filtering to match postgres-mcp syntax (`39b4c3f`)
  - **Backward compatible**: Legacy exclusion syntax (`-vector,-geo`) still works (`5f7d17b`)
- **src/constants/ServerInstructions.ts**: **ServerInstructions for AI Agents** — Added automated instruction delivery to MCP clients (`ee5a162`)
- **MCP Enhanced Logging** — Full MCP protocol-compliant structured logging (`93cb69e`, `bc7be19`, `1543065`)
  - Sensitive data redaction for OAuth 2.1 configuration fields (`b32e982`)
  - Log injection prevention via control character sanitization (`b32e982`)
- Initial repository setup (`f1f1b20`)


  - `sqlite_pragma_compile_options`: Added note that WASM may show FTS3, not FTS5 (`353ebbe`)
  - R-Tree and CSV tools: Clarified these return graceful errors with `wasmLimitation: true` in WASM mode (`353ebbe`, `c6532f9`)


  - Changed `tableCount` to `objectCount` and `tables` to `objects` (`44c28f7`)




- **`sqlite_dbstat` Parameter Clarification** — Updated `excludeSystemTables` description for accuracy (`478fc5d`)

- **`sqlite_dbstat` FTS5 Shadow Table Filtering** — Now filters FTS5 shadow tables when `excludeSystemTables: true` (`353ebbe`)


  - `sqlite_list_views` is in the admin group, not core; reference was misleading in core tools table (`6d70e15`)

  - `progress-utils.ts`: Replaced deprecated `Server` type import with structural interface (`NotificationSender`) (`444f740`, `c650fb4`)

- **`sqlite_generate_series` Pure JS Implementation** — Removed unnecessary native SQLite attempt (`774d784`)
  - Native `generate_series()` virtual table was always failing, wasting a database call (`774d784`)


- **`sqlite_json_normalize_column` Default Behavior** — Changed default `outputFormat` from `text` to `preserve` (`0facf1a`)

- **ServerInstructions.ts `sqlite_json_each` Payload Warning** — Added explicit warning about output row multiplication (`6d6870b`)



- **`sqlite_dbstat` WASM Fallback Enhancement** — Added table count to basic stats in WASM mode (`353ebbe`)
  - When dbstat virtual table is unavailable, now returns `tableCount` in addition to `pageCount` (`7d9cf9e`, `fc27f74`, `24396d1`)

- **CSV Tool Messages WASM Clarity** — Improved error messages for `sqlite_create_csv_table` and `sqlite_analyze_csv_schema` (`7d9cf9e`)
  - `wasmLimitation` flag is now dynamic based on actual runtime environment (`353ebbe`)



- **`sqlite_vector_search` Payload Optimization** — Vector data now excluded from results when not explicitly requested (`95e1574`)
  - Vector data still included when `returnColumns` is empty or explicitly includes the vector column (`9093f91`, `12deb2a`)



- **`sqlite_pragma_database_list` Configured Path Visibility** — Added `configuredPath` field to output (`7c16645`)



  - New `tokenize` parameter (default: `true`) splits column values into words for per-token comparison (`9608512`)






  - Fixed parameter names: `table` → `tableName`/`sourceTable` to match actual tool schema (`9f9c2d8`, `2ff7044`, `a276a74`)



- **`sqlite_json_normalize_column` JSONB Conversion Consistency** — JSONB rows now always converted to normalized text format (`7f1eed3`)


- **`sqlite_json_storage_info` Mixed Format Recommendation** — Fixed misleading recommendation when column has both text and JSONB rows (`79ef1ed`)

- **`sqlite_spatialite_transform` Buffer Auto-Simplification** — Buffer operation now auto-simplifies output by default (`2642b35`)


- **`sqlite_dbstat` Limit Parameter** — Added configurable `limit` parameter (default: 100) (`353ebbe`)


  - Parameter description now includes: "0.3-0.4 for loose matching, 0.6-0.8 for strict matching" (`2642b35`)



- **`sqlite_spatialite_analyze` Self-Match Filtering** — Added `excludeSelf` parameter (default: true) (`2642b35`)

- **`sqlite_spatialite_transform` Buffer Simplification** — Added `simplifyTolerance` parameter (`2642b35`)

  - Updated targetTable parameter description with geometry type guidance (`3eb4bfa`)


- **`sqlite_text_split` Per-Row Output Structure** — Improved output for row traceability (`aebef36`)

- **ServerInstructions.ts WASM Tool Count** — Corrected `starter` preset count for WASM mode (`353ebbe`, `34113df`)

  - The `json()` function used for normalization returns text JSON, not JSONB binary (`2929132`, `21d669a`, `1dcde83`)


  - Added CSV Virtual Tables examples to Database Administration section showing `sqlite_analyze_csv_schema` and `sqlite_create_csv_table` with absolute path usage (`2dc0042`, `0b7e5a2`, `444c85e`)

  - Added `sqlite_stats_outliers` example with IQR/Z-score method options (`0906193`)

  - For JSON collections, must use `allowExpressions: true` with `json_extract(data, '$.field')` for groupByColumn (`fdbf55c`)


- **ServerInstructions.ts Text Processing Examples** — Updated TOOL_REFERENCE section (`fc8a4b9`, `beff9e6`)


- **WASM Mode FTS5 Graceful Handling** — FTS5 tools now return helpful errors instead of crashes in WASM mode (`7d5616c`, `5732862`)



- **Simplified SpatiaLite Instructions** — Removed manual `sqlite_spatialite_load` step requirement (`caa729f`)
  - SpatiaLite extension and metadata tables are now auto-initialized on first use of any spatial tool (`6811ef3`, `b68a6f7`)
  - Added GeoJSON import example to instructions (`d672a54`, `2593197`, `caa729f`)

- **Node.js 24 LTS Baseline** — Upgraded from Node 20 to Node 24 LTS as the project baseline (`1820303`, `6f6cdef`)
  - `@modelcontextprotocol/sdk`: 1.24.3 → 1.25.3 (`81a91dd`, `25ec1fd`, `f64714d`)

  - Scope enforcement (`read`, `write`, `admin`) working correctly (`3d0ecc8`, `89b3793`)



- **`sqlite_backup` WASM Consistent Error Response** — Backup now returns `success: false` upfront in WASM mode (`f77f7d9`)



- **`sqlite_dbstat` Table-Specific WASM Fallback** — Improved fallback when dbstat virtual table unavailable (`353ebbe`, `478fc5d`)
  - Now provides table-specific estimates: `rowCount`, `estimatedPages` (~100 rows/page), and `totalDatabasePages` (`353ebbe`)


- **FTS5 Tools WASM Upfront Check** — `sqlite_fts_search`, `sqlite_fts_rebuild`, `sqlite_fts_match_info` now check FTS5 availability upfront (`a7c3541`)
  - Now return graceful error response with hint before attempting any SQL execution (`353ebbe`, `7b30ddf`)

- **WASM Adapter Templated Resource Support** — Fixed `sqlite://table/{name}/schema` resource returning "not found" in WASM mode (`e3b3869`)

- **Index Column Population in WASM Adapter** — Fixed `sqlite://indexes` resource returning empty `columns` array (`2dcc15d`, `81fcaf7`, `311ab83`)
  - Added `PRAGMA index_info()` queries to populate column names for each index (`311ab83`)


- **src/adapters/sqlite/tools/json-operations.ts**: **`sqlite_json_group_object` Aggregate Function Support** — New `aggregateFunction` parameter for aggregate values (`21d669a`)

- **`server_health` SpatiaLite Status** — Health check now reports accurate SpatiaLite extension status (`c039e08`)

- **`sqlite_text_split` WASM Rowid Bug** — Fixed rows returning `rowid: 0` for all results (`3e73160`)
  - Changed SQL query from `SELECT rowid, column` to `SELECT rowid as id, column` for consistent behavior (`ebdaf3d`, `4a3e4ca`)
  - Native SQLite (better-sqlite3) was unaffected, but now uses consistent query pattern (`774d784`)

- **`sqlite_list_tables` FTS5 Table Visibility** — FTS5 virtual tables and shadow tables now hidden (`2dc0042`)
  - Virtual tables ending with `_fts` (e.g., `articles_fts`) are now filtered from output (`2dc0042`, `0b7e5a2`, `444c85e`)

- **`sqlite_text_validate` Null Value Display** — Improved accuracy for invalid null/empty values (`0c79a5a`)


- **`sqlite_json_group_array` Expression Support** — Added `allowExpressions` option for consistency with `sqlite_json_group_object` (`a0aad17`)

- **`sqlite_json_update` String Value Escaping** — Fixed "malformed JSON" error when updating string values (`8dd8b65`)
  - String values now wrapped with `JSON.stringify()` before SQL escaping to produce valid JSON (`d0986a4`, `7e3c26e`)




- **False WASM Limitation Detection in Native Mode** — Fixed backup/restore/verify tools incorrectly reporting WASM limitations when running in native mode (`cc3b804`, `c565138`)

- **`sqlite_create_table` SQL Expression Default Values** — Fixed syntax error when using SQL expressions as default values (`af8581b`)

- **JSONB Normalize Corruption Fix** — Fixed `sqlite_json_normalize_column` corrupting JSONB columns (`1dcde83`)


- **WASM Mode Admin Tool Graceful Handling** — 4 admin tools now return structured errors instead of throwing in WASM mode (`3139694`)
  - Updated `ServerInstructions.ts` WASM vs Native table with backup/restore, R-Tree, CSV limitations (`353ebbe`, `34113df`)

- **Restore Tool Security Bypass** — `sqlite_restore` now bypasses SQL validation for internal operations (`7972669`, `c6532f9`, `0bd0bd9`)
  - Internal restore operations (ATTACH, DROP, CREATE, INSERT, DETACH, PRAGMA) pass `skipValidation=true` (`051ff65`)


- **src/adapters/sqlite-native/tools/spatialite.ts**: **SpatiaLite Analyze WKT Output** — Fixed `sqlite_spatialite_analyze` binary geometry output (`2642b35`)
  - `nearest_neighbor` and `point_in_polygon` analysis types now return WKT via `AsText()` instead of raw binary blobs (`2642b35`)

- **Restore Virtual Table Handling** — Fixed `sqlite_restore` failing with virtual table shadow tables (`0bd0bd9`)


- **src/adapters/sqlite/tools/json-operations/query.ts**: **JSON Each Ambiguous Column Fix** — Fixed `sqlite_json_each` "ambiguous column name: id" error (`dd9b250`, `f3573e9`)
  - Source table columns (especially `id`) now properly qualified with table alias (`99045ad`, `99980f3`, `3329c6e`)

- **JSON Group Object Expression Support** — Added `allowExpressions` option to `sqlite_json_group_object` (`16c4790`, `5f17c37`)

- **JSONB Text Serialization Fix** — Fixed `sqlite_json_select` returning binary Buffer for JSONB data (`5f17c37`)

- **JSONB Schema Analysis Fix** — Fixed `sqlite_analyze_json_schema` returning byte indexes for JSONB columns (`452092f`)


- **src/adapters/sqlite/tools/json-helpers.ts**: **JSON Path Column Naming** — Fixed column naming in `json_select` and `json_query` tools (`4a3e4ca`)

- **Text Tool Output Schema Fixes** — Fixed 6 tools with output validation errors (`f32bb67`)



- **JSONB Support in Native Adapter** — Fixed JSONB detection missing in `NativeSqliteAdapter` (`d884caa`)

- **JSONB-Compatible Collection Tables** — Updated `sqlite_create_json_collection` CHECK constraint (`d884caa`)

- **JSON Tool Output Schema Fixes** — Fixed 6 tools with output validation errors (`7923e42`)
  - Updated `ToolConstants.ts` with correct list of all 23 JSON tool names (`a68bff5`)

- **Stats Tool Output Schema Fixes** — Fixed 8 tools with output validation errors (`378bc0f`)

- **src/adapters/sqlite/output-schemas/vector.ts**: **Vector Tool Output Schema Fixes** — Fixed 10 tools with output validation errors (`adef29b`)

- **src/adapters/sqlite/schemas/admin.ts**: **Admin Tool Bug Fixes** — Fixed 4 tools with output schema and logic errors (`b2c4816`, `8d47a58`)


- **SpatiaLite Windows DLL Loading** — Fixed extension loading on Windows (`48063e5`)


- **SpatiaLite Metadata Initialization** — Fixed missing `geometry_columns` table on pre-loaded databases (`a599e87`)

- **SpatiaLite GeoJSON Import Fix** — Fixed SRID constraint violation when importing GeoJSON data (`caa729f`)
  - GeoJSON import now supports `additionalData` columns (was only available for WKT import) (`d672a54`, `2593197`, `caa729f`)



- **Identifier Validation Centralization** — Migrated 83 tool handlers to use centralized `sanitizeIdentifier()` utility (`b4a6457`, `92d3d5c`)

  - `hono`: 4.11.5 → 4.11.7 (moderate severity fix via `@modelcontextprotocol/sdk`) (`48ce4e6`)
- **Log Injection Prevention** — Control character sanitization for log messages (`b32e982`)
- **Sensitive Data Redaction** — Automatic redaction of security-sensitive fields in log context (`b32e982`)
- **CodeQL Taint Tracking Fix** — Resolved static analysis alerts in logger (`002973d`)
- **SQL Injection Protection** — WHERE clause validation and identifier sanitization (adapted from postgres-mcp) (`7cb3ae5`, `a1d5d0a`)
