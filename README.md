# db-mcp (SQLite MCP Server)

<!-- mcp-name: io.github.neverinfamous/db-mcp -->

**SQLite MCP Server** with a comprehensive suite of specialized tools, data resources, help resources, and prompts, audit logging with DDL backup snapshots, Streamable HTTP Transport, OAuth 2.1 authentication, tool filtering, granular access control, and structured error handling with categorized, actionable responses. Available in WASM and better-sqlite3 variants.

[![GitHub Release](https://img.shields.io/github/v/release/neverinfamous/db-mcp)](https://github.com/neverinfamous/db-mcp/releases)
[![npm](https://img.shields.io/npm/v/db-mcp)](https://www.npmjs.com/package/db-mcp)
[![Docker Pulls](https://img.shields.io/docker/pulls/writenotenow/db-mcp)](https://hub.docker.com/r/writenotenow/db-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![MCP](https://img.shields.io/badge/MCP-Registry-green.svg)](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.neverinfamous/db-mcp)
[![CI](https://github.com/neverinfamous/db-mcp/actions/workflows/gatekeeper.yml/badge.svg)](https://github.com/neverinfamous/db-mcp/actions/workflows/gatekeeper.yml)
![E2E](https://img.shields.io/badge/E2E-1329%20passing%20%C2%B7%200%20skipped-blue.svg)
[![Coverage](https://img.shields.io/badge/Coverage-84.37%25-yellowgreen.svg)](https://github.com/neverinfamous/db-mcp)

**[Wiki](https://github.com/neverinfamous/db-mcp/wiki)** • **[Changelog](CHANGELOG.md)**

---

## 🎯 What Sets Us Apart

| Feature                          | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Specialized Tools**            | The most comprehensive SQLite MCP server available — core CRUD, JSON/JSONB, FTS5 full-text search, statistical analysis, vector search, geospatial/SpatiaLite, introspection, migration, and admin                                                                                                                                                                                                                                                                                 |
| **Deep Observability**           | Built-in Prometheus `/metrics` export, real-time `sqlite://metrics` MCP resource, historical persistence to a `SystemDb` sidecar, and a granular `sqlite_audit_search` tool for compliance and investigation                                                                                                                                                                                                                                                                       |
| **Dynamic Configuration**        | Full YAML/JSON config file support (`--config`) with precedence rules, plus a `sqlite_server_config` tool for live runtime config updates (e.g., log levels) without server restarts                                                                                                                                                                                                                                                                                               |
| **Advanced Query & Search**      | Offset-encoded cursor pagination (`cursor` / `nextCursor`), faceted search aggregation, and `sqlite_hybrid_search` orchestrating FTS5 + Vector similarity with Reciprocal Rank Fusion (RRF) in a single tool call                                                                                                                                                                                                                                                                  |
| **AI Index Recommendations**     | `sqlite_index_audit` automatically analyzes `EXPLAIN QUERY PLAN` responses to suggest optimized composite and partial indexes based on workload patterns                                                                                                                                                                                                                                                                                                                           |
| **Real-time Subscriptions**      | Native `resources/subscribe` support pushing event-driven notifications for `sqlite://schema`, `sqlite://tables`, and `sqlite://table/{tableName}/schema` DDL changes plus periodic `sqlite://health` updates directly to clients |
| **25 Resources**                 | 11 data resources (schema, tables, table_schema, indexes, views, health, meta, audit, metrics, compile_options, pragma) + 14 help resources (`sqlite://help` + per-group reference) — filtered by `--tool-filter`                                                                                                                                                                                                                                                                  |
| **10 AI-Powered Prompts**        | Guided workflows for schema exploration, query building, data analysis, optimization, migration, debugging, and hybrid FTS5 + vector search                                                                                                                                                                                                                                                                                                                                        |
| **Code Mode**                    | **Massive Token Savings:** Execute complex, multi-step operations inside a **V8 isolate sandbox** with process-level isolation and hard timeouts. Instead of spending thousands of tokens on back-and-forth tool calls, Code Mode exposes all 177 group capabilities locally, reducing token overhead by 70–90% and supercharging AI agent reasoning                                                                                                                                    |
| **Token-Optimized Payloads**     | Tool responses are designed for minimal token footprint, with `_meta.tokenEstimate` embedded on adapter tool, resource, and audit list/search responses so agents know their token cost. Tools include `compact`, `nodesOnly`, `maxOutliers`, `minSeverity`, and `maxInvalid` parameters where applicable — letting agents control response size without losing data access |
| **Dual SQLite Backends**         | WASM (sql.js) for zero-compilation portability, Native (better-sqlite3) for high-performance concurrent execution with full features including transactions, FTS5, and SpatiaLite GIS (window functions work on both backends)                                                                                                                                                                                                                                                                      |
| **OAuth 2.1 + Access Control**   | Enterprise-ready security with RFC 9728/8414 compliance, granular scopes (`full`, `read`, `write`, `admin`), and Keycloak integration                                                                                                                                                                                                                                                                                                                         |
| **Smart Tool Filtering**         | 14 tool groups (13 domain groups + Code Mode) + 7 shortcuts let you stay within IDE limits while exposing exactly what you need                                                                                                                                                                                                                                                                                                                              |
| **HTTP Streaming Transport**     | Streamable HTTP (`/mcp`) with security headers, rate limiting, health check, and stateless mode for serverless                                                                                                                                                                                                                                                                  |
| **Production-Ready Security**    | SQL injection protection (parameterized queries + Unicode-normalized WHERE clause validation), sandboxed code execution (isolated V8 heaps, Acorn AST & 31 blocked-pattern validation, Proxy nullified, RPC allowlist), CORS deny-all default, fail-closed scope enforcement, JWT claims sanitization, 7 security headers, `maxBodyBytes` body limits (`HttpTransportConfig`), rate limiting with Retry-After, slowloris timeouts, `trustedProxyIps` (`HttpTransportConfig`), opt-in HSTS, non-root Docker, and build provenance |
| **Encryption at Rest**           | Native SQLCipher support via `--encryption-key` or `DB_ENCRYPTION_KEY` (required as an env var to also encrypt the sidecar `SystemDb` audit log). Dynamically loads `better-sqlite3-multiple-ciphers` to protect sensitive queries from leaking                                                                                                                                                                                                                                   |
| **Strict TypeScript**            | 100% type-safe codebase with strict mode, no `any` types, automated Vitest unit/integration suites, and a comprehensive Playwright E2E suite                                                                                                                                                                                                                                                                                                                               |
| **Deterministic Error Handling** | Every tool returns structured `{success, error, code, category, suggestion, recoverable}` responses — no raw exceptions, no silent failures. Agents get enriched error context with actionable suggestions instead of cryptic SQLite codes                                                                                                                                                                                                                                         |
| **MCP 2025-11-25 Compliant**     | Full protocol support with tool safety hints (`sensitiveHint`, `readOnlyHint`), resource priorities, and progress notifications                                                                                                                                                                                                                                                                                                                                                    |

## 🏗️ Architecture

```mermaid
flowchart LR
    Client["MCP Client (stdio / Streamable HTTP)"] --> Auth["Auth & Security (OAuth 2.1 / Bearer / Headers)"]
    Auth --> Filter["Tool Filtering & Code Mode (isolated-vm V8 Sandbox)"]
    Filter --> Native["Native SQLite (better-sqlite3 + SQLCipher / FTS5 / SpatiaLite)"]
    Filter --> WASM["WASM SQLite (sql.js, zero native deps)"]
    Filter --> Sidecar["SystemDb Sidecar (Audit Log, Snapshots & Metrics)"]
```

## 🚀 Quick Start

### Option 1: Docker (Recommended)

Pull and run instantly:

```bash
docker pull writenotenow/db-mcp:latest
```

Run with volume mount:

```bash
docker run -i --rm \
  -e FORCE_IN_MEMORY_RATE_LIMIT=true \
  -v ./data:/app/data \
  writenotenow/db-mcp:latest \
  --sqlite-native /app/data/database.db
```

### Option 2: Node.js Installation

Clone the repository:

```bash
git clone https://github.com/neverinfamous/db-mcp.git
```

Navigate to directory:

```bash
cd db-mcp
```

Install dependencies:

```bash
pnpm install
```

Build the project:

```bash
pnpm run build
```

Run the server with **Native backend** (better-sqlite3 — full features, requires Node.js native build):

```bash
node dist/cli.js --transport stdio --sqlite-native ./database.db
```

Or with **WASM backend** (sql.js — cross-platform, no compilation required):

```bash
node dist/cli.js --transport stdio --sqlite ./database.db
```

> [!NOTE]
> **Backend Choice:** Use `--sqlite-native` for full native features (transactions, FTS5, SpatiaLite, native SQL window functions). Use `--sqlite` for WASM mode (no native dependencies; includes SQLite `OVER (...)` window functions via `sqlite_stats_window*`).

### Verify It Works

```bash
node dist/cli.js --transport stdio --sqlite-native :memory:
```

Expected output:

```
[<timestamp>] [INFO] [SERVER] MCP Server initialized
...
[<timestamp>] [INFO] [SERVER] Registered adapter: Native SQLite Adapter (better-sqlite3) (sqlite::memory:)
[<timestamp>] [INFO] [SERVER] db-mcp server started (stdio transport)
```

Run the test suite:

```bash
pnpm run test
```

### Prerequisites

- ✅ Docker installed and running (for Docker method)
- ✅ Node.js 24+ (LTS) (for local installation)

## Code Mode: Maximum Efficiency

Code Mode (`sqlite_execute_code`) dramatically reduces token usage (70–90%) and is included by default in all presets.

Code executes in a **native V8 isolate sandbox (`isolated-vm`)** with its own isolated heap. All `sqlite.*` API calls cross the isolate boundary via C++ `ivm.Reference` closure wrappers into the host adapter. This provides:

- **Process-level V8 isolation** — user code runs in a dedicated native V8 isolate with enforced heap limits
- **Readonly enforcement** — when `readonly: true`, mutating methods and aliases return structured `CODEMODE_READONLY_VIOLATION` responses (`{ success: false, code: "CODEMODE_READONLY_VIOLATION" }`) without executing mutations
- **Hard timeouts** — C++ isolate synchronous CPU timeout plus host wall-clock promise guard (`timeoutMs`)
- **Zero host global leakage** — native Node.js globals (`process`, `require`, filesystem/network APIs) do not exist inside the isolate, and dynamic code evaluation (`eval`/`Function`) is blocked by Acorn AST + static pattern checks
- **RPC allowlist** — host-side validation prevents sandboxed scripts from invoking unauthorized API methods
- **Full API access** — all enabled tool groups are available via `sqlite.*` (e.g., `sqlite.core.readQuery()`, `sqlite.json.extract()`)

### ⚡ Code Mode Only (Maximum Token Savings)

If you control your own setup, you can run with **only Code Mode enabled** — a single tool that provides access to its full capability through the `sqlite.*` API:

```json
{
  "mcpServers": {
    "db-mcp-sqlite": {
      "command": "node",
      "args": [
        "/path/to/db-mcp/dist/cli.js",
        "--transport",
        "stdio",
        "--sqlite-native",
        "/path/to/database.db",
        "--tool-filter",
        "codemode"
      ]
    }
  }
}
```

This exposes just `sqlite_execute_code` plus built-in tools. The agent writes JavaScript against the typed `sqlite.*` SDK — composing queries, chaining operations across all 13 domain tool groups, and returning exactly the data it needs — in one execution. This mirrors the [Code Mode pattern](https://blog.cloudflare.com/code-mode-mcp/) pioneered by Cloudflare for their entire API: fixed token cost regardless of how many capabilities exist.

> [!TIP]
> **Maximize Token Savings:** Instruct your AI agent to prefer Code Mode over individual tool calls:
>
> _"When using db-mcp, prefer `sqlite_execute_code` (Code Mode) for multi-step database operations to minimize token usage."_

---

## Tool Filtering

> [!IMPORTANT]
> **AI-enabled IDEs like Cursor have tool limits.** With an extensive toolset in the native backend, you must use tool filtering to stay within limits. Use **shortcuts** or specify **groups** to enable only what you need.

### Quick Start: Recommended Configurations

#### Starter (core + schema + json)

If you prefer individual tool calls, `starter` provides Core, Schema, and JSON:

```json
{
  "args": ["--tool-filter", "starter"]
}
```

#### Custom Groups

Specify exactly the groups you need:

```json
{
  "args": ["--tool-filter", "core,json,stats"]
}
```

### Shortcuts (Predefined Bundles)

> [!NOTE]
> Native includes FTS5 (5), transactions (8), and SpatiaLite (7) not available in WASM. Window functions (6) work on both backends (`sqlite_window_*` on Native; `sqlite_stats_window*` on WASM).

| Shortcut     | WASM    | Native  | + Built-in | What's Included                          |
| ------------ | ------- | ------- | ---------- | ---------------------------------------- |
| `starter`    | **54**  | **54**  | +4         | Core, Schema, JSON                       |
| `analytics`  | 33      | 33      | +4         | Core, Stats                              |
| `search`     | 39      | 44      | +4         | Core, Text, Vector                       |
| `spatial`    | 28      | 35      | +4         | Core, Geo, Vector                        |
| `dev-schema` | 45      | 45      | +4         | Core, Schema, Introspection, Migration   |
| `minimal`    | 13      | 13      | +4         | Core only                                |
| `full`       | 157     | 177     | +4 (+7*)   | Everything enabled (*7 server/audit tools: `sqlite_server_config` with `admin`, `sqlite_audit_search` with `--audit-log`, 5 backup tools with `--audit-log --audit-backup`) |

### Tool Groups (14 Available: 13 Domain + Code Mode)

> [!NOTE]
> +4 built-in tools (server_info, server_health, list_adapters, sqlite_execute_code) are injected into every group.

| Group           | WASM | Native | + Built-in | Description                                |
| --------------- | ---- | ------ | ---------- | ------------------------------------------ |
| `core`          | 13   | 13     | +4         | Basic CRUD, datetime, OCC versioning       |
| `schema`        | 16   | 16     | +4         | Tables, indexes, triggers, views, DDL      |
| `json`          | 25   | 25     | +4         | JSON/JSONB operations, analysis            |
| `text`          | 15   | 20     | +4         | Text processing + FTS5 + advanced search   |
| `stats`         | 20   | 20     | +4         | Descriptive, inference, window functions   |
| `performance`   | 6    | 6      | +4         | Query plans, bloat, anomaly & schema risks |
| `monitoring`    | 5    | 5      | +4         | Locks, WAL size, memory, compile options   |
| `vector`        | 11   | 11     | +4         | Vector storage, similarity search          |
| `admin`         | 26   | 26     | +4 (+7*)   | DB maintenance, backup, virtual tables (*7 audit/admin) |
| `transactions`  | 0    | 8      | +4         | Commit, rollback, savepoints (Native only) |
| `geo`           | 4    | 11     | +4         | Geospatial + SpatiaLite (Native only)      |
| `introspection` | 10   | 10     | +4         | Schema mapping, FK graph, analysis         |
| `migration`     | 6    | 6      | +4         | Schema migration tracking (opt-in)         |
| `codemode`      | 1    | 1      | +3         | Sandboxed V8 `sqlite.*` JS execution       |

### Syntax Reference

| Prefix   | Target   | Example         | Effect                                        |
| -------- | -------- | --------------- | --------------------------------------------- |
| _(none)_ | Shortcut | `starter`       | **Whitelist Mode:** Enable ONLY this shortcut |
| _(none)_ | Group    | `core`          | **Whitelist Mode:** Enable ONLY this group    |
| _(none)_ | Tool     | `read_query`    | **Whitelist Mode:** Enable only this tool (+ `codemode` & 3 built-ins) |
| `+`      | Group    | `+vector`       | Add tools from this group to current set      |
| `-`      | Group    | `-admin`        | Remove tools in this group from current set   |
| `+`      | Tool     | `+fuzzy_match`  | Add one specific tool                         |
| `-`      | Tool     | `-drop_table`   | Remove one specific tool                      |

### Custom Tool Selection

You can list individual tool names (without `+` prefix) to create a custom whitelist — note that `sqlite_execute_code` (`codemode` group) remains enabled implicitly unless excluded with `-codemode`, and the 3 built-in tools (`server_info`, `server_health`, `list_adapters`) are always registered:

Enable 3 selected tools (plus implicit `codemode` and 3 built-ins; add `,-codemode` to exclude Code Mode):

```bash
--tool-filter "read_query,write_query,list_tables"
```

Mix tools from different groups:

```bash
--tool-filter "read_query,fuzzy_match,vector_search"
```

Combine with a shortcut or group:

```bash
--tool-filter "starter,+vector_search,+fuzzy_match"
```

This is useful for scripted or automated clients that need a minimal, precise set of capabilities.

**Examples:**

```bash
--tool-filter "starter"
--tool-filter "core,json,text,stats"
--tool-filter "starter,+stats"
--tool-filter "starter,-vector"
```

**Legacy Syntax (still supported):**
If you start with a negative filter (e.g., `-vector,-geo`), it assumes you want to start with _all_ tools enabled and then subtract.

```bash
--tool-filter "-stats,-vector,-geo,-admin,-monitoring,-transactions"
```

## 🔌 SQLite Extensions

SQLite supports both **built-in** extensions (compiled into better-sqlite3) and **loadable** extensions (require separate binaries).

### Built-in Extensions (work out of box)

| Extension  | Purpose                             | Status           |
| ---------- | ----------------------------------- | ---------------- |
| **FTS5**   | Full-text search with BM25 ranking  | ✅ Loaded (Native only) |
| **JSON1**  | JSON functions (json_extract, etc.) | ✅ Always loaded |
| **R-Tree** | Spatial indexing for bounding boxes | ✅ Loaded (Native only) |

### Loadable Extensions (require installation)

| Extension      | Purpose                   | Tools | CLI Flag       |
| -------------- | ------------------------- | ----- | -------------- |
| **CSV**        | CSV virtual tables        | 2     | `--csv`        |
| **SpatiaLite** | Advanced GIS capabilities | 7     | `--spatialite` |

### Installing Extensions

**CSV Extension:**

Download a precompiled binary or compile from source: https://www.sqlite.org/csv.html

Set the environment variable (Linux/macOS):

```bash
export CSV_EXTENSION_PATH=/path/to/csv.so
```

On Windows, use `.dll`:

```bash
export CSV_EXTENSION_PATH=/path/to/csv.dll
```

Or use the CLI flag:

```bash
db-mcp --sqlite-native ./data.db --csv
```

**SpatiaLite Extension:**

Install the library for your platform:

- **Linux (apt):** `sudo apt install libspatialite-dev`
- **macOS (Homebrew):** `brew install libspatialite`
- **Windows:** Download from https://www.gaia-gis.it/gaia-sins/

Set the environment variable:

```bash
export SPATIALITE_PATH=/path/to/mod_spatialite.so
```

Or use the CLI flag:

```bash
db-mcp --sqlite-native ./data.db --spatialite
```

> [!NOTE]
> Extension binaries must match your platform and architecture. The server searches common paths automatically, or use the `CSV_EXTENSION_PATH` / `SPATIALITE_PATH` environment variables for custom locations.

## 📁 Resources

### Data Resources (11)

MCP resources provide read-only access to database metadata:

| Resource                 | URI                                 | Description                       | Min Config    |
| ------------------------ | ----------------------------------- | --------------------------------- | ------------- |
| `sqlite_schema`          | `sqlite://schema`                   | Full database schema              | `minimal`     |
| `sqlite_tables`          | `sqlite://tables`                   | List all tables                   | `minimal`     |
| `sqlite_table_schema`    | `sqlite://table/{tableName}/schema` | Schema for a specific table       | `minimal`     |
| `sqlite_indexes`         | `sqlite://indexes`                  | All indexes in the database       | `minimal`     |
| `sqlite_views`           | `sqlite://views`                    | All views in the database         | `core,schema`  |
| `sqlite_health`          | `sqlite://health`                   | Database health and status        | _(read-only)_ |
| `sqlite_meta`            | `sqlite://meta`                     | Adapter info, database list, and journal mode | `core,admin`  |
| `sqlite_compile_options` | `sqlite://compile_options`          | SQLite compile-time build options | _(read-only)_ |
| `sqlite_pragma`          | `sqlite://pragma`                   | Runtime PRAGMA config snapshot    | _(read-only)_ |
| `sqlite_audit`           | `sqlite://audit`                    | Recent audit log + backup stats   | `--audit-log` |
| `sqlite_metrics`         | `sqlite://metrics`                  | Internal server metrics           | _(read-only)_ |

### Help Resources (1 + up to 13)

On-demand tool reference documentation, filtered by `--tool-filter`:

| Resource                    | URI                           | Description                                           | When Registered             |
| --------------------------- | ----------------------------- | ----------------------------------------------------- | --------------------------- |
| `sqlite_help`               | `sqlite://help`               | Gotchas, WASM vs Native, Code Mode API                | Always                      |
| `sqlite_help_core`          | `sqlite://help/core`          | Core CRUD and table operations reference              | When core group on          |
| `sqlite_help_json`          | `sqlite://help/json`          | JSON/JSONB operations reference                       | When json group on          |
| `sqlite_help_text`          | `sqlite://help/text`          | Text processing + FTS5 reference                      | When text group on          |
| `sqlite_help_stats`         | `sqlite://help/stats`         | Statistical analysis + window functions reference     | When stats group on         |
| `sqlite_help_vector`        | `sqlite://help/vector`        | Vector/semantic search reference                      | When vector group on        |
| `sqlite_help_geo`           | `sqlite://help/geo`           | Geospatial + SpatiaLite reference                     | When geo group on           |
| `sqlite_help_admin`         | `sqlite://help/admin`         | Admin, backup, virtual tables reference               | When admin group on         |
| `sqlite_help_transactions`  | `sqlite://help/transactions`  | Transaction control reference                         | When transactions group on  |
| `sqlite_help_introspection` | `sqlite://help/introspection` | Schema introspection, FK graph, diagnostics reference | When introspection group on |
| `sqlite_help_migration`     | `sqlite://help/migration`     | Migration tracking, apply, rollback reference         | When migration group on     |
| `sqlite_help_schema`        | `sqlite://help/schema`        | Schema inspection and DDL reference                   | When schema group on        |
| `sqlite_help_performance`   | `sqlite://help/performance`   | Query plans, indexing, and tuning reference           | When performance group on   |
| `sqlite_help_monitoring`    | `sqlite://help/monitoring`    | Health, locks, and runtime metrics reference          | When monitoring group on    |

> [!TIP]
> **Efficiency:** Data resources are always **readable** regardless of tool configuration. The "Min Config" column shows the smallest configuration that provides tools to **act on** what the resource exposes. Help resources are served on-demand — agents read them only when working with a specific tool group.

## 💬 Prompts (10)

MCP prompts provide AI-assisted database workflows (with compact YAML schema pre-fetching on `sqlite_explain_schema`, `sqlite_optimization`, `sqlite_documentation`, `sqlite_summarize_table`, `sqlite_data_analysis`, and `sqlite_query_builder`):

| Prompt                          | Description                                                       |
| ------------------------------- | ----------------------------------------------------------------- |
| `sqlite_explain_schema`         | Explain database structure and relationships (compact YAML)       |
| `sqlite_query_builder`          | Construct SQL queries (pre-fetches YAML schemas for named tables) |
| `sqlite_data_analysis`          | Analyze data patterns (pre-fetches target table YAML schema)      |
| `sqlite_optimization`           | Analyze database and index optimizations (deduplicated YAML)      |
| `sqlite_migration`              | Help create database migration scripts                            |
| `sqlite_debug_query`            | Debug SQL queries that aren't working                             |
| `sqlite_documentation`          | Generate database schema documentation (compact YAML)             |
| `sqlite_summarize_table`        | Intelligent table summary (pre-fetches target table YAML schema)  |
| `sqlite_hybrid_search_workflow` | Hybrid FTS5 + vector search workflow (Reciprocal Rank Fusion)     |
| `sqlite_demo`                   | Interactive demo of MCP capabilities                              |

## 📚 Agent Skills (SEP-2640)

`db-mcp` bundles three skills in [`skills/`](skills/README.md) (`sqlite`, `opentelemetry`, and `datadog`) and serves them read-only over the MCP skills protocol (SEP-2640): compatible clients can call `skills/list` / `skills/get` or read `skill://<name>/SKILL.md` resources directly. Over HTTP, skill requests require standard authentication plus `read` scope under OAuth. See [`skills/README.md`](skills/README.md) for manual installation instructions.

## 🔧 Configuration

### Environment Variables

| Variable                    | Default     | Description                                                                    |
| --------------------------- | ----------- | ------------------------------------------------------------------------------ |
| `MCP_HOST`                  | `127.0.0.1` | Host/IP to bind to (`0.0.0.0` in Docker; fallback: `HOST`) (CLI: `--server-host`) |
| `SQLITE_DATABASE`           | —           | SQLite database path — WASM backend by default (fallback: `SQLITE_PATH`; CLI: `--sqlite`; use `--sqlite-native` or config file for native) |
| `DB_ENCRYPTION_KEY`         | —           | SQLCipher encryption key (Native only) (CLI: `--encryption-key`)               |
| `DB_MCP_TOOL_FILTER`        | —           | Tool filter string (fallback: `TOOL_FILTER`; CLI: `--tool-filter`)             |
| `METRICS_EXPORT`            | —           | Export Prometheus `/metrics` on HTTP or stdio `--port` (CLI: `--metrics-export`) |
| `OAUTH_ENABLED`             | `false`     | Enable OAuth 2.1 (CLI: `--oauth-enabled`)                                      |
| `OAUTH_ISSUER`              | —           | Authorization server URL (CLI: `--oauth-issuer`)                               |
| `OAUTH_AUDIENCE`            | —           | Expected token audience (CLI: `--oauth-audience`)                              |
| `OAUTH_JWKS_URI`            | —           | JWKS URI, auto-discovered if omitted (CLI: `--oauth-jwks-uri`)                 |
| `OAUTH_CLOCK_TOLERANCE`     | `30`        | Clock tolerance in seconds (CLI: `--oauth-clock-tolerance`)                    |
| `MCP_ENABLE_HSTS`           | `false`     | Enable HSTS header (CLI: `--enable-hsts`)                                      |
| `NO_AUTH_ENFORCEMENT`       | `false`     | Explicitly bypass auth enforcement for HTTP (CLI: `--no-auth-enforcement`)     |
| `MCP_ALLOW_INSECURE_NON_LOOPBACK` | `false` | Dev-only opt-in to bind unauthenticated HTTP to non-loopback hosts (e.g., `0.0.0.0`) |
| `MCP_ALLOW_UNAUTHENTICATED_METRICS` | `false` | Opt-in required to bind unauthenticated stdio `/metrics` listener to non-loopback hosts |
| `LOG_LEVEL`                 | `info`      | Log verbosity: `debug`, `info`, `notice`, `warning`, `error`, `critical`, `alert`, `emergency` |
| `METADATA_CACHE_TTL_MS`     | `30000`     | Schema cache TTL in ms (auto-invalidated on DDL operations)                    |
| `MCP_RATE_LIMIT_MAX`        | `100`       | Max requests/minute per IP (HTTP transport)                                    |
| `MCP_CODEMODE_RATE_LIMIT`   | `60`        | Max `sqlite_execute_code` executions per minute per client                     |
| `REDIS_URL`                 | —           | Redis connection URL for distributed HTTP & Code Mode rate limiting (when `NODE_ENV=production`) |
| `FORCE_IN_MEMORY_RATE_LIMIT`| `false`     | Explicitly allow in-memory HTTP & Code Mode rate limiting (when `NODE_ENV=production`) and `REDIS_URL` is unset |
| `ALLOWED_HOSTS`             | —           | Comma-separated additional Host headers allowed for HTTP & stdio `/metrics`    |
| `CSV_EXTENSION_PATH`        | —           | Custom path to CSV extension binary (native only)                              |
| `SPATIALITE_PATH`           | —           | Custom path to SpatiaLite extension binary (native only)                       |
| `ALLOWED_IO_ROOTS`          | —           | JSON array or comma-separated list of absolute paths allowed for IO operations |
| `MCP_AUTH_TOKEN`            | —           | Static bearer token for HTTP `/mcp` & `/metrics` auth (keeps `/health` public) |
| `ALLOW_HTTP_JWKS`           | `false`     | Allow plain HTTP for non-loopback OAuth JWKS URIs (testing only)               |
| `ALLOW_HTTP_DISCOVERY`      | `false`     | Allow plain HTTP for non-loopback OAuth issuer discovery (testing only)        |
| `AUDIT_LOG`                 | —           | SQLite `SystemDb` file path, or `stderr` for JSONL (CLI: `--audit-log`)        |
| `AUDIT_REDACT`              | `true`      | Redact tool arguments from audit entries (CLI: `--audit-no-redact` to disable) |
| `AUDIT_READS`               | `false`     | Also log read-scoped tool invocations (CLI: `--audit-reads`)                   |
| `AUDIT_BACKUP`              | `false`     | Enable pre-mutation DDL snapshots (CLI: `--audit-backup`)                      |
| `AUDIT_BACKUP_DATA`         | `false`     | Include sample data rows in snapshots (CLI: `--audit-backup-data`)             |

> [!TIP]
> Lower `METADATA_CACHE_TTL_MS` for development (e.g., `1000`), or increase it for production with stable schemas (e.g., `60000` = 1 min). Schema cache is automatically invalidated on DDL operations (CREATE/ALTER/DROP).

### CLI Reference

```
db-mcp <command> [options]

Commands:
  start [options]      Start the db-mcp server (default command)
  init [options]       Interactive wizard to initialize db-mcp.config.json
  doctor [options]     Validate current configuration and environment
  auth                 Authentication utilities
  config               Configuration management utilities

start command options:
  Transport:    -t, --transport <stdio|http>  -p, --port <N>  --server-host <host>  --stateless
  Auth:         -o, --oauth-enabled --oauth-issuer <url> --oauth-audience <aud> --oauth-jwks-uri <url> --oauth-clock-tolerance <sec> --enable-hsts --no-auth-enforcement
  Database:     --sqlite <path>  |  --sqlite-native <path>  [--encryption-key <key>]  -c, --config <path>
  Extensions:   --csv  --spatialite                         (native only)
  Security:     --allowed-io-roots <paths>
  Audit:        --audit-log <path>  --audit-redact  --audit-no-redact  --audit-reads  --audit-backup  --audit-backup-data
  Server:       --server-name <name>  --server-version <ver>  --metrics-export <prometheus>  --tool-filter <filter>  --dry-run
  Global/Util:  --debug  --verbose  -q, --quiet  --log-level <level>  --json  (subcommands: init, doctor|check, auth generate|status, config dump|validate|set|init)
```

> CLI flags override environment variables. Run `node dist/cli.js --help` for full details.

## 📚 MCP Client Configuration

Add to your `~/.cursor/mcp.json`, Claude Desktop config, or equivalent:

```json
{
  "mcpServers": {
    "db-mcp-sqlite": {
      "command": "node",
      "args": [
        "C:/path/to/db-mcp/dist/cli.js",
        "--transport",
        "stdio",
        "--sqlite-native",
        "C:/path/to/your/database.db",
        "--tool-filter",
        "codemode"
      ]
    }
  }
}
```

> [!TIP]
> **Switching backends:** The config above uses the **Native** backend (better-sqlite3, 188 MCP tools / 177 group tools). To use the **WASM** backend (sql.js, 168 MCP tools / 157 group tools, zero native dependencies), change `--sqlite-native` to `--sqlite` in the args array. See the [Backend Options table in DOCKER_README](DOCKER_README.md#backend-options) for feature differences.

**Variants** (modify the `args` array above):

| Variant                | Change                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **WASM backend**       | Replace `--sqlite-native` with `--sqlite`                                                                                            |
| **In-memory database** | Replace the database path with `:memory:`                                                                                            |
| **Starter preset**     | Replace `"codemode"` with `"starter"` for individual tool calls                                                                      |
| **CSV extension**      | Add `"--csv"` before `"--tool-filter"` (native only)                                                                                 |
| **SpatiaLite**         | Add `"--spatialite"` and set `env: { "SPATIALITE_PATH": "/path/to/mod_spatialite" }` (native only)                                   |
| **Linux/macOS**        | Use forward-slash Unix paths (e.g., `/path/to/db-mcp/dist/cli.js`)                                                                   |
| **Docker**             | Replace `"command": "node"` with `"command": "docker"`, replace `"C:/path/to/db-mcp/dist/cli.js"` with `"run", "-i", "--rm", "-e", "FORCE_IN_MEMORY_RATE_LIMIT=true", "-v", "./data:/app/data", "writenotenow/db-mcp:latest"`, and change `"C:/path/to/your/database.db"` to `"/app/data/database.db"` |

> See [Tool Filtering](#tool-filtering) to customize which tools are exposed.

## 🌐 Streamable HTTP Transport (Remote Access)

For remote access, web-based clients, or HTTP-compatible MCP hosts, use the HTTP transport (pass `--oauth-enabled`, `MCP_AUTH_TOKEN`, or `--no-auth-enforcement` for local dev):

```bash
node dist/cli.js \
  --transport http \
  --port 3000 \
  --no-auth-enforcement \
  --sqlite-native ./database.db \
  --allowed-io-roots $(pwd)
```

**Docker:**

```bash
docker run --rm -p 3000:3000 \
  -e MCP_AUTH_TOKEN=replace-me \
  -e FORCE_IN_MEMORY_RATE_LIMIT=true \
  -v ./data:/app/data \
  writenotenow/db-mcp:latest \
  --transport http --port 3000 --server-host 0.0.0.0 \
  --sqlite-native /app/data/database.db \
  --allowed-io-roots /app/data
```

### Streamable HTTP (Recommended)

Modern protocol (introduced in MCP 2025-03-26) — single endpoint, session-based:

| Method   | Endpoint | Purpose                                          |
| -------- | -------- | ------------------------------------------------ |
| `POST`   | `/mcp`   | JSON-RPC requests (initialize, tools/list, etc.) |
| `GET`    | `/mcp`   | SSE stream for server notifications              |
| `DELETE` | `/mcp`   | Session termination                              |

Sessions are managed via the `Mcp-Session-Id` header.

### Stateless Mode

For serverless/stateless deployments where sessions are not needed:

```bash
node dist/cli.js --transport http --port 3000 --stateless --no-auth-enforcement --sqlite-native ./database.db --allowed-io-roots $(pwd)
```

In stateless mode: `GET /mcp` returns 405, `DELETE /mcp` returns 204. Each `POST /mcp` creates a fresh transport.

### Utility Endpoints

| Method | Endpoint   | Purpose                                                                |
| ------ | ---------- | ---------------------------------------------------------------------- |
| `GET`  | `/health`  | Health check (bypasses rate limiting, always available for monitoring) |
| `GET`  | `/metrics` | Prometheus exposition endpoint (bypasses rate limiting; requires `--metrics-export prometheus` and `read` scope when auth is active) |
| `GET`  | `/`        | Server metadata and available endpoint index                           |

## 🔐 Authentication

db-mcp secures the HTTP transport using strict OAuth 2.1 authentication:

### OAuth 2.1 (Enterprise)

Full OAuth 2.1 with RFC 9728/8414 compliance for production multi-tenant deployments:

```bash
node dist/cli.js \
  --transport http \
  --port 3000 \
  --sqlite-native ./database.db \
  --allowed-io-roots $(pwd) \
  --oauth-enabled \
  --oauth-issuer http://localhost:8080/realms/db-mcp \
  --oauth-audience db-mcp-server
```

> [!NOTE]
> **Additional flags:** `--oauth-jwks-uri <url>` (auto-discovered if omitted), `--oauth-clock-tolerance <seconds>` (default: 30).

### OAuth Scopes

Access control is managed through OAuth scopes:

| Scope   | Description                            |
| ------- | -------------------------------------- |
| `full`  | Unrestricted access to all operations  |
| `read`  | Read-only access to all databases      |
| `write` | Read and write access to all databases |
| `admin` | Full administrative access             |

### RFC Compliance

This implementation follows:

- **RFC 9728** — OAuth 2.1 Protected Resource Metadata
- **RFC 8414** — OAuth 2.1 Authorization Server Metadata
- **RFC 7591** — Authorization server `registration_endpoint` metadata discovery and TypeScript types (no client registration endpoint or flow is implemented)

The server exposes metadata at `/.well-known/oauth-protected-resource`.

> [!NOTE]
> **Keycloak users:** Add an **Audience mapper** to your client (Client → Client scopes → dedicated scope → Add mapper → Audience) to include the correct `aud` claim in tokens. Reviewed against Keycloak 26.x; in dev mode on Keycloak 26.6+ set Keycloak's `http-host` option to `0.0.0.0` if running in a container.

- **Per-tool scope enforcement:** Scopes are enforced at the tool level — each tool group maps to a required scope (`read`, `write`, or `admin`). Unknown or unmapped tools default to `admin` (fail-closed). When OAuth is enabled, every tool invocation checks the calling token's scopes before execution; when `MCP_AUTH_TOKEN` is used without OAuth, authenticated requests receive `["admin"]` scope. When neither OAuth nor `MCP_AUTH_TOKEN` is configured (`--no-auth-enforcement`), scope checks are skipped.
- **Audit identity integration:** When OAuth is enabled alongside audit logging (`--audit-log`), audit entries for write/admin tools automatically capture the authenticated user (`claims.sub`) and granted scopes. This provides a complete forensic trail linking every mutation to a specific identity. Without OAuth, these fields are `null`/`[]`.

> [!WARNING]
> **HTTP without authentication:** HTTP transport fails closed (`AUTH_REQUIRED`) unless `--oauth-enabled`, `MCP_AUTH_TOKEN`, or `--no-auth-enforcement` is configured. When `--no-auth-enforcement` is set without OAuth or `MCP_AUTH_TOKEN`, all clients have full unrestricted access. Always enable authentication for production HTTP deployments. See [SECURITY.md](SECURITY.md) for details.

## 🔐 Encryption at Rest (Native Only)

db-mcp supports transparent database encryption using SQLCipher via the `better-sqlite3-multiple-ciphers` driver. Pass `--encryption-key` or `DB_ENCRYPTION_KEY` to encrypt the target database (if newly created); set the `DB_ENCRYPTION_KEY` environment variable to also encrypt the sidecar `SystemDb` audit log, ensuring your schema, queries, and results are protected at rest.

**Important WASM Limitation**: The WASM backend (`sql.js`) **does not** support SQLCipher encryption. Passing `--encryption-key` or setting the `DB_ENCRYPTION_KEY` environment variable when configuring a WASM (`--sqlite`) database **fails startup (`FATAL`)**. In dual-backend setups (running both Native and WASM instances), keep `DB_ENCRYPTION_KEY` unset for the WASM instance and assign a separate audit log (e.g., `--audit-log mcp-audit-wasm.db`) so it never reads a SQLCipher-encrypted audit database written by the Native instance.

**Configuring the Key**:
Provide either a strong passphrase (derived via KDF using `PRAGMA key`) or a raw 256-bit hex key literal (`x'<64-hex>'` or `X'<64-hex>'`, applied directly via `PRAGMA hexkey`) through the `--encryption-key` CLI flag (target DB only) or the `DB_ENCRYPTION_KEY` environment variable (target DB and sidecar `SystemDb`):

```bash
# Passphrase (KDF-derived via PRAGMA key)
DB_ENCRYPTION_KEY="your-strong-passphrase-here"

# Raw 256-bit hex key (64 hex chars, applied via PRAGMA hexkey)
DB_ENCRYPTION_KEY="x'0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'"
```

> [!WARNING]
> **Audit Log Compatibility**: The `DB_ENCRYPTION_KEY` environment variable applies globally and will cause the internal `SystemDb` to attempt to decrypt your audit log (`--audit-log`). If you have an existing unencrypted audit log, the server will fail to start with `file is not a database`. To encrypt ONLY your target database (leaving the audit log unencrypted), use the `--encryption-key` CLI flag instead of the global environment variable.

## 📊 Benchmarks

Performance benchmarks measure framework overhead on critical hot paths using [Vitest bench](https://vitest.dev/guide/features.html#benchmarking) (tinybench); absolute numbers vary with host CPU load:

- **Tool dispatch:** ~5.3–8.5M ops/sec for Map-based catalog lookup (~0.1–0.2 µs); ~1.31M ops/sec for `formatHandlerError` (~0.9 µs); ~10.7K–18.1K ops/sec end-to-end with handler execution and audit bypass (~0.08–0.13 ms)
- **Auth scope checks:** ~4.4–6.8M ops/sec — OAuth scope evaluation adds negligible latency (~0.2–0.3 µs)
- **Identifier validation:** ~2.1–3.2M ops/sec — SQL identifier sanitization and quoting (~0.4–0.5 µs)
- **Schema & YAML resource caches:** ~58K–100K batches/sec (`x25` batch: ~0.5–0.8 µs per lookup) for `SchemaManager` cached metadata vs ~8.1K ops/sec (~144 µs) on cache miss; ~247K–456K ops/sec (~2.7–5.5 µs) for reference-memoized `sqlite://schema|tables|indexes` YAML responses
- **Debug log (filtered):** ~7.2M ops/sec — disabled log levels are fast no-ops (~0.2 µs)
- **Code Mode security:** ~299K/sec uncached blocked early rejection (~4.3 µs), ~381K/sec uncached short (~3.0 µs), ~453/sec on realistic commented/bracketed 10KB uncached (~2.42 ms), and ~820K–1.72M ops/sec on cached hits (~0.8–1.6 µs)
- **Sandbox execution:** ~125–471 executions/sec — isolated V8 (`isolated-vm`) round-trips in ~4.4 ms pool trivial (async prewarm) / ~5.2 ms direct trivial (~7.8–8.7 ms with real / cached guarded `SqliteApi` bindings)

```bash
pnpm run bench            # Run all benchmarks
pnpm run bench:verbose    # Verbose mode with detailed timings
```

| Benchmark             | What It Measures                                                        |
| --------------------- | ----------------------------------------------------------------------- |
| Handler Dispatch      | Tool lookup, error construction, SQL validation, audit-intercepted dispatch |
| Utilities             | Identifier sanitization, WHERE clause validation, SQL validation        |
| Tool Filtering        | Filter parsing, group lookups, meta-group catalog generation            |
| Schema Parsing        | Zod schema validation for simple/complex/large payloads + failure paths |
| Logger & Sanitization | Log call overhead, message sanitization, sensitive data redaction       |
| Transport & Auth      | Token extraction, scope checking, error formatting, rate limiting       |
| Code Mode             | Sandbox creation, pool lifecycle, security validation, execution        |
| Database Operations   | Native vs WASM queries, JSON queries, table/index metadata, schema caching |
| Resource & Prompts    | Resource handler YAML assembly, prompt generation, cached tool catalog  |

---

## Contributing

Contributions are welcome! Please read our [Contributing Guidelines](CONTRIBUTING.md) before submitting a pull request.

## Security

For security concerns, please see our [Security Policy](SECURITY.md).

> [!CAUTION]
> **Never commit credentials** — Store secrets in `.env` (gitignored).

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## Code of Conduct

Please read our [Code of Conduct](CODE_OF_CONDUCT.md) before participating in this project.
