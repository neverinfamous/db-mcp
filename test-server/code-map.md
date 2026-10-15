# db-mcp Code Map

> **Agent-optimized navigation reference.** Read this before searching the codebase. Covers directory layout, handler→tool mapping, type/schema locations, error hierarchy, and key constants.
>
> Last updated: October 15, 2026

---

## Directory Tree

```
src/
├── cli/                            # CLI module and subcommands
│   ├── commands/
│   │   ├── auth.ts                 # Auth utilities (generate-token)
│   │   ├── config.ts               # Configuration management (dump, validate, set)
│   │   ├── doctor.ts               # Validate environment/config
│   │   ├── init.ts                 # Configuration wizard
│   │   └── start.ts                # Main server start command
│   ├── config-loader.ts            # cosmiconfig integration
│   ├── env.ts                      # Environment variable loading
│   ├── schema.ts                   # CLI configuration schemas
│   └── index.ts                    # CLI orchestrator and routing
├── cli.ts                          # CLI entry point (invokes cli/index.ts)
├── index.ts                        # Barrel re-export for library consumers
├── version.ts                      # SSoT version constant (reads package.json)
│
├── server/
│   ├── mcp-server.ts               # McpServer setup, adapter registration, tool/resource/prompt wiring
│   ├── subscription-manager.ts     # Subscription lifecycle for MCP resources (schema, tables)
│   └── registration/               # Extracted tool/resource registration logic
│       ├── admin-tools.ts          # Registration logic for admin config tools (e.g. server_config)
│       ├── audit-tools.ts          # Registration logic for audit tools (7 tools)
│       ├── built-in-tools.ts       # Registration logic for server_info, server_health, list_adapters
│       ├── help-resources.ts       # Registration logic for sqlite://help resources
│       └── observability-resources.ts  # Registration logic for observability resources (sqlite://metrics)
│
├── types/                          # Core TypeScript types (barrel: types/index.ts)
│   ├── adapter.ts                  # ToolDefinition, ResourceDefinition, PromptDefinition, AdapterCapabilities
│   ├── auth.ts                     # OAuthConfig, OAuthScope, TokenClaims, RequestContext
│   ├── database.ts                 # DatabaseConfig, QueryResult, ColumnInfo, TableInfo, SchemaInfo, IndexInfo
│   ├── filtering.ts                # ToolGroup, MetaGroup, ToolFilterRule, ToolFilterConfig
│   ├── server.ts                   # TransportType, McpServerConfig (incl. authToken, oauth)
│   └── index.ts                    # Barrel — also re-exports error classes from utils/errors
│
├── constants/
│   ├── server-instructions.ts      # Generated: slim INSTRUCTIONS constant (~680 chars) + HELP_CONTENT map (per-group help)
│   └── server-instructions/        # Source .md files for each help resource
│       ├── overview.md             # Root help content (sqlite://help)
│       ├── gotchas.md              # Common gotchas and critical usage patterns
│       ├── admin.md                # Admin group help
│       ├── core.md                 # Core group help
│       ├── geo.md                  # Geo group help
│       ├── introspection.md        # Introspection group help
│       ├── json.md                 # JSON group help
│       ├── migration.md            # Migration group help
│       ├── monitoring.md           # Monitoring group help
│       ├── performance.md          # Performance group help
│       ├── schema.md               # Schema group help
│       ├── stats.md                # Stats group help
│       ├── text.md                 # Text group help
│       ├── transactions.md         # Transactions group help
│       └── vector.md               # Vector group help
│
├── filtering/
│   ├── tool-constants.ts           # TOOL_GROUPS arrays, META_GROUPS shortcuts, group→tools map
│   └── tool-filter.ts              # ToolFilter class — parse/apply --tool-filter expressions
│
├── observability/                  # System telemetry and sidecar databases
│   ├── system-db.ts                # SystemDb — sidecar SQLite for internal metrics/audit storage
│   ├── metrics.ts                  # MetricsRegistry — tracks execution latency and percentiles
│   └── index.ts                    # Barrel
│
├── utils/
│   ├── annotations.ts              # MCP tool annotation helpers (readOnly, destructive hints)
│   ├── icons.ts                    # MCP icon definitions per tool group
│   ├── identifiers.ts              # SQL identifier validation/sanitization (table names, columns)
│   ├── validate-json-path.ts       # JSONPath validation helper (prefix, unbalanced brackets/quotes, null bytes)
│   ├── progress-utils.ts           # MCP progress notification helpers
│   ├── stream-utils.ts             # MCP streaming result chunks utility
│   ├── resource-annotations.ts     # MCP resource annotation helpers
│   ├── where-clause.ts             # WHERE clause builder/validator
│   ├── validate-path.ts            # Path traversal validation (shared by attach_database, vacuum_into, dump)
│   ├── index.ts                    # Barrel re-export
│   ├── errors/                     # Error class hierarchy (see § Error Classes below)
│   │   ├── base.ts                 # DbMcpError (abstract base) — auto-refines generic codes via suggestions
│   │   ├── categories.ts           # ErrorCategory enum + ErrorResponse interface
│   │   ├── classes.ts              # 14 concrete error subclasses
│   │   ├── error-response-fields.ts # ErrorResponseFields mixin (SSoT, re-exported from format.ts)
│   │   ├── format.ts               # formatHandlerError() — structured {success:false} builder
│   │   ├── suggestions.ts          # Error suggestion helpers (typo hints, table/column suggestions)
│   │   └── index.ts                # Barrel
│   └── logger/
│       ├── logger.ts               # Logger class (structured JSON, severity filtering)
│       ├── module-logger.ts        # createModuleLogger() factory
│       ├── error-codes.ts          # Module-prefixed error code constants
│       ├── types.ts                # LogLevel, LogEntry types
│       └── index.ts                # Barrel
│
├── auth/                           # OAuth 2.1 implementation
│   ├── auth-context.ts             # Auth context utilities
│   ├── middleware/                  # Express-style OAuth middleware (split from middleware.ts)
│   │   ├── core.ts                 # Core middleware orchestration
│   │   ├── express-auth.ts         # Express auth middleware
│   │   ├── express-scopes.ts       # Express scope enforcement middleware
│   │   ├── extraction.ts           # Token extraction helpers
│   │   ├── types.d.ts              # Middleware type declarations
│   │   └── index.ts                # Barrel
│   ├── token-validator.ts          # JWT/JWKS token validation
│   ├── scopes/                     # Scope parsing, enforcement (split from scopes.ts)
│   │   ├── constants.ts            # Standard OAuth scope definitions (SCOPES, BASE_SCOPES)
│   │   ├── display.ts              # Scope display name helpers
│   │   ├── enforcement.ts          # Runtime enforcement (scopeGrantsToolAccess, etc.)
│   │   ├── mapping.ts              # Dynamic set derivation (ADMIN_TOOLS, READ_ONLY_TOOLS, WRITE_TOOLS)
│   │   ├── validation.ts           # Scope string validation
│   │   └── index.ts                # Barrel
│   ├── scope-map.ts                # Tool→scope mapping
│   ├── oauth-resource-server.ts    # RFC 9728 /.well-known/oauth-protected-resource
│   ├── authorization-server-discovery.ts  # RFC 8414 auth server metadata discovery
│   ├── transport-agnostic.ts       # Non-Express auth re-exports for transport portability
│   ├── errors.ts                   # OAuth-specific error classes
│   └── types.ts                    # OAuth TypeScript types
│
├── audit/                          # Audit logging subsystem
│   ├── types.ts                    # AuditEntry, AuditConfig, BackupConfig, SnapshotMetadata types
│   ├── logger.ts                   # AuditLogger — async-buffered SystemDb SQLite writer
│   ├── interceptor.ts              # createAuditInterceptor() — wraps tool handlers with around(), reads OAuth identity from AsyncLocalStorage
│   ├── backup-manager.ts           # BackupManager — pre-mutation DDL snapshots (gzip)
│   └── index.ts                    # Barrel
│
├── transports/
│   └── http/
│       ├── transport.ts            # HTTP/SSE transport (Streamable HTTP + legacy SSE)
│       ├── session.ts              # Session management (stateful + stateless modes)
│       ├── middleware.ts            # Security headers, rate limiting, CORS, body parsing, DNS rebinding guard
│       ├── oauth.ts                # OAuth 2.1 integration middleware
│       ├── type-adapters.ts        # Hono→Express type bridges
│       ├── types.ts                # HTTP transport types
│       └── index.ts                # Barrel
│
├── codemode/                       # Code Mode sandbox (secure JS execution)
│   ├── sandbox.ts                  # SandboxPool lifecycle manager
│   ├── sandbox-factory.ts          # Sandbox creation factory
│   ├── auto-return.ts              # Last-expression auto-return transform (IIFE helper)
│   ├── worker-sandbox.ts           # Worker thread sandbox (MessagePort RPC bridge)
│   ├── worker-script.ts            # Worker thread entry point (isolated-vm restrictions)
│   ├── api.ts                      # sqlite.* API bridge (exposes tools to sandbox)
│   ├── api-constants.ts            # API bridge constants and JSON-RPC codes
│   ├── security.ts                 # Code validation (blocked patterns, injection prevention)
│   ├── types.ts                    # Sandbox TypeScript types
│   └── index.ts                    # Barrel
│
├── adapters/
│   ├── database-adapter.ts         # Abstract DatabaseAdapter base class
│   ├── query-validation.ts         # Shared query validation (SELECT vs write detection)
│   ├── sqlite-helpers.ts           # Shared SQLite helper utilities
│   │
│   ├── sqlite/                     # ── WASM adapter (sql.js) ──
│   │   ├── sqlite-adapter.ts       # SqliteAdapter class (extends DatabaseAdapter)
│   │   ├── read-write-lock.ts      # Reader-writer lock for HTTP request serialization
│   │   ├── query-executor.ts       # WASM query execution
│   │   ├── schema-manager.ts       # Schema cache + metadata (TTL-based)
│   │   ├── json-utils.ts           # JSON column detection and normalization
│   │   ├── types.ts                # WASM-specific Zod schemas + TS types
│   │   ├── resources.ts            # 11 data MCP resources (schema, tables, indexes, compile_options, etc.)
│   │   ├── index.ts                # Barrel
│   │   ├── schemas/                # Zod outputSchema definitions per group (see § below)
│   │   ├── prompts/                # 10 MCP prompts
│   │   └── tools/                  # Tool handler files
│   │
│   └── sqlite-native/              # ── Native adapter (better-sqlite3) ──
│       ├── native-sqlite-adapter.ts     # NativeSqliteAdapter class (extends DatabaseAdapter)
│       ├── native-query-executor.ts     # Native query execution
│       ├── extensions.ts               # Extension loader (CSV, SpatiaLite) — uses findProjectRoot()
│       ├── transaction-methods.ts      # Transaction state management
│       ├── registration/               # Extracted tool/resource registration logic
│       │   └── index.ts
│       ├── index.ts                    # Barrel
│       └── tools/                      # Native-only tool handlers
```

---

## Handler → Tool Mapping

### Migration Tools (`sqlite.migration.*`)

| Tool Name | Code Mode Method / Aliases | Implementation File | Schema File | Dependencies / Helpers |
| --- | --- | --- | --- | --- |
| `sqlite_migration_init` | `migrationInit`, `init`, `setup` | `src/adapters/sqlite/tools/migration/tracking/init.ts` | `src/adapters/sqlite/schemas/migration.ts` | `migration/helpers.ts`, `utils/errors/index.ts` |
| `sqlite_migration_record` | `migrationRecord`, `record` | `src/adapters/sqlite/tools/migration/tracking/record.ts` | `src/adapters/sqlite/schemas/migration.ts` | `migration/helpers.ts`, `utils/row-accessors.ts` |
| `sqlite_migration_apply` | `migrationApply`, `apply`, `run` | `src/adapters/sqlite/tools/migration/tracking/apply.ts` | `src/adapters/sqlite/schemas/migration.ts` | `migration/helpers.ts`, `utils/row-accessors.ts`, `utils/progress-utils.ts` |
| `sqlite_migration_rollback` | `migrationRollback`, `rollback`, `undo` | `src/adapters/sqlite/tools/migration/tracking/rollback.ts` | `src/adapters/sqlite/schemas/migration.ts` | `migration/helpers.ts`, `utils/row-accessors.ts` |
| `sqlite_migration_history` | `migrationHistory`, `history`, `log` | `src/adapters/sqlite/tools/migration/tracking/history.ts` | `src/adapters/sqlite/schemas/migration.ts` | `migration/helpers.ts` |
| `sqlite_migration_status` | `migrationStatus`, `status` | `src/adapters/sqlite/tools/migration/tracking/status.ts` | `src/adapters/sqlite/schemas/migration.ts` | `migration/helpers.ts`, `utils/row-accessors.ts` |

### Utility Files (no tools, shared helpers)

Files that provide shared logic but do **not** register tools:

| File                             | Purpose                                                                                                                                                                    |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core/tables.ts`                 | Also exports `isSpatialiteSystemTable()`, `isSpatialiteSystemView()`, `isSpatialiteSystemIndex()` — used by core + introspection tools for `excludeSystemTables` filtering |
| `column-validation.ts`           | `validateColumnExists()`, `validateTableExists()` — used by geo, stats, text, FTS, window, json                                                                            |
| `json-operations/helpers.ts`     | Shared JSON query/aggregation helpers (`resolveConditionsPolymorphism`, `validateJsonKeysPath`, `validateJsonEachPath`, `isRowidAlias`, `resolveAndValidateGroupColumn`) |
| `json-helpers/helpers.ts`        | JSON helper utilities (`extractColumnNameFromPath`, `getUniqueColumnNames`, `isDateObject`, `serializeJson`)                                                               |
| `text/helpers.ts`                | Text processing shared logic                                                                                                                                               |
| `text/fts-utils.ts`              | FTS5 availability check (`isFts5Available`) and error formatting (`createFts5UnavailableError`)                                                                            |
| `stats/helpers.ts`               | Stats calculation utilities                                                                                                                                                |
| `stats/inference.ts`             | Statistical type inference engine                                                                                                                                          |
| `stats/math-helpers.ts`          | Math utility functions (median, std dev)                                                                                                                                   |
| `vector/helpers.ts`              | Vector math utilities                                                                                                                                                      |
| `vector/schemas.ts`              | Zod schemas for vector tools                                                                                                                                               |
| `vector/tools.ts`                | Vector tool registration barrel                                                                                                                                            |
| `admin/helpers.ts`               | Admin tool shared utilities                                                                                                                                                |
| `admin/backup/restore-helpers.ts`| Restore & verify backup helpers (single-pass SQL comment/literal tokenizer, DDL security validation, active transaction guard, system table & contentless FTS5 restoration)|
| `migration/helpers.ts`           | Migration helper utilities (SHA-256 dedup with CR/CRLF normalization, main-schema-qualified tracking table verification, trigger-aware SQL validation, mutex lock). Migration tools import output schemas directly from `../../schemas/migration.js`. |
| `virtual/helpers.ts`             | Virtual table helper utilities                                                                                                                                             |
| `introspection/graph/helpers.ts` | FK graph traversal helpers                                                                                                                                                 |
| `introspection/diagnostics/helpers.ts` | Query plan, index audit, bloat & schema risk helpers (EXPLAIN normalization, CTE DDL safety, lexical index classification, comment-stripped virtual/shadow/_mcp_ table filtering, alias & dotted table resolution) |
| `performance/anomaly-helpers.ts` | Anomaly detection helpers (`preprocessDetectAnomaliesInput`, `resolveAnomalyTargets`, `resolveRowidExpr`, `round4` for unshadowed rowid resolution, dotted/qualified column canonicalization, and extreme IEEE-754 float scaling) |
| `spatialite/schemas.ts` (native) | Zod schemas for SpatiaLite tools                                                                                                                                           |
| `spatialite/loader.ts` (native)  | SpatiaLite extension loader + path resolution                                                                                                                              |
| `spatialite/identifiers.ts` (native) | Shared SpatiaLite table/column identifier resolution (`resolveSpatialTable`, `resolveSpatialColumn`, `parseSpatialIdentifier`) supporting outer-quoted, schema-qualified, and dotted identifiers |
| `spatialite/import-helpers.ts` (native) | SpatiaLite import helpers (`parseGeoJsonFeatures`, `parseWktGeometry`, `mergeAdditionalData`, `processAdditionalData`) |

---

## Output Schemas (`src/adapters/sqlite/schemas/`)

Zod schemas that define the `outputSchema` for MCP tool responses. All output schemas are centralized here with named exports — **zero inline definitions** remain across all tool groups.

> **Invariant Test:** `tests/adapters/tool-output-schemas.test.ts` enforces that every tool has an `outputSchema`, every schema is a valid Zod schema, every schema accepts error responses, every schema references a centralized export (no inline `z.object()`), and no orphan schemas exist. Adding a tool without an outputSchema will fail CI.

| File               | Groups Covered                                                                                                                                                                                                                   |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `common.ts`        | Shared base schemas (e.g., success/error shape)                                                                                                                                                                                  |
| `error-mixin.ts`   | `ErrorFieldsMixin` — 6 optional error fields merged into all output schemas                                                                                                                                                      |
| `core.ts`          | Core group output schemas                                                                                                                                                                                                        |
| `schema.ts`        | Schema group output schemas                                                                                                                                                                                                      |
| `performance.ts`   | Performance group output schemas                                                                                                                                                                                                 |
| `monitoring.ts`    | Monitoring group output schemas                                                                                                                                                                                                  |
| `json.ts`          | JSON group output schemas                                                                                                                                                                                                        |
| `text.ts`          | Text group output schemas (incl. `TextConcatOutputSchema`, `TextTrimOutputSchema`, `TextCaseOutputSchema`, `TextSubstringOutputSchema`, `AdvancedSearchOutputSchema`, `HybridSearchOutputSchema`)                                                            |
| `fts.ts`           | FTS5 output schemas                                                                                                                                                                                                              |
| `stats.ts`         | Stats group output schemas (incl. `StatsHypothesisOutputSchema`)                                                                                                                                                                 |
| `vector.ts`        | Vector group output schemas                                                                                                                                                                                                      |
| `admin.ts`         | Admin group and server-audit output schemas (incl. `DbstatOutputSchema`, and 6 `Audit*OutputSchema` definitions)                                                                                                                 |
| `geo.ts`           | Geo group output schemas                                                                                                                                                                                                         |
| `introspection.ts` | Introspection group output schemas (10 schemas: DependencyGraph, TopologicalSort, CascadeSimulator, SchemaSnapshotShape, SchemaSnapshot, SchemaDiff, ConstraintAnalysis, MigrationRisks, StorageAnalysis, IndexAudit, QueryPlan) |
| `migration.ts`     | Migration group output schemas (7 schemas: MigrationInit, MigrationRecord, MigrationApply, MigrationRollback, MigrationHistory, MigrationStatus + MigrationRecordEntry)                                                          |
| `virtual.ts`       | Virtual table output schemas (7 schemas: ListVirtualTables, VirtualTableInfo, DropVirtualTable, CreateCsvTable, AnalyzeCsvSchema, CreateRtreeTable, CreateSeriesTable)                                                           |
| `native.ts`        | Native-only output schemas (transactions — 8 schemas, window functions — 6 schemas)                                                                                                                                              |
| `spatialite.ts`    | SpatiaLite output schemas (7 tools — native only)                                                                                                                                                                                |
| `server.ts`        | Type aliases for core output schemas (built-in tools use `content` pattern, not `structuredContent`)                                                                                                                             |
| `index.ts`         | Barrel re-export                                                                                                                                                                                                                 |

---

## Resources

<!-- BEGIN: RESOURCES -->
| URI | Name |
| --- | ---- |
| `sqlite://schema` | sqlite_schema |
| `sqlite://tables` | sqlite_tables |
| `sqlite://table/{tableName}/schema` | sqlite_table_schema |
| `sqlite://indexes` | sqlite_indexes |
| `sqlite://views` | sqlite_views |
| `sqlite://health` | sqlite_health |
| `sqlite://meta` | sqlite_meta |
| `sqlite://compile_options` | sqlite_compile_options |
| `sqlite://pragma` | sqlite_pragma |

<!-- END: RESOURCES -->

---

## Prompts (`src/adapters/sqlite/prompts/`)

<!-- BEGIN: PROMPTS -->
| Prompt | Description |
| ------ | ----------- |
| `sqlite_data_analysis` | Analyze data patterns and provide insights |
| `sqlite_summarize_table` | Intelligent table analysis and summary generation with key statistics |
| `sqlite_hybrid_search_workflow` | Hybrid keyword + semantic search implementation workflow |
| `sqlite_demo` | Interactive walkthrough demonstrating MCP SQLite capabilities |
| `sqlite_query_builder` | Help construct SQL queries for common operations |
| `sqlite_migration` | Help create database migration scripts |
| `sqlite_debug_query` | Help debug a SQL query that is not working as expected |
| `sqlite_explain_schema` | Explain the structure and relationships in this SQLite database |
| `sqlite_optimization` | Analyze and suggest database optimizations |
| `sqlite_documentation` | Generate documentation for the database schema |

<!-- END: PROMPTS -->

Prompts with required arguments expose typed `argsSchema` via `prompts/list`. All-optional and zero-arg prompts correctly omit `argsSchema`.

---

## Error Class Hierarchy

All errors extend `DbMcpError` (defined in `src/utils/errors/base.ts`). Every tool returns structured `{success: false, error, code, category, suggestion, recoverable}` via `formatHandlerError()` — never raw MCP exceptions.

The `DbMcpError` constructor auto-refines generic codes (`DB_QUERY_FAILED`, `DB_WRITE_FAILED`, `QUERY_ERROR`, `RESOURCE_ERROR`, `UNKNOWN_ERROR`) to more specific codes (e.g., `TABLE_NOT_FOUND`, `COLUMN_NOT_FOUND`, `VIEW_NOT_FOUND`, `FILE_NOT_FOUND`, `MALFORMED_JSON`, `TRANSACTION_CONFLICT`) when the error message matches a suggestion pattern.

```
DbMcpError (base.ts)
├── ValidationError              code: VALIDATION_ERROR      category: validation
├── ConnectionError              code: CONNECTION_ERROR       category: connection      recoverable: true
├── QueryError                   code: QUERY_ERROR            category: query            accepts: sql option
├── PermissionError              code: PERMISSION_ERROR       category: permission
├── ResourceNotFoundError        code: RESOURCE_NOT_FOUND     category: resource         accepts: resourceType, resourceName
├── ConfigurationError           code: CONFIG_ERROR           category: config
├── InternalError                code: INTERNAL_ERROR         category: internal
├── AuthenticationError          code: AUTHENTICATION_ERROR   category: authentication
├── AuthorizationError           code: AUTHORIZATION_ERROR    category: authorization
├── TransactionError             code: TRANSACTION_ERROR      category: query            recoverable: true
├── ExtensionNotAvailableError   code: EXTENSION_MISSING      category: config           accepts: extensionName
├── TimeoutError                 code: TIMEOUT_ERROR          category: timeout          recoverable: true   accepts: timeoutMs
├── RateLimitError               code: RATE_LIMIT_ERROR       category: rate_limit       recoverable: true   accepts: retryAfterMs, limit
└── ConflictError                code: CONFLICT_ERROR         category: query            recoverable: true   accepts: conflictType
```

**Usage pattern** — all tool handlers:

```typescript
import { ValidationError } from "../../utils/errors/index.js";
import { formatHandlerError } from "../../utils/errors/index.js";

// Throw typed errors:
throw new ValidationError("Table name required", "TABLE_NAME_REQUIRED", {
  suggestion: "Provide a valid table name",
});

// Catch at handler boundary:
catch (error) {
  return formatHandlerError(error);
}
```

**Error suggestions** — `src/utils/errors/suggestions.ts` provides:

- `suggestTableName(input, existingTables)` — fuzzy-matches typos
- `suggestColumnName(input, existingColumns)` — fuzzy-matches columns
- `suggestToolName(input)` — suggests similar tool names
- Pattern-based refinement: `TABLE_NOT_FOUND`, `COLUMN_NOT_FOUND`, `VIEW_NOT_FOUND`, `FILE_NOT_FOUND`, `MALFORMED_JSON`, `TRANSACTION_CONFLICT`, `DUPLICATE_MIGRATION`, `DUPLICATE_VERSION`, `ALREADY_ROLLED_BACK`, `DIMENSION_MISMATCH`, `VECTOR_NOT_FOUND`, `DATATYPE_MISMATCH`, `EMPTY_STATEMENT`, `MATH_SINGULAR`, `MATH_INVALID_RESULT`

---

## Key Constants & Config

| What                               | Where                                  | Notes                                                                                                         |
| ---------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Server instructions (agent prompt) | `src/constants/server-instructions.ts` | Generated: slim `INSTRUCTIONS` (~680 chars) + `HELP_CONTENT` map. Source: `server-instructions/*.md`          |
| Tool group arrays                  | `src/filtering/tool-constants.ts`      | `TOOL_GROUPS` map, `META_GROUPS` shortcuts                                                                    |
| Tool filter logic                  | `src/filtering/tool-filter.ts`         | `ToolFilter` class                                                                                            |
| JSON-RPC constants                 | `src/codemode/api-constants.ts`        | Error codes, method names for sandbox RPC                                                                     |
| Logger error codes                 | `src/utils/logger/error-codes.ts`      | Module-prefixed codes (`DB_`, `AUTH_`, etc.)                                                                  |
| Version SSoT                       | `src/version.ts`                       | Reads from `package.json` at runtime. Both adapters `import { VERSION }` — **never hardcode version strings** |

---

## Architecture Patterns (Quick Reference)

| Pattern                 | Description                                                                                                                                                                                                                                                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Structured Errors**   | Every tool returns `{success: false, error, code, category, suggestion, recoverable}` — never raw exceptions. Uses `formatHandlerError()`.                                                                                                                                                                                                              |
| **Adapter Pattern**     | `DatabaseAdapter` (abstract) → `SqliteAdapter` (WASM) / `NativeSqliteAdapter` (Native). Both share tool handler files from `sqlite/tools/`.                                                                                                                                                                                                             |
| **Schema Cache**        | `SchemaManager` caches table/column metadata with configurable TTL. Auto-invalidates on DDL ops.                                                                                                                                                                                                                                                        |
| **Connection Pooling**  | Stateful PRAGMAs or ATTACH DATABASE must use `executeQuery` (writer connection) instead of `executeReadQuery` (reader connections) to be visible across operations in WAL mode.                                                                                                                                                                         |
| **Code Mode Bridge**    | `sqlite.*` API in worker thread communicates via MessagePort RPC to main thread tool handlers. All 9 groups exposed (`core`, `json`, `text`, `stats`, `vector`, `geo`, `admin`, `introspection`, `migration`).                                                                                                                                          |
| **Tool Filtering**      | `ToolFilter` parses `--tool-filter` string → whitelist/blacklist of tool names. `codemode` auto-injected unless excluded. Help resources filtered to match enabled groups.                                                                                                                                                                              |
| **Output Schemas**      | All Zod output schemas live in `schemas/` with named exports — **never inline** in handler files. Handlers import from `../../schemas/core.js` (or group-specific file). All schemas extend `ErrorFieldsMixin.shape`. Domain-specific fields are optional so error responses pass validation. Enforced by `tests/adapters/tool-output-schemas.test.ts`. |
| **Schema Prefix Fallback** | `parseTableReference()` must be used to extract the schema before executing `PRAGMA table_info` when handling `isColError` for `WITHOUT ROWID` tables, because `PRAGMA table_info("schema.table")` is a syntax error. For composite primary keys, `__mcp_rowid__` is returned as a `json_array` of the primary key columns. |
| **Input Coercion**      | All numeric params use `z.preprocess(coerceNumber, ...)` so wrong-type strings fall to defaults. All boolean params use `z.preprocess(coerceBoolean, ...)` to handle HTTP string conversion. Required enums use `z.string()` + handler validation. Optional enums use `coerceEnumValues()` factory. Array params coerce non-arrays to empty arrays for SDK `.partial()` compatibility.                                                              |
| **Readonly Guard**      | Code mode `isWriteTool()` uses fail-closed logic (`readOnlyHint === true`) — tools without annotations are blocked in readonly mode.                                                                                                                                                                                                                    |
| **Parameter Aliases**   | Core tools support backward-compatible aliases (`tableName`→`table`, `sql`→`query`, `name`→`indexName`) via `resolveAliases()` in handlers. Canonical names take precedence.                                                                                                                                                                            |
| **Barrel Re-exports**   | Every directory has `index.ts` barrel. Import from `./module/index.js` (with `.js` extension for ESM).                                                                                                                                                                                                                                                  |
| **Module Logger**       | `createModuleLogger("moduleName")` → structured logs with `[module]` prefix.                                                                                                                                                                                                                                                                            |
| **Help Resources**      | Pull-based `sqlite://help` + `sqlite://help/{group}` replace the old push-based `--instruction-level` flag. Per-group `.md` sources in `server-instructions/`.                                                                                                                                                                                          |
| **DNS Rebinding Guard** | `localhostHostValidation()` middleware from MCP SDK on HTTP transport.                                                                                                                                                                                                                                                                                  |
| **Dotted Identifiers**   | Tables and columns containing literal dots (e.g., `"dot.test"`, `"my.col"`) are safely quoted with `quoteSingleIdentifier()` after validation to prevent dot-splitting into spurious schema prefixes (`virtual/extensions.ts` also uses `resolveTargetTableName()` to resolve schema prefixes against `PRAGMA database_list` and reject empty quoted identifiers; `resolveConvenienceTableTarget()` qualifies attached-database tables with their schema and OCC versioning tools verify trigger `tbl_name` ownership per schema and restore triggers if `DROP COLUMN _version` fails). Where conditions accept `field` as an alias for `column` and map `=`/`!=` with `null` to `IS`/`IS NOT`. |

---

## Import Path Conventions

- All imports use **`.js` extension** (ESM requirement): `import { x } from "./foo/index.js"`
- After splitting `foo.ts` → `foo/` directory: update imports from `./foo.js` → `./foo/index.js`
- Error classes can be imported from either:
  - `../../utils/errors/index.js` (direct)
  - `../../types/index.js` (re-exported subset: `DbMcpError`, `ValidationError`, `ConnectionError`, `QueryError`, `AuthenticationError`, `AuthorizationError`)

---

## Test Infrastructure

| File / Directory                             | Purpose                                                                                                                                                    |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test-server/README.md`                      | Agent testing orchestration doc                                                                                                                            |
| `test-server/test-database.sql`              | Seed DDL+DML (10 tables, ~400 rows)                                                                                                                        |
| `test-server/scripts/reset-database.mjs`     | Reset script — drops + re-seeds `test.db`                                                                                                                  |
| `test-server/tool-reference.md`              | Tool inventory (174N/148W group+audit; 178N/152W MCP total) with [Tool Count Taxonomy](test-server/tool-reference.md#tool-count-taxonomy) and descriptions |
| `test-server/test-preflight.md`              | Pre-test verification checklist                                                                                                                            |
| `test-server/test-tool-groups/`              | 20 self-contained test prompts — sub-group granularity (e.g., core-data, core-schema). Direct calls only.                                                  |
| `test-server/test-codemode/`                 | 12 self-contained test prompts — 10 tool groups + sandbox + wasm-degradation meta-tests. Code Mode execution only.                                         |
| `test-server/test-advanced/`                 | 10 self-contained advanced stress test prompts — one per tool group.                                                                                       |
| `test-server/test-resources.md`              | MCP resource verification prompts                                                                                                                          |
| `test-server/test-prompts.md`                | MCP prompt verification prompts                                                                                                                            |
| `test-server/test-agent-experience.md`       | 20 open-ended scenarios — validates help resource sufficiency                                                                                              |
| `test-server/test-help-resources.mjs`        | Integration test — slim instructions + help resource filtering                                                                                             |
| `test-server/test-tool-annotations.mjs`      | Integration test — openWorldHint annotation verification                                                                                                   |
| `tests/adapters/tool-annotations.test.ts`    | Vitest invariant — every tool has `annotations` with explicit `readOnlyHint`, per-group checks, title validation                                           |
| `tests/adapters/tool-output-schemas.test.ts` | Vitest invariant — every tool has `outputSchema`, error response acceptance, centralized schema wiring, no orphans                                         |
| `tests/`                                     | Vitest unit tests (per-module)                                                                                                                             |
| `tests/e2e/`                                 | Playwright E2E tests (~50 spec files, ~300+ tests) — HTTP/SSE transport parity                                                                             |
| `benchmarks/`                                | Vitest bench performance benchmarks                                                                                                                        |

### E2E Spec Files (`tests/e2e/`)

| Spec File                                      | Coverage                                                                                                                                                   |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `zod-sweep.spec.ts`                            | Zod validation sweep — every WASM tool called with `{}`                                                                                                    |
| `zod-sweep-native.spec.ts`                     | Zod validation sweep — 20 native-only tools (FTS5, window, transactions, SpatiaLite)                                                                       |
| `errors.spec.ts`                               | Basic error path tests                                                                                                                                     |
| `errors-extended.spec.ts`                      | Per-group domain error paths                                                                                                                               |
| `errors-native.spec.ts`                        | Native-only error paths (20 tests)                                                                                                                         |
| `codemode.spec.ts`                             | Sandbox lifecycle, security, readonly, workflows, window function smoke tests, API discoverability                                                         |
| `codemode-groups.spec.ts`                      | All 9 groups via `sqlite.*` API                                                                                                                            |
| `codemode-introspection.spec.ts`               | Introspection code-mode-only params (~16 tests)                                                                                                            |
| `numeric-coercion.spec.ts`                     | String-typed numeric param coercion                                                                                                                        |
| `numeric-coercion-native.spec.ts`              | Native-only numeric coercion (8 tests)                                                                                                                     |
| `boundary.spec.ts`                             | Empty tables, NULLs, idempotency, edge cases, vector empty table edges                                                                                     |
| `help-resources.spec.ts`                       | Root + 8 group help resources listed, readable, non-empty                                                                                                  |
| `aliases.spec.ts`                              | Backward-compatible parameter aliases (14 tests)                                                                                                           |
| `resources.spec.ts`                            | MCP resource verification (schema, tables, indexes, health, meta, insights, help)                                                                          |
| `prompts.spec.ts`                              | MCP prompt verification (argsSchema, required args, content assertions)                                                                                    |
| `transactions-nested.spec.ts`                  | Nested savepoint data correctness (~4 tests)                                                                                                               |
| `integration-workflows.spec.ts`                | Cross-group pipelines (~8 tests)                                                                                                                           |
| `payloads-*.spec.ts`                           | Per-group payload correctness (core, json, text, fts, stats, vector, geo, admin, introspection, migration, spatialite, transactions, window, virtual, csv) |
| `auth.spec.ts`, `oauth-discovery.spec.ts`      | OAuth 2.1 and RFC 9728 metadata                                                                                                                            |
| `health.spec.ts`                               | Health endpoint verification                                                                                                                               |
| `security.spec.ts`                             | Security header assertions, HSTS                                                                                                                           |
| `sessions.spec.ts`, `session-advanced.spec.ts` | Session management (cross-protocol, sequential isolation, post-DELETE)                                                                                     |
| `streaming.spec.ts`, `streamable-http.spec.ts` | Raw SSE streaming verification                                                                                                                             |
| `rate-limiting.spec.ts`                        | 429 burst, Retry-After header, health exemption                                                                                                            |
| `protocols.spec.ts`                            | Transport protocol tests                                                                                                                                   |
| `stateless.spec.ts`                            | Stateless mode tests                                                                                                                                       |
| `tools.spec.ts`                                | Core tool listing and invocation                                                                                                                           |
| `native.spec.ts`, `wasm.spec.ts`               | Backend-specific tests                                                                                                                                     |
\n- \src/adapters/sqlite/tools/json-operations/query.ts\: Fixed hardcoded 'group_val' logic bug in groupArray/groupObject validation.
- `src/adapters/sqlite/schemas/core.ts` & `datetime.ts`: Enforced strict non-empty table/column validation on date math and OCC tools; hardened datetime literal defense.
- `src/adapters/sqlite/schemas/introspection/dependencies.ts` & `tools.ts`: Added `includeEstimatedRows` support to `sqlite_cascade_simulator` with conditional row count fetching; hardened positional args for `schemaSnapshot` and `cascadeSimulator`.
- `src/adapters/sqlite/schemas/schema/triggers.ts` & `triggers.ts`: Added `updateColumns` and `when` alias support to `CreateTriggerSchema` and handler, trigger existence check for `sqlite_create_trigger` with `ifNotExists: true`, and `trigger` alias in `DropTriggerSchema` and `sqlite_drop_trigger`.
- `src/adapters/sqlite/tools/introspection/analysis/risks.ts`: Hardened `sqlite_migration_risks` regexes to detect `ALTER TABLE ... DROP` without `COLUMN` keyword, `ALTER/MODIFY/CHANGE` without `COLUMN` keyword, `PRAGMA writable_schema` parenthesized/schema-qualified syntax, and `DELETE FROM sqlite_master/sqlite_schema` direct schema modifications.
- `src/adapters/sqlite/tools/introspection/diagnostics/indexes.ts`: Hardened `sqlite_index_audit` to support unquoted table names containing dots (e.g. `dot.test`) by checking main schema fallback before treating prefix as attached database.
- `src/adapters/sqlite/tools/schema/tables.ts`, `tables-drop.ts`, `schema-manager.ts`, & `sqlite-adapter/schema.ts`: Hardened `sqlite_describe_table`, `sqlite_drop_table`, and `sqlite_create_table` to support unquoted table names containing literal dots (e.g. `dot.test`) by checking main schema fallback before treating prefix as attached database.
- `src/adapters/sqlite/tools/stats/top-n.ts` & `src/adapters/sqlite/tools/stats/advanced.ts`: Hardened `sqlite_stats_top_n`, `sqlite_stats_distinct`, and `sqlite_stats_frequency` to support table and column names containing literal dots (e.g. `dot.test`, `my.col`) using `validateTableExists` and `quoteSingleIdentifier`.
- `src/adapters/sqlite/tools/vector/storage.ts`: Hardened vector `store` and `batchStore` to reject metadata keys matching core reserved column names (`id`, `vector`, `dimensions`) with `INVALID_METADATA` regardless of custom `idColumn` or `vectorColumn` parameter naming, and fail early before transaction start in `batchStore`.
- `src/adapters/sqlite/tools/admin/integrity.ts` & `optimize.ts`: Hardened `sqlite_integrity_check` and `sqlite_optimize` to support unquoted dotted table names (`dot.test`) via main schema fallback, added `table`/`tableName` cross-aliases and Code Mode positional parameter mappings, enforced identifier null-byte validation in `integrityCheck`, and validated target table existence in `optimize` when both `reindex` and `analyze` are false.
- `src/adapters/sqlite/tools/admin/pragma.ts`, `helpers.ts`, `schemas/admin/pragma.ts`, & `codemode.ts`: Enforced 32-bit signed integer upper bound (`2147483647`) on `sqlite_pragma_optimize` mask to prevent silent `sqlite3Atoi()` overflow to `0`; validated writable PRAGMA values in `sqlite_pragma_settings` to prevent silent SQLite coercion to `0` or silent no-ops; added `newValue` alias, sensitive PRAGMA (`key`, `cipher_key`, `hexkey`, `rekey`) redaction on read, and `value: []` for empty-result PRAGMAs; hardened Code Mode readonly guard for `pragmaSettings`.
- `src/adapters/sqlite/tools/admin/pragma.ts`, `src/adapters/sqlite/tools/virtual/analysis.ts`, `schemas/admin/pragma.ts`, `schemas/virtual.ts`, & `codemode/api.ts`: Enforced `quoteSingleIdentifier` null-byte/control-character validation in `sqlite_pragma_table_info` and `sqlite_dbstat`; added `tableName` alias and optional `schema` parameter to both tools; resolved `sqlite_dbstat` table/index names case-insensitively (`COLLATE NOCASE`) across `main`, `temp`, and attached schemas, routed `sqlite_temp_master`/`sqlite_temp_schema` to `dbstat('temp')` with `sqlite_schema`, guarded `vtCheck` against nonexistent schemas so `TABLE_NOT_FOUND` reports the target table rather than `sqlite_master`, added `limit <= 10000` bound, and added boolean/number positional disambiguation for `sqlite.admin.dbstat`.
- `src/adapters/sqlite/tools/virtual/helpers.ts`, `vtable/info.ts`, `vtable/drop.ts`, `vtable/list.ts`, `schemas/virtual.ts`, & `codemode/api-constants.ts`: Added shared `lookupVirtualTable` and `extractVirtualTableModule` helpers so `sqlite_virtual_table_info` and `sqlite_drop_virtual_table` resolve unquoted dotted table names (`dot.test`, `temp_dot.vt`) across `temp`/`main`/attached schemas, normalize uppercase schema prefixes (`MAIN.test_articles_fts` -> `main.test_articles_fts`), accurately parse module names when identifiers contain `$` or Unicode characters, and accept `table` aliases and explicit `schema` parameters.
- `src/adapters/sqlite/tools/virtual/vtable/csv.ts`, `vtable/analyze-csv.ts`, `schemas/virtual.ts`, & `codemode/api.ts`: Hardened `sqlite_create_csv_table` and `sqlite_analyze_csv_schema` to support `table`/`filepath`/`path` aliases and explicit `schema` parameter, resolve unquoted dotted table names (`dot.csv`, `.leading_dot`) against `PRAGMA database_list` while rejecting empty identifiers (`""`, `main.`), verify CSV parseability on creation with automatic virtual table rollback on `CSV_PARSE_FAILED`, fix numeric type inference for `Infinity`/hex strings/whitespace-padded integers, route `file:` URIs to `SECURITY_ERROR`, and disambiguate Code Mode positional parameters by type.
- `src/adapters/sqlite/tools/admin/pragma.ts`, `schemas/admin/backup.ts`, `utils/errors/suggestions.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_attach_database` and `sqlite_detach_database` to pre-validate file existence (`FILE_NOT_FOUND` instead of silently creating 0-byte files on disk), reject non-database extensions (`.sql`, `.csv`, `.tsv` -> `INVALID_DATABASE_FILE`) and directories (`IS_DIRECTORY`), trim whitespace-padded aliases, support `filePath`/`path` (`file_path`) and `schema`/`database`/`name` parameter aliases, add `sqlite.admin.attach`/`sqlite.admin.detach` method aliases and reversed `(alias, filepath)` positional disambiguation, extract the database alias into `details.resourceName` on `DATABASE_NOT_FOUND`, and map `"database <alias> is locked"` and `"cannot ATTACH/DETACH database within transaction"` to `DB_LOCKED` and `TRANSACTION_CONFLICT`.
- `src/adapters/sqlite/tools/admin/backup/create.ts`, `dump.ts`, `restore-helpers.ts`, `schemas/admin/ops.ts`, `schemas/admin/backup.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_vacuum_into` and `sqlite_dump` to support `targetPath`/`filePath`/`filepath`/`path` and `database`/`alias` parameter aliases, map `vacuumInto` positional arguments (`["outputPath", "schema"]`) with `(schema, outputPath)` disambiguation, reject mismatched file extensions (`INVALID_DATABASE_FILE` / `INVALID_DUMP_FILE`), clean up partial output files on failure, populate `details.resourceName` on `DATABASE_NOT_FOUND`, select unshadowed rowid aliases (`rowid`/`_rowid_`/`oid`) with `OFFSET` fallback during dump pagination, and preserve valid SQL syntax when DDL statements end with `--` line comments.
- `src/adapters/sqlite/tools/admin/reindex.ts`, `wal.ts`, `schemas/admin/ops.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_reindex` and `sqlite_wal` to resolve unquoted dotted (`dot.table`, `temp_dot.idx`) and leading-dot (`.leading_dot`) table/index names across `temp`/`main`/attached schemas, reject empty quoted (`""`) and trailing-dot (`main.`) identifiers with `VALIDATION_ERROR`/`INVALID_IDENTIFIER`, unquote and trim `wal` schema names and enum strings (`action`, `checkpointMode`), support `table`/`tableName`/`index`/`indexName`/`name`/`database`/`alias`/`mode` parameter aliases and disambiguated Code Mode positional arguments, include actionable `suggestion` on non-WAL checkpoint errors, and preserve the missing database name in `details.resourceName` on `DATABASE_NOT_FOUND`.
- `src/adapters/query-validation.ts`, `src/adapters/sqlite/tools/core/read-query.ts`, `write-query.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Added shared `extractMainStatementAfterWith()` CTE parser supporting `[NOT] MATERIALIZED` and quoted/bracketed CTE names, preserved whitespace when stripping comments to prevent token fusion, added `VALUES` to stacked-statement detection, allowed `PRAGMA foreign_key_check` and quoted/bracketed schema PRAGMAs while blocking mutating function-call PRAGMAs (`PRAGMA user_version(999)`), enforced case-insensitive OCC table detection and top-level `WHERE` `_version` validation in `sqlite_write_query`, and supported positional `limit`/`expectedVersion` and trailing options objects in `sqlite.core.readQuery` and `sqlite.core.writeQuery`.
- `src/adapters/sqlite/tools/core/convenience.ts`, `convenience-schemas.ts`, `schemas/core.ts`, `schemas/where.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_count`, `sqlite_exists`, and `sqlite_truncate` to resolve unquoted dotted (`dot.test`) and leading-dot (`.lead_exists`) table and column names (`"my.col"`) via `quoteConvenienceTable` and `quoteConditionColumn` across `temp`/`main`/attached schemas, reject empty quoted (`""`) and trailing-dot (`main.`) identifiers and `distinct: true` with `column: "1"`, map `{ col: null }` condition objects to `IS NULL` instead of `= NULL`, and support `name`/`condition`/`filter`/`where` parameter aliases and disambiguated positional arguments in Code Mode (`sqlite.core.count` and `sqlite.core.exists`).
- `src/adapters/sqlite/tools/core/convenience.ts`, `convenience-schemas.ts`, `datetime.ts`, `column-validation.ts`, `schemas/core.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Added `resolveConvenienceTableTarget` so `sqlite_truncate` with `restartIdentity: true` (`resetIdentity` alias) always qualifies `sqlite_sequence` with the target table's resolved schema (`temp`, `main`, or attached alias) to prevent `temp.sqlite_sequence` from shadowing `main.sqlite_sequence`; hardened `sqlite_date_add` and `sqlite_date_diff` to resolve dotted and leading-dot table/column names (`dot.date_tbl`, `.lead_date`, `"my.date"`) across `column`, `selectColumns`, and `conditions`, normalize singular/case-insensitive time units (`day` -> `days`, `DAYS` -> `days`), reject malformed literals (`"'"`, `"Infinity"`, `"0x10"`) and invalid/whitespace identifiers, and disambiguate Code Mode positional `conditions`, `limit`, and `selectColumns` arguments.
- `src/adapters/sqlite/tools/core/datetime.ts`, `versioning.ts`, `write-query.ts`, `schema-manager.ts`, `schemas/core.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Added `'auto'` modifier to `julianday(..., 'auto')` and `datetime(..., 'auto', ...)` in `sqlite_date_diff` and `sqlite_date_add` so Unix epoch integer timestamps work alongside ISO-8601 strings and Julian day numbers, validated `conditions` column existence in `datetime.ts`, and supported `col1`/`col2`/`columnName1`/`columnName2`/`startColumn`/`endColumn`/`columns` and single-string `selectColumns` aliases; hardened `sqlite_enable_versioning`, `sqlite_disable_versioning`, `sqlite_check_version`, and `sqlite_conditional_update` to resolve unquoted dotted (`dot.ver_tbl`), leading-dot (`.lead_ver`), and `temp`/attached tables via `resolveConvenienceTableTarget`, quote primary key columns in triggers with `quoteSingleIdentifier` so dotted primary keys (`"pk.id"`) do not fail on `UPDATE`, backfill `NULL` `_version` values to `1`, enforce `expectedVersion` on versioned `temp`/attached tables in `sqlite_write_query`, and preserve leading-dot table names in `SchemaManager.describeTable`.
- `src/adapters/sqlite/tools/core/versioning.ts`, `bind-values.ts`, `schemas/core.ts`, `utils/where-clause.ts`, `utils/errors/suggestions.ts`, & `codemode/api.ts`: Hardened `sqlite_conditional_update` to prevent partial multi-row updates when any matched row has `NULL` or non-integer `_version` (`typeof(_version) != 'integer'`), return `ConfigurationError` (`CONFIG_ERROR`) on corrupted float/string `_version` values, block manual `_version` updates via quoted (`'"_version"'`), bracketed (`"[_version]"`), or table-qualified (`"table._version"`) `data` keys, enforce `expectedVersion < Number.MAX_SAFE_INTEGER`, support `whereClause`/`where`/string `conditions` and `rowId`/`id`/`idColumn` (plus `values`/`set`/`updates`/`version` aliases) consistent with `sqlite_check_version`, serialize `DataView`/typed arrays and cross-realm `ArrayBuffer`/`Date` in `buildWhereClause`, map generated column modification errors to `GENERATED_COLUMN_MODIFICATION` (`ErrorCategory.VALIDATION`), and disambiguate Code Mode positional arguments for `sqlite.core.conditionalUpdate`.
- `src/adapters/sqlite/tools/geo.ts`, `geo-helpers.ts`, `schemas/geo.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Extracted `geo-helpers.ts` and hardened `sqlite_geo_nearby` and `sqlite_geo_distance` (plus `bounding_box` and `cluster`) to reject empty-string/whitespace/non-numeric/out-of-range row coordinates instead of coercing them to `(0, 0)`, resolve unquoted/quoted dotted (`dot.geo`, `"my.lat"`) and leading-dot (`.lead_geo`) table and column names, reject empty/trailing-dot/null-byte identifiers with `INVALID_IDENTIFIER`, reject hex string literals (`"0x10"`) in numeric input coercion, normalize unit aliases (`m`, `meter`, `mi`, `mile`, `kilometers`) and parameter aliases (`tableName`, `selectColumns`, `latCol`, `lonCol`, `lat`, `lon`, `latitude1`/`longitude1`, `conditions`/`whereClause`), and disambiguate Code Mode positional `unit`, `limit`, and `returnColumns` arguments.
- `src/adapters/sqlite/tools/geo.ts`, `geo-helpers.ts`, `utils/where-clause.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `numericCoordSqlFilter()` to reject malformed numeric text strings (`"40-74"`, `"2026-10-14"`, `"40.75.1"`, `"--40.75"`, `"40.75e"`, `"1e2.3"`, `"1e2e3"`) so SQLite `CAST(col AS REAL)` does not silently coerce prefixes or `0.0`; replaced `lon_360` shifting in `sqlite_geo_cluster` with 0-centered gridding, antimeridian (`±180°`) and pole-band folding, and CTE column isolation (no `SELECT *` shadowing of `grid_lat`/`grid_lon`/`_geo_lat`/`_geo_lon`); restricted synthetic `"distance"` column handling in `returnColumns` to `sqlite_geo_nearby` and validated non-`*` columns alongside `"*"`; qualified `main.table` in `resolveGeoTableAndColumns` to prevent `temp.table` shadowing; ignored whitespace-only `whereClause` strings in `buildWhereClause()`; and added `minLatitude`/`maxLatitude`/`minLongitude`/`maxLongitude`, `cellSize`/`grid`/`resolution`, and Code Mode positional `conditions` disambiguation for `boundingBox` and `cluster`.
- `src/adapters/sqlite-native/tools/spatialite/table.ts`, `tools.ts`, `loader.ts`, `schemas.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_spatialite_load` and `sqlite_spatialite_create_table` to pass `0` to `InitSpatialMetaData` inside active transactions and use a `SAVEPOINT spatialite_create_table` fallback when creating spatial tables inside active transactions; reserved SQLite rowid aliases (`rowid`, `_rowid_`, `oid`) alongside `id` so user/geometry columns cannot shadow `ROWID` and corrupt SpatiaLite R-Tree triggers or spatial analysis queries; detected existing views (`VIEW_ALREADY_EXISTS`) and `GEOMETRY` (`geometry_type = 0`) type/dimension conflicts on existing spatial tables; validated `additionalColumns` before `alreadyExists` early returns and expanded supported column types (`INT`, `BIGINT`, `FLOAT`, `DOUBLE`, `DECIMAL`, `JSON`, etc.); hardened `coerceNumber`/`coerceBoolean` against hex/Infinity strings and uppercase/whitespace booleans; omitted `version: null` from `spatialiteLoad` output; and added parameter aliases (`force`/`reload`, `table`/`name`, `geomColumn`/`column`, `type`/`geomType`, `dims`/`dimensions`, `columns`) plus Code Mode positional disambiguation (`createTable` / `spatialiteCreateTable` and `load` / `spatialiteLoad`).
- `src/adapters/sqlite-native/tools/spatialite/query.ts`, `analysis.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_spatialite_query` with pre-wrapping `validateQuery(finalQuery, true)` and `hasBalancedParentheses()` so CTE writes (`WITH ... DELETE/INSERT/UPDATE`), stacked statements, mutating PRAGMAs, empty/comment-only queries, and unbalanced-parentheses subquery breakout attacks are caught before `SELECT * FROM (...) LIMIT n` wrapping; hardened `sqlite_spatialite_analyze` to count `COUNT(MbrMinX(geom))` instead of `COUNT(*)` in `spatial_extent` so `NULL`/empty/non-geometry rows are not counted as features, support dotted/schema-qualified/quoted table and column identifiers (`"places"`, `main.places`, `"dot.table"`, `.lead_table`, `"my.geom"`) with canonical same-table detection for `excludeSelf`, fall back via `pragma_table_info` for `WITHOUT ROWID` tables and views while validating geometry column existence first, strip internal table alias prefixes (`s.`, `t.`, `a.`, `b.`) from `COLUMN_NOT_FOUND` errors, and support parameter aliases (`sql`/`parameters`/`maxRows`, `type`/`table`/`target`/`geomColumn`/`targetGeomColumn`) plus Code Mode `sqlite.geo.analyze` alias and positional argument disambiguation.
- `src/adapters/sqlite-native/tools/spatialite/index-tool.ts`, `transform.ts`, `schemas.ts`, `codemode/api-constants.ts`, `codemode/api.ts`, & `src/adapters/sqlite/tools/codemode.ts`: Hardened `sqlite_spatialite_index` to detect and recover from orphaned `geometry_columns.spatial_index_enabled = 1` metadata when the underlying `idx_<table>_<column>` R-Tree virtual table is missing (`check` returns `valid: false` instead of `null`; `create` resets via `DisableSpatialIndex` + `CreateSpatialIndex` to rebuild the index), normalize quoted and `main.`/table-qualified identifiers, populate `details.resourceType`/`resourceName` on `TABLE_NOT_FOUND` and `COLUMN_NOT_FOUND`, and support `table`/`name`/`geomColumn`/`column`/`operation`/`mode`/`type` aliases plus Code Mode readonly `check` support; hardened `sqlite_spatialite_transform` to validate input geometry topology via `ST_IsValid` / `ST_IsValidReason` when SpatiaLite/GEOS returns `NULL` on self-intersecting polygons instead of silently returning an empty result, fall back to `SimplifyPreserveTopology` when `Simplify` collapses valid polygons on large tolerances, enforce `<= 1e6` distance/tolerance bounds, normalize case-insensitive/`ST_`-prefixed operations, accept EWKT (`SRID=...;`) and GeoJSON strings/objects, and support `op`/`type`/`action`/`geometry`/`geom`/`wkt`/`geom2`/`wkt2`/`tolerance`/`radius`/`simplify` aliases and Code Mode positional disambiguation.
- `src/adapters/sqlite/tools/introspection/graph/helpers.ts`, `graph/tools.ts`, `analysis/snapshot.ts`, `schemas/introspection/dependencies.ts`, `schemas/introspection/schema.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Extracted `resolveGraphTargetTable` and `mapStrictAliases` in `graph/helpers.ts` so `sqlite_cascade_simulator` and `sqlite_dependency_graph` reject empty/whitespace/quoted-empty/trailing-dot/null-byte table identifiers with `VALIDATION_ERROR`, validate excluded system/shadow tables in `sqlite_cascade_simulator`, and use `extractVirtualTableModule` to accurately filter FTS/R-Tree shadow tables even when virtual table names contain `$` or quotes; anchored `/^\s*CREATE\s+UNIQUE\s+INDEX\b/i` in `captureSchemaSnapshot` so partial indexes containing `'CREATE UNIQUE INDEX'` in their `WHERE` clause are not misclassified as `unique: true`, guarded `LEFT JOIN pragma_table_info` against null column rows, filtered internal `_mcp_%`/`sqlite_%` views/indexes/triggers, normalized case-insensitive/comma-separated `sections` strings, and added multi-argument and boolean positional disambiguation for `cascadeSimulator`/`cascade` and `schemaSnapshot`/`snapshot` in Code Mode.
- `src/adapters/sqlite/tools/introspection/analysis/risks.ts`, `diagnostics/storage.ts`, `schemas/introspection/performance.ts`, & `codemode/api.ts`: Hardened `sqlite_migration_risks` (`stripCommentsAndLiterals` & `splitSqlStatements`) to preserve whitespace when closing block comments (`/*...*/`), emit neutral identifier placeholders inside quoted/bracketed identifiers so quoted `ALTER`/`DROP` patterns match without exposing SQL keywords inside quotes, detect `CREATE TRIGGER ... BEGIN ... END;` boundaries without premature splitting on `end` column identifiers, use quote-safe `stripSqlComments()` so `--`/`/*` inside quoted table names are preserved, extract CTE main statements via `extractMainStatementAfterWith()` and check top-level `WHERE` outside subqueries (`hasTopLevelWhere()`), fall back to per-table `PRAGMA foreign_key_list` when table-valued pragma join fails, and support `query`/`queries`/`ddl` aliases and multi-string Code Mode positional arguments; hardened `sqlite_storage_analysis` to quote table names with `quoteSingleIdentifier()` so dotted table names (`"dot.storage"`) report accurate row counts, exclude internal `_mcp_%` and non-table/index `dbstat` entries by default, omit `tables` when `includeTableDetails: false`, enforce strict decimal integer `limit` coercion, and support `includeDetails`/`excludeSystem`/`maxTables` aliases and Code Mode boolean/number positional disambiguation.
- `src/adapters/sqlite/tools/json-helpers/write.ts`, `helpers.ts`, `schemas/json/core.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_json_insert` and `sqlite_json_update` to resolve unquoted/quoted dotted (`dot.json_tbl`, `"my.doc"`), leading-dot (`.lead_json`), and table-qualified (`tbl.doc`) identifiers via `resolveConvenienceTableTarget` and `quoteTableColumn`, automatically fall back from `jsonb(?)` to `json(?)` on `STRICT` tables with `TEXT` columns or `CHECK(json_valid(col))` constraints, normalize `otherColumns` values with `normalizeBindValue`, reject duplicate/quoted-duplicate `otherColumns` keys and manual `_version` overrides, guard `json_type` in `sqlite_json_update` with `json_valid` so malformed JSON in non-matching rows never aborts updates, reject empty `conditions`/`whereClause` and non-integer/hex `expectedVersion`, and support parameter aliases and 4/5/6-argument Code Mode positional mapping (`otherColumns`, object `value`, `conditions`, `expectedVersion`).
- `src/adapters/sqlite/tools/json-operations/crud.ts`, `schemas/json/functions.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_json_valid` and `sqlite_json_extract` to use `json_valid(..., 9)` (strict RFC-8259 JSON text or strict JSONB validation) instead of `json_valid(..., 5)` so corrupt JSONB blobs (`X'CC04FFFFFFFF'`) are rejected in `sqlite_json_valid` and safely return `null` instead of crashing with `MALFORMED_JSON` in `sqlite_json_extract`; added fallback V8 `JSON.parse` error position calculation for JSON5 inputs (`'{"a": 1,}'`, `'{"a": +1}'`), rejected `NaN`/`±Infinity`/Invalid `Date` JS inputs in `sqlite_json_valid`, and supported cross-realm `Uint8Array`/`ArrayBuffer`/`DataView` and Code Mode positional `null`/binary/object arguments; hardened `sqlite_json_extract` to resolve dotted/leading-dot/table-qualified table, column, and condition identifiers via `resolveConvenienceTableTarget` and `quoteTableColumn`, reject unquoted `[*]` wildcards, negative array indices (`$[-1]`), hex `limit`/`offset`, empty `conditions`, and whitespace `whereClause`, and disambiguate Code Mode positional `conditions`, `limit`, and `offset` arguments.
- `src/adapters/sqlite/tools/json-operations/crud.ts`, `schemas/json/functions.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_json_set` and `sqlite_json_remove` to use `COALESCE(json_valid(..., 9), 0) = 0` so empty strings (`''`), empty blobs (`X''`), `NULL`, and corrupt JSONB blobs (`X'CC04FFFFFFFF'`) do not fall through SQL three-valued logic (`NULL = 0`) and crash `NOT NULL` columns or abort `UPDATE` with `MALFORMED_JSON`, and ensured empty `X''` blobs in `sqlite_json_set` are initialized as JSON text rather than JSONB blobs (`length(col) > 0`); resolved unquoted/quoted dotted (`dot.json_p6`, `"my.doc"`), leading-dot (`.lead_rem`), and table-qualified identifiers via `resolveConvenienceTableTarget` and `quoteTableColumn`; blocked direct modification of the OCC `_version` column and validated `expectedVersion` as a positive safe integer; rejected unquoted `[*]` wildcards, negative array indices (`$[-1]`), empty `conditions`, and whitespace `whereClause`; added parameter aliases (`tableName`, `col`, `jsonPath`, `newValue`, `updates`/`entries`, `jsonPaths`/`keys`, `where`, `version`) and `sets`/`paths` coercion; and fixed Code Mode positional argument mapping (`conditions` instead of `whereClause`, plus `sets`/`paths` arrays and `expectedVersion` disambiguation) so positional condition objects (`{ id: 1 }`) scope updates instead of being treated as options and mutating all rows.
- `src/adapters/sqlite/tools/json-operations/crud.ts`, `schemas/json/functions.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_json_type` and `sqlite_json_array_length` to use `COALESCE(json_valid(..., 9), 0) = 0` (strict RFC-8259 JSON text or strict JSONB validation) instead of `json_valid(..., 5)` so corrupt JSONB blobs (`X'CC04FFFFFFFF'`) return `'invalid'` / `null` instead of crashing with `MALFORMED_JSON`; resolved unquoted/quoted dotted (`dot.type_tbl`, `"my.doc"`), leading-dot (`.lead_type`), and table-qualified table, column, and condition identifiers via `resolveConvenienceTableTarget` and `quoteTableColumn`; rejected unquoted `[*]` wildcards, negative array indices (`$[-1]`), hex `limit`/`offset`, empty `table`/`column`, empty `conditions`, and whitespace `whereClause`; added parameter aliases (`tableName`, `columnName`, `col`, `jsonPath`, `arrayPath`, `selectPath`, `paths`, `expr`, `condition`, `filter`, `where`) and single-element `path` array unwrapping; and fixed Code Mode positional argument mapping (`conditions`, `limit`, `offset`) with optional-`path` disambiguation so positional condition objects (`{ id: 1 }`) filter rows instead of being ignored.
- `src/adapters/sqlite/tools/json-operations/crud.ts`, `query.ts`, `schemas/json/functions.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_json_array_append` and `sqlite_json_keys` to use `COALESCE(json_valid(..., 9), 0)` instead of `json_valid(..., 5)` so corrupt JSONB blobs (`X'CC04FFFFFFFF'`) do not crash `json_type`/`json_insert`/`json_each` with `MALFORMED_JSON`, and ensured empty `X''` blobs in `sqlite_json_array_append` are initialized as JSON text rather than JSONB blobs (`length(col) > 0`); verified in `sqlite_json_array_append` that `json_insert(safeCol, arrayPath, json('null'))` yields an array at `cleanPath` so incompatible parent containers (`$.nested` is a scalar or root is an array/scalar when appending `$.tags`) fail with `VALIDATION_ERROR` instead of silently succeeding as a no-op; supported root `"$"` and trailing `"[#]"` paths without double-appending `[#][#]`; rejected unquoted `[*]`, negative array indices `[-1]`, and invalid `[#]` segments, non-JSON JS values (`NaN`, `±Infinity`, `BigInt`, Invalid `Date`), hex `limit`/`offset`, empty `conditions`, whitespace `whereClause`, and manual `_version` column updates; resolved dotted (`dot.p8`, `"my.doc"`), leading-dot, and table-qualified identifiers via `resolveConvenienceTableTarget` and `quoteTableColumn`; and added `sqlite.json.append` alias plus Code Mode positional `conditions`/`expectedVersion`/`limit`/`offset` disambiguation.
- `src/adapters/sqlite/tools/json-operations/query.ts`, `helpers.ts`, `schemas/json/aggregations.ts`, `utils/validate-json-path.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Extracted `json-operations/helpers.ts` and hardened `sqlite_json_each` and `sqlite_json_group_array` to use `COALESCE(json_valid(..., 9), 0) = 1` so corrupt JSONB blobs (`X'CC04FFFFFFFF'`) are safely skipped instead of crashing `json_each` with `MALFORMED_JSON`; validated `sqlite_json_each` paths against wildcard `[*]`, negative array index `[-1]`, and append `[#]` syntax (`validateJsonEachPath`); omitted non-numeric `row_id` when a `WITHOUT ROWID` table has a user-defined `TEXT` column named `rowid`; fixed `sqlite_json_group_array` subquery alias (`quoteSingleIdentifier(resolvedTarget.table)`) so schema-qualified tables (`"main"."test_events"`) do not cause `AS "main"."test_events"` syntax errors; resolved dotted (`dot.each_tbl`, `"my.doc"`), table-qualified (`test_events.event_type`), and `_rowid_`/`oid` columns in `valueColumn`, `groupByColumn`, and `conditions`; hardened `validateSafeExpression` to reject aggregate functions (`COUNT(*)`), unbalanced parentheses/quotes, and dangerous SQLite functions when `allowExpressions: true`; added `offset` pagination, boolean/decimal-integer coercion, and parameter aliases; and added Code Mode positional argument disambiguation for `sqlite.json.each` and `sqlite.json.groupArray`.
- `src/adapters/sqlite/tools/json-operations/aggregation.ts`, `query.ts`, `transform.ts`, `helpers.ts`, `schemas/json/aggregations.ts`, `schemas/json/utils.ts`, `utils/validate-json-path.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Extracted `json-operations/aggregation.ts` and hardened `sqlite_json_group_object` to resolve schema-qualified and dotted table/column identifiers (`"main"."test_products"`, `"dot.obj"`, `"my.key"`, `test_products.category`, `_rowid_`, `oid`) via `resolveConvenienceTableTarget`, `resolveAndValidateGroupColumn`, and `resolveAndValidateAggregateExpression`; fixed `GROUP BY` expression alias shadowing in `groupArray` and `groupObject` when a table has an actual column named `group_val` (`GROUP BY ${groupByCol}` and `FROM (${subquery}) AS _sub`); expanded `validateAggregateFunction` to support `DISTINCT` (`COUNT(DISTINCT col)` while rejecting `COUNT(DISTINCT *)`), quoted/dotted/table-qualified column identifiers, and validated `json_extract(col, '$.path')` inside aggregates; added `offset` pagination, parameter aliases, and multi-argument Code Mode positional mapping (`valueColumn` vs `aggregateFunction` disambiguation) to `sqlite_json_group_object`; and hardened `sqlite_json_pretty` to support parameter aliases (`data`, `value`, `text`, `str`, `input`, `doc`, `document`), Code Mode `format`/`prettyPrint` aliases, plain JS object/array serialization (rejecting `NaN`/`±Infinity`/Invalid `Date` with `MALFORMED_JSON`), and UTF-8 `Buffer`/`Uint8Array` and binary JSONB blob formatting.
- `src/adapters/sqlite/tools/json-operations/transform.ts`, `schemas/json/utils.ts`, `schemas/json/admin.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_jsonb_convert` and `sqlite_json_storage_info` to use strict `json_valid(..., 9)` (`1 | 8`), `json_valid(..., 1)` for text JSON, and `json_valid(..., 8)` for strict JSONB validation instead of flags `15`/`12`/`3` (which included bit `4` superficial JSONB header check and bit `2` JSON5), so corrupt JSONB blobs (`X'CC04FFFFFFFF'`) are accurately reported as `invalid` in `storageInfo` and counted in `jsonbConvert` skipped malformed rows, and raw SQL `INTEGER`/`REAL` values (including `1e999` Infinity) are not overwritten as binary JSONB blobs (`typeof(col) IN ('text', 'blob')`); resolved dotted (`dot.j11_tbl`, `"my.doc"`), leading-dot, and table-qualified identifiers via `resolveConvenienceTableTarget` and `quoteTableColumn`; protected the OCC `_version` column and enforced `expectedVersion` on versioned tables alongside `virtual`/`shadow` table write guards in `sqlite_jsonb_convert`; rejected empty `table`/`column`, empty `conditions`, and whitespace `whereClause`; and added `convert`/`toJsonb`/`storage` Code Mode method aliases plus positional `sampleSize`/`conditions`/`expectedVersion` disambiguation.
- `src/adapters/sqlite/tools/json-operations/transform.ts`, `security.ts`, `json-utils.ts`, `schemas/json/utils.ts`, `schemas/json/admin.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_json_normalize_column` and `sqlite_json_security_scan` to use strict `typeof(col) IN ('text', 'blob') AND COALESCE(json_valid(col, 9), 0) != 0` and `json_valid(col, 8)` instead of `json_valid(col, 15)` / `json_valid(col, 5)` so corrupt JSONB blobs (`X'CC04FFFFFFFF'`) and JSON5 strings do not crash `json(col)` with `MALFORMED_JSON` and raw SQL numeric values (`42`, `1e999`) are left untouched; preserved 64-bit integer precision outside `Number.MIN_SAFE_INTEGER..Number.MAX_SAFE_INTEGER` in `normalizeJson` via `JSON.parse` `context.source` reviver markers; resolved dotted (`"dot.p12_tbl"`, `"my.doc"`, `"pk.id"`), leading-dot, and table-qualified identifiers via `resolveConvenienceTableTarget`, `quoteTableColumn`, and `quoteSingleIdentifier`; routed `NULL` non-`INTEGER PRIMARY KEY` rows to sequential `IS NULL` updates instead of `CASE pk WHEN NULL` no-ops; added `virtual`/`shadow` table write guards, `_version` column protection, and OCC `expectedVersion` enforcement to `sqlite_json_normalize_column`; made `SQL_INJECTION_PATTERN` and `CMD_INJECTION_PATTERN` multiline-safe and bounded against polynomial backtracking (ReDoS); and added `normalize`/`scan` Code Mode aliases plus positional `outputFormat`/`sampleSize`/`conditions`/`expectedVersion` disambiguation.
- `src/adapters/sqlite/tools/json-operations/diff.ts`, `schemas/json/utils.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_json_diff` to use `COALESCE(json_valid(col, 9), 0) != 0` (strict RFC-8259 JSON text or strict JSONB validation) so JSON5 strings (`{a: Infinity, b: NaN}`) and corrupt JSONB blobs (`X'CC04FFFFFFFF'`) throw `MALFORMED_JSON`; preserved 64-bit integer precision outside `Number.MIN_SAFE_INTEGER..Number.MAX_SAFE_INTEGER` via `CAST(json_extract(...) AS TEXT)` and `parseJsonForDiff` `JSON.parse` reviver `context.source`; resolved unquoted/quoted dotted (`dot.diff_tbl`, `"my.doc"`, `"pk.id"`), leading-dot (`.lead_diff`), and table-qualified identifiers across `main`, `temp`, and attached databases via `resolveConvenienceTableTarget`, `quoteTableColumn`, and `quoteSingleIdentifier`; aliased internal SQL select columns (`__mcp_rowid__`, `__mcp_pk_0__`, `__mcp_id__`, `__mcp_path1_value__`, etc.) so user columns named `path1_value` or `rowid` on `WITHOUT ROWID` tables never shadow internal projections; enforced strict `validateJsonDiffPath` rejecting unquoted `[*]` wildcards, negative array indices (`$[-1]`), and append `[#]` syntax with `INVALID_JSON_PATH`; added `offset` pagination, parameter aliases (`tableName`, `col`, `firstPath`/`secondPath`, `leftPath`/`rightPath`, 2-tuple `paths`, `condition`/`filter`/`where`, `diffOnly`/`differencesOnly`), and Code Mode positional argument disambiguation (`conditions`, `onlyDifferences`, `limit`, `offset`, and 2-tuple `paths`).
- `src/adapters/sqlite/tools/migration/tracking/apply.ts`, `tracking/rollback.ts`, `migration/helpers.ts`, `schemas/migration.ts`, `src/adapters/sqlite/tools/codemode.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Updated `sqlite_migration_apply` tool description to match its `'failed'` tracking status behavior; guarded `ROLLBACK TO SAVEPOINT` / `RELEASE SAVEPOINT` in `apply.ts` and `rollback.ts` against transaction-aborting statements (`ON CONFLICT ROLLBACK` / `INSERT OR ROLLBACK`) so underlying constraint errors are not masked by `no such savepoint`; validated `rollbackSql` before `dryRun: true` early return in `sqlite_migration_rollback`; hardened `CASE ... END` stripping in `validateMigrationSql` so column identifiers named `end` (`NEW.end`, `WHEN end = 0`) inside triggers do not prematurely terminate `CASE` matching; added `COLLATE NOCASE` to `isMigrationTableInitialized` `sqlite_master` check; enforced positive safe integer validation (`id >= 1`, rejecting floats/hex/Infinity) on `sqlite_migration_rollback` `id` and added snake_case/alias preprocessing (`migration_sql`, `rollback_sql`, `source_system`, `applied_by`, `applied_at`, `dry_run`, `migration_id`, `downSql`, `query`); allowed `sqlite_migration_rollback` with `dryRun: true` in Code Mode `readonly: true` mode; and added 7-arg `appliedAt` positional mapping for `migrationApply` (`apply`/`run`) and string (`version`) vs number (`id`) + boolean (`dryRun`) positional disambiguation for `migrationRollback` (`rollback`/`undo`).
- `src/adapters/sqlite/tools/monitoring/metrics.ts`, `schemas/monitoring.ts`, & `codemode/api-constants.ts`: Hardened `sqlite_memory_usage`, `sqlite_database_stats`, and `sqlite_wal_size` (`resolveMonitoringDatabase`) to trim and unquote outer-quoted database identifiers (`'"main"'`, `"'temp'"`, `"[main]"`), reject empty/whitespace/quoted-empty/null-byte/dot-bounded identifiers with `VALIDATION_ERROR`/`INVALID_IDENTIFIER`, return `ResourceNotFoundError` (`DATABASE_NOT_FOUND` with `resourceName` metadata) for unattached databases, eliminate duplicate `PRAGMA database_list` queries, treat `temp` as an in-memory database even before `temp` appears in `PRAGMA database_list`, and support `schema`/`alias`/`db`/`name` parameter aliases and `memUsage`/`dbStats`/`compileOptions` Code Mode aliases.
- `src/adapters/sqlite/tools/monitoring/compile-options.ts`, `schemas/monitoring.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Prevented `applyConditionPolymorphism` in `normalizeParams` from rewriting `filter` to `conditions`/`whereClause` on methods whose canonical parameter is `filter` (fixing `sqlite.monitoring.pragmaCompileOptions({ filter: "..." })` failing with `Unrecognized key: "whereClause"` in Code Mode); hardened `sqlite_pragma_compile_options` to trim whitespace-padded filters, strip leading `SQLITE_` prefixes and bounding `%` wildcards so standard option names (`"SQLITE_THREADSAFE"`, `"SQLITE_ENABLE_FTS5"`, `"%FTS%"`) match returned options, and support `pattern`/`search`/`query`/`option`/`name` parameter aliases and unscoped `compileOptions` positional mapping.
- `src/adapters/sqlite/tools/performance/explain.ts`, `schemas/performance.ts`, `src/adapters/sqlite/types.ts`, `src/adapters/sqlite-helpers.ts`, `src/adapters/query-validation.ts`, `utils/errors/suggestions.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_explain_query` and `sqlite_query_cost` to use `stripLeadingExplainAndComments` and `isExplainableQuery` so comments inside `EXPLAIN /* c */ QUERY PLAN`, semicolon-only inputs, and non-explainable DDL/PRAGMA/transaction statements (`CREATE`, `ALTER`, `VACUUM`, `ANALYZE`, `REINDEX`, `ATTACH`, `BEGIN`, `PRAGMA`) are properly normalized or rejected with `VALIDATION_ERROR`; anchored `^scan\b` and `^search\b` in `sqlite_query_cost` so table names containing `"scan "` are not misclassified as full table scans on PK search, and accurately scored `N-ROW VALUES CLAUSE` (`1..50`), synthetic CTE/co-routine/subquery scans (`25`), and `USING AUTOMATIC [PARTIAL] [COVERING] INDEX` (`300`); validated invalid `Date` bind parameters (`VALIDATION_ERROR`) and converted `ArrayBuffer`/`ArrayBufferView` to `Uint8Array` in `normalizeSqliteParams`; mapped missing named parameters to `PARAMETER_MISMATCH`; added `statement` alias and `.strict()` to `ExplainQuerySchema`/`QueryCostSchema`, ignored whitespace-only canonical string values in `resolveAliases`, and added Code Mode `performance` method aliases (`explain`, `plan`, `cost`, etc.) and positional/named parameter disambiguation.
- `src/adapters/sqlite/tools/schema/tables.ts`, `tables-drop.ts`, `schemas/schema/tables.ts`, `schema-manager.ts`, `sqlite-adapter.ts`, & `codemode/api-constants.ts`: Hardened `sqlite_describe_table` and `sqlite_drop_table` to accept `name` and `tableName` aliases, mapped positional `["table", "ifExists"]` for `sqlite.schema.dropTable` (`drop`) in Code Mode, rejected empty/whitespace/dot-only (`"."`)/quoted-empty (`'""'`)/trailing-dot (`"main."`) table identifiers with `VALIDATION_ERROR`, resolved generated column `generatedExpression` for leading-dot tables (`.lead_gen`), unqualified `TEMP`/attached DB tables, and columns with nested `CHECK ((...))` constraints, matched the active schema row (`temp` first when unqualified) in `SchemaManager.describeTable` `PRAGMA table_list` so `strict` and `withoutRowid` flags reflect shadowing `TEMP` tables, resolved unqualified `TEMP` and attached DB tables in `sqlite_drop_table`, added `COLLATE NOCASE` and `quoteSingleIdentifier` matching to FTS5 `_ai`/`_ad`/`_au` trigger cleanup so dropping uppercase/mixed-case FTS5 tables never leaves orphaned triggers on the source table, and updated `DDL_NAME_REGEX` and `clearTableCache` to invalidate cached table metadata on `DROP TABLE IF EXISTS`.
- `src/adapters/sqlite/tools/schema/indexes.ts`, `system-filters.ts`, `schemas/schema/indexes.ts`, `utils/errors/suggestions.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_get_indexes` and `sqlite_create_index` to use quote-aware `isUniqueIndexSql` and `isPartialIndexSql` so single quotes inside double-quoted identifiers (`"o'brien"`) do not break `partial: true` detection, include `temp` schema when `table` is omitted, reject empty/whitespace/dot-only/quoted-empty/trailing-dot table and index identifiers with `VALIDATION_ERROR`, reject `sqlite_*` (`RESERVED_NAME`) and SpatiaLite system index names (`SYSTEM_INDEX_PROTECTED`) in `sqlite_create_index`, resolve leading-dot (`.lead_idx`) and unquoted dotted (`stress_dot.idx`) index names without false schema mismatches, qualify `fullIndexName` with `"main".` when `temp` shadows `main` or `main.<table>` is explicit, validate column existence before `ifNotExists` early returns, quote column names with `COLLATE`/`ASC`/`DESC` modifiers while validating expressions, map view/vtable/parameter/non-deterministic/subquery index errors to `VALIDATION_ERROR`, and support `name`/`excludeSystem`/`cols`/`whereClause`/`filter`/`conditions` aliases plus Code Mode `listIndexes`, `condition` preservation, and boolean/positional disambiguation.
- `src/adapters/sqlite/tools/schema/constraints.ts`, `alter-table.ts`, `schemas/schema/alter-table.ts`, `utils/errors/suggestions.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_list_constraints` and `sqlite_alter_table` to validate target table identifiers via `validateTargetIdentifier` (rejecting empty/whitespace/quoted-empty/dot-only/trailing-dot/null-byte identifiers with `VALIDATION_ERROR`), resolve unquoted dotted (`dot.table`) and leading-dot (`.lead_table`) table names across `temp`/`main`/attached schemas without leaking `sqlite_master` on nonexistent schemas, wrap `sqlite_alter_table` table resolution inside `try/catch` so all failure paths return `sql: ""`, block altering virtual and shadow tables with `SQLITE_LIMITATION`, unquote and validate column and `newName` identifiers (`normalizeSingleIdentifier`), reject `nullable: false` with `"NULL"` string defaults and non-finite (`NaN`/`±Infinity`) numeric defaults, reject same-name `rename_table` (`TABLE_EXISTS`) and identical-case `rename_column` (`COLUMN_EXISTS`) while allowing case-only column renames, support parameter/operation aliases (`name`, `op`, `col`, `to`, `dataType`, `default`), and disambiguate Code Mode positional arguments for `sqlite.schema.alterTable` (`alter`) by `operation`.
- `src/adapters/sqlite/tools/schema/generate-series.ts`, `views.ts`, `views-list-drop.ts`, `schemas/schema/generate-series.ts`, `schemas/schema/views.ts`, `utils/errors/suggestions.ts`, & `codemode/api-constants.ts`: Extracted `generate-series.ts` and `views-list-drop.ts`; fixed `sqlite_generate_series` large float truncation (`toPrecision(12)`), empty-range/single-value false precision errors on tiny steps, integer `limit` validation, and `from`/`end`/`to`/`maxResults`/`count` aliases; hardened `sqlite_create_view`, `sqlite_drop_view`, and `sqlite_list_views` to reject empty/whitespace/quoted-empty/trailing-dot view names via `validateTargetIdentifier`, preserve leading-dot (`.temp_v`) and resolve existing unquoted dotted (`temp_dot.view`) view names across `temp`/`main`, detect table name collisions (`TABLE_ALREADY_EXISTS`) before `ifNotExists`/`replace`, validate CTE main statements via `extractMainStatementAfterWith`, map view bind parameter errors to `VALIDATION_ERROR`, and support `schema`/`table`/`orReplace` aliases and `sqlite.schema.series` Code Mode alias.
- `src/adapters/sqlite/tools/schema/views-list-drop.ts`, `schemas/schema/views.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_list_views` to support optional `schema` (`database`/`db`/`alias`) filtering with `DATABASE_NOT_FOUND` validation, match `main.`-prefixed patterns (`main.view_name`, `main.%`), exclude `_mcp_%` and bare SpatiaLite system views across attached schemas, avoid double-quoting the `temp` schema prefix (`temp.view_name` instead of `"temp".view_name`), reject null-byte patterns and non-decimal string `limit`/`offset` values (`"0x10"`), and preserve `filter` in Code Mode `normalizeParams` alongside boolean/number/multi-arg positional disambiguation; hardened `sqlite_drop_view` (`resolveDottedViewInMaster`) to resolve literal dotted views across attached databases and when the prefix matches an existing schema (`"temp.literal_in_main"`), handle idempotent `ifExists: true` on unquoted dotted view names, and disambiguate 2-string `(viewName, schema)` positional calls in Code Mode.
- `src/adapters/sqlite/tools/stats/percentile.ts`, `correlation.ts`, `schemas/stats/distribution.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_stats_percentile` and `sqlite_stats_correlation` to resolve unquoted/quoted dotted (`stress_p3_dot.tbl`, `"my.x"`), leading-dot, and table-qualified (`test_products.price`) table, column, and condition identifiers via `validateTableExists`, `formatStatTable`, `quoteSingleIdentifier`, and `buildStatWhereClause`; replaced manual `describeTable` lookup in `sqlite_stats_correlation` with `validateNumericColumn` so quoted (`'"name"'`) and table-qualified (`test_products.name`) non-numeric columns cannot bypass type validation; added lossless power-of-2 float scaling (`computePowerOf2Scale`) in `sqlite_stats_correlation` when `maxAbs > 1e100` or `maxAbs < 1e-100` so squared deviations `(x - avg)^2` do not overflow to `Infinity` (`1e200`) or underflow to `0` (`1e-200`); required `.min(1)` on `percentiles`, coerced single finite numbers (`50`, `"50"`) to `[50]` while rejecting hex strings (`"0x10"`), added parameter aliases (`name`, `col`, `percentile`, `p`, `col1`, `col2`, `xColumn`, `yColumn`, `x`, `y`, `columns`, `condition`, `filter`, `where`), and updated Code Mode `METHOD_ALIASES.stats` (`percentile`, `percentiles`, `correlation`, `correlate`, `corr`) and `POSITIONAL_PARAM_MAP` (`conditions` instead of `whereClause` plus 2-tuple `columns` disambiguation) so positional condition objects filter rows instead of being ignored.
- `src/adapters/sqlite/tools/stats/inference/outlier.ts`, `regression.ts`, `stats/helpers.ts`, `schemas/stats/advanced.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_stats_outliers` and `sqlite_stats_regression` to resolve unquoted/quoted dotted (`dot.table`, `"dot.col"`) and table-qualified table, column, and condition identifiers via `validateTableExists`, `formatStatTable`, `quoteSingleIdentifier`, and `buildStatWhereClause`, and support implicit `rowid`/`_rowid_`/`oid` columns on rowid tables while rejecting them on `WITHOUT ROWID` tables; resolved unshadowed rowid aliases (`AS __mcp_rowid__`) in `sqlite_stats_outliers` so `INTEGER PRIMARY KEY` tables and tables with a user `rowid` column return true integer rowids, replaced correlated `AVG` subqueries with 2-pass power-of-2 float scaling (`computePowerOf2Scale`) so extreme floats (`1e155`) do not overflow variance, respected explicit `limit` smaller than default `maxOutliers`, and enforced `.positive()` on `threshold` and hex-string rejection in `coerceNumber`; replaced uncentered polynomial power sums in `sqlite_stats_regression` with 2-pass centered and power-of-2 scaled moments ($u = (x - x_0)/s_x$, $v = (y - y_0)/s_y$) and exact binomial back-transformation so shifted datasets (`year = 2020..2025` with `degree: 2` or `3`) and extreme floats (`1e155`) do not fail with `MATH_SINGULAR` or overflow; and added parameter/method aliases (`outliers`, `outlier`, `regression`, `regress`, `x`, `y`, `col1`, `col2`, `columns`, `z-score`, `z_score`) plus Code Mode positional argument disambiguation.
- `src/adapters/sqlite-native/tools/window/running-total.ts`, `moving-average.ts`, `window/helpers.ts`, `window/schemas.ts`, `src/adapters/sqlite/tools/core/convenience.ts`, `schemas/native.ts`, `codemode/api-constants.ts`, & `codemode/api.ts`: Hardened `sqlite_window_running_total` and `sqlite_window_moving_avg` to resolve unquoted/quoted dotted (`dot.rt`, `"id.col"`, `"my.part"`), table-qualified (`test_products.price`, `dot.rt.val.col`), and schema-qualified identifiers across `column`, `orderBy`, `partitionBy`, and `conditions` via `quoteTableColumn`, `formatStatTable`, `sanitizeOrderByExpr`, `sanitizePartitionBy`, and `normalizeConvenienceConditions`; guarded `SUM`/`AVG` window expressions with `CASE WHEN typeof(col) IN ('integer', 'real') AND col > -9e999 AND col < 9e999 THEN col END`, `CAST(... AS REAL)` 64-bit integer overflow fallback, and lossless power-of-2 float scaling (`2^-1000`) when non-finite (`±Infinity`) window results occur so sliding window `AVG` accumulators recover on subsequent finite rows instead of permanently poisoning the partition; updated `validateNumericColumn` and `resolveSelectColumns` in `window/helpers.ts` to use `pragma_table_xinfo` and boundary-aware type matching so `INTERVAL` and generated `TEXT` columns are rejected (`VALIDATION_ERROR`) while generated numeric columns are preserved when long-content columns are filtered; allowed string non-finite representations (`"Infinity"`, `"-Infinity"`, `"NaN"`) in `RunningTotalResultSchema` and `MovingAvgResultSchema`; and added `resolveRunningTotalAliases` / `resolveMovingAverageAliases` preprocessors (`window`, `size`, `period`, `precedingRows`, `followingRows`, `direction`, array `orderBy`/`partitionBy`, string `selectColumns`) plus Code Mode method aliases (`cumulativeSum`, `cumsum`, `runningSum`, `rollingAvg`, `rollingAverage`) and dynamic positional argument disambiguation.
