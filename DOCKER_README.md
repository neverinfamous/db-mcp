# db-mcp (SQLite MCP Server)

Production-ready SQLite MCP server with 170+ tools, audit logging, OAuth 2.1, and Code Mode.

[![GitHub](https://img.shields.io/badge/GitHub-neverinfamous/db--mcp-blue?logo=github)](https://github.com/neverinfamous/db-mcp)
[![GitHub Release](https://img.shields.io/github/v/release/neverinfamous/db-mcp)](https://github.com/neverinfamous/db-mcp/releases)
[![npm](https://img.shields.io/npm/v/db-mcp)](https://www.npmjs.com/package/db-mcp)
[![Docker Pulls](https://img.shields.io/docker/pulls/writenotenow/db-mcp)](https://hub.docker.com/r/writenotenow/db-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![MCP](https://img.shields.io/badge/MCP-Registry-green.svg)](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.neverinfamous/db-mcp)
[![CI](https://github.com/neverinfamous/db-mcp/actions/workflows/gatekeeper.yml/badge.svg)](https://github.com/neverinfamous/db-mcp/actions/workflows/gatekeeper.yml)
![E2E](https://img.shields.io/badge/E2E-1329%20passing%20%C2%B7%200%20skipped-blue.svg)
[![Coverage](https://img.shields.io/badge/Coverage-84.33%25-yellowgreen.svg)](https://github.com/neverinfamous/db-mcp)

**[GitHub](https://github.com/neverinfamous/db-mcp)** • **[Wiki](https://github.com/neverinfamous/db-mcp/wiki)** • **[Changelog](https://github.com/neverinfamous/db-mcp/blob/main/CHANGELOG.md)**

---

## 🎯 What Sets Us Apart

| Feature | Description |
| --- | --- |
| **188 MCP Tools** | Comprehensive SQLite MCP server — core CRUD, JSON/JSONB, FTS5 search, stats, vector search, geospatial/SpatiaLite, introspection, migration, and admin |
| **Deep Observability** | Prometheus `/metrics` export, `sqlite://metrics` resource, `SystemDb` audit sidecar, and `sqlite_audit_search` |
| **Dynamic Configuration** | YAML/JSON config file (`--config`) with precedence rules, plus `sqlite_server_config` for live runtime updates |
| **Advanced Query & Search** | Cursor pagination, faceted search, and `sqlite_hybrid_search` (FTS5 + Vector with RRF) |
| **AI Index Recommendations** | `sqlite_index_audit` analyzes `EXPLAIN QUERY PLAN` to suggest composite and partial indexes |
| **Real-time Subscriptions** | `resources/subscribe` pushes notifications for `sqlite://schema`, `sqlite://tables`, `sqlite://table/{tableName}/schema` DDL changes and `sqlite://health` updates |
| **25 Resources** | 11 compact YAML data resources + 14 help resources (`sqlite://help` + per-group docs), filtered by `--tool-filter` |
| **10 AI-Powered Prompts** | Schema-aware YAML workflows for schema exploration, queries, analysis, optimization, migration, and RRF hybrid search |
| **Code Mode** | V8 isolate sandbox exposing 177+ group capabilities locally, cutting multi-step token overhead by 70–90% |
| **Token-Optimized Payloads** | `compact`, `nodesOnly`, `maxOutliers`, `minSeverity`, and `maxInvalid` controls plus `_meta.tokenEstimate` |
| **Dual SQLite Backends** | WASM (`sql.js`) for zero-compilation portability; Native (`better-sqlite3`) for transactions, FTS5, and SpatiaLite |
| **OAuth 2.1 + Access Control** | RFC 9728/8414 compliance, granular scopes (`full`, `read`, `write`, `admin`), and Keycloak support |
| **Smart Tool Filtering** | 14 tool groups (13 domain + Code Mode) + 7 shortcuts keep exposed tools within IDE limits |
| **HTTP Streaming Transport** | Streamable HTTP (`/mcp`) with auth, headers, rate limiting, and stateless mode |
| **Production-Ready Security** | Parameterized SQL + Unicode-normalized WHERE validation, isolated V8 heaps, Acorn AST & 31 blocked patterns, Proxy nullified, RPC allowlist, CORS deny-all, fail-closed scopes, JWT claims sanitization, 7 security headers, body limits, rate limiting, slowloris timeouts, opt-in HSTS, non-root Docker, and provenance |
| **Encryption at Rest** | Native SQLCipher via `--encryption-key` or `DB_ENCRYPTION_KEY` (required as env var to also encrypt `SystemDb` audit log) |
| **Deterministic Error Handling** | Structured `{success, error, code, category, suggestion, recoverable}` responses with actionable suggestions |

### Backend Options

| Feature              | WASM (sql.js)                                                    | Native (better-sqlite3)         |
| -------------------- | ---------------------------------------------------------------- | ------------------------------- |
| **Group Tools**      | 157                                                              | **177**                         |
| **Transactions**     | ❌                                                               | ✅ 8 tools                      |
| **Window Functions** | ✅ 6 tools (WASM SQL)                                            | ✅ 6 tools (native SQL)         |
| **SpatiaLite GIS**   | ❌                                                               | ✅ 7 tools                      |
| **Cross-platform**   | ✅ Pure JavaScript                                               | Compiled natively in image      |
| **Performance**      | ⚠️ Synchronous execution (Blocks Node Event Loop on heavy loads) | 🚀 High-performance, concurrent |

> ⚠️ **WASM Note:** The WASM backend blocks the Node.js event loop during intensive workloads. `sqlite_read_query` defaults to a 50-row limit (max 2,000) on both backends; use `LIMIT`/`OFFSET` or cursor pagination for large datasets, and use Native (`--sqlite-native`) for production concurrency.

## 🚀 Quick Start

### 1. Pull the Image

```bash
docker pull writenotenow/db-mcp:latest
```

### 2. Run with MCP Client

Add to your `~/.cursor/mcp.json` or Claude Desktop config:

```json
{
  "mcpServers": {
    "db-mcp-sqlite": {
      "command": "docker",
      "args": [
        "run",
        "-i",
        "--rm",
        "-e",
        "FORCE_IN_MEMORY_RATE_LIMIT",
        "-v",
        "./data:/app/data",
        "writenotenow/db-mcp:latest",
        "--sqlite-native",
        "/app/data/database.db",
        "--tool-filter",
        "codemode"
      ],
      "env": {
        "FORCE_IN_MEMORY_RATE_LIMIT": "true"
      }
    }
  }
}
```

> **⭐ Code Mode** (`--tool-filter codemode`) is the recommended configuration — it exposes `sqlite_execute_code`, a V8 isolate sandbox with process-level isolation providing access to all 170+ tools' worth of capability with 70–90% token savings. See [Tool Filtering](#tool-filtering) for alternatives.

> **Tip — Switching backends:** The config above uses the **Native** backend (better-sqlite3, 188 MCP tools / 177 group tools). To use the **WASM** backend (sql.js, 168 MCP tools / 157 group tools, zero native dependencies), change `--sqlite-native` to `--sqlite` in the args array. See the [Backend Options](#backend-options) table for feature differences.

### 3. Restart & Query!

Restart Cursor or your MCP client and start querying SQLite databases!

### 4. Docker Compose (`compose.yaml`)

For HTTP deployments via `docker compose up -d`:

```yaml
services:
  db-mcp:
    image: writenotenow/db-mcp:latest # Pin vX.Y.Z or @sha256:... in production
    ports:
      - "3000:3000"
    environment:
      MCP_AUTH_TOKEN: ${MCP_AUTH_TOKEN:?Set MCP_AUTH_TOKEN}
      FORCE_IN_MEMORY_RATE_LIMIT: "true" # Use REDIS_URL for multi-instance production
      ALLOWED_IO_ROOTS: /app/data
    volumes:
      - ./data:/app/data
    command: ["--transport", "http", "--port", "3000", "--server-host", "0.0.0.0", "--sqlite-native", "/app/data/database.db"]
```

For a hardened production template (`cap_drop: ALL`, `read_only: true`, `/tmp` tmpfs, healthchecks), see [docker-compose.prod.yml](https://github.com/neverinfamous/db-mcp/blob/main/docker-compose.prod.yml).

### Volumes & Non-Root Permissions

- **Mount path**: `/app/data` (created with `chmod 700` inside the image).
- **Runtime user**: `appuser:appgroup` (`1001:1001`, non-root). When using host bind mounts (`-v ./data:/app/data`), run `mkdir -p ./data && chown -R 1001:1001 ./data` (or use a named Docker volume) to prevent `EACCES` errors on SQLite database, WAL/SHM, and audit files.

### Prerequisites

- ✅ Docker installed and running
- ✅ ~200MB disk space available

## Tool Filtering

> **Important:** **AI-enabled IDEs like Cursor have tool limits.** With 170+ tools in the native backend, you must use tool filtering to stay within limits. Use **shortcuts** or specify **groups** to enable only what you need.

### Recommended Configurations

The Quick Start above uses **Code Mode** (`--tool-filter codemode`) — the recommended default. If you prefer individual tool calls instead:

#### Starter (core + schema + json)

`starter` provides Core, Schema, and JSON:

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

| Shortcut     | WASM    | Native  | + Built-in | What's Included                        |
| ------------ | ------- | ------- | ---------- | -------------------------------------- |
| `starter`    | **54**  | **54**  | +4         | Core, Schema, JSON                     |
| `analytics`  | 33      | 33      | +4         | Core, Stats                            |
| `search`     | 39      | 44      | +4         | Core, Text, Vector                     |
| `spatial`    | 28      | 35      | +4         | Core, Geo, Vector                      |
| `dev-schema` | 45      | 45      | +4         | Core, Schema, Introspection, Migration |
| `minimal`    | 13      | 13      | +4         | Core only                              |
| `full`       | 157     | 177     | +4 (+7*)   | Everything enabled (*7 audit/admin)    |

### Tool Groups (14 Available: 13 Domain + Code Mode)

14 tool groups (13 domain groups such as `core`, `schema`, `json`, `text`, `stats`, `performance`, `monitoring`, `vector`, `admin`, plus `codemode`) let you precisely control exposed capabilities. For advanced syntax (whitelisting individual tools, additive `+` and subtractive `-` filters) and the complete tool group list, refer to the [GitHub Repository](https://github.com/neverinfamous/db-mcp).

## 🛡️ Supply Chain Security

For enhanced security, use SHA-pinned multi-arch manifests (`docker pull writenotenow/db-mcp@sha256:<digest>`). Our images feature cryptographic build provenance, SBOMs, non-root execution (`1001:1001`), and zero fixable critical/high/medium/low CVEs (Docker Scout & Trivy scanned). This Docker Hub README is synced automatically via CI (`peter-evans/dockerhub-description`) on release tags. Find exact tags on [Docker Hub](https://hub.docker.com/r/writenotenow/db-mcp/tags).

## 📁 Resources & Prompts

db-mcp exposes 25 compact YAML/Markdown resources (including dynamic `sqlite://help` documentation) and 10 AI-powered prompts (including schema-aware YAML workflows for schema exploration, query building, data analysis, optimization, migration, and RRF hybrid search). See the [GitHub README](https://github.com/neverinfamous/db-mcp) for the complete list.

## SQLite Extensions

The Docker image includes **FTS5**, **JSON1**, and **R-Tree** built-in. Enable loadable extensions via CLI flags:

| Extension      | Purpose            | Tools | CLI Flag       | Notes                                 |
| -------------- | ------------------ | ----- | -------------- | ------------------------------------- |
| **CSV**        | CSV virtual tables | 2     | `--csv`        | Requires `CSV_EXTENSION_PATH` env var        |
| **SpatiaLite** | Advanced GIS       | 7     | `--spatialite` | Requires mounted binary + `SPATIALITE_PATH`  |

## 🔧 Configuration

### Environment Variables

| Variable                    | Default     | Description                                                                    |
| --------------------------- | ----------- | ------------------------------------------------------------------------------ |
| `MCP_HOST`                  | `127.0.0.1` | Host/IP to bind to (`0.0.0.0` in Docker; fallback: `HOST`) (`--server-host`)   |
| `SQLITE_DATABASE`           | —           | SQLite database path — WASM backend by default (fallback: `SQLITE_PATH`; `--sqlite`; use `--sqlite-native` or config file for native) |
| `DB_ENCRYPTION_KEY`         | —           | SQLCipher encryption key (Native only) (`--encryption-key`)                    |
| `DB_MCP_TOOL_FILTER`        | —           | Tool filter string (fallback: `TOOL_FILTER`; `--tool-filter`)                  |
| `METRICS_EXPORT`            | —           | Export Prometheus `/metrics` on HTTP or stdio `--port` (`--metrics-export`)    |
| `OAUTH_ENABLED`             | `false`     | Enable OAuth 2.1 (`--oauth-enabled`)                                           |
| `OAUTH_ISSUER`              | —           | Authorization server URL (`--oauth-issuer`)                                    |
| `OAUTH_AUDIENCE`            | —           | Expected token audience (`--oauth-audience`)                                   |
| `OAUTH_JWKS_URI`            | —           | JWKS URI, auto-discovered if omitted (`--oauth-jwks-uri`)                      |
| `OAUTH_CLOCK_TOLERANCE`     | `30`        | Clock tolerance in seconds (`--oauth-clock-tolerance`)                         |
| `MCP_ENABLE_HSTS`           | `false`     | Enable HSTS header (`--enable-hsts`)                                           |
| `NO_AUTH_ENFORCEMENT`       | `false`     | Explicitly bypass auth enforcement for HTTP (`--no-auth-enforcement`)          |
| `MCP_ALLOW_INSECURE_NON_LOOPBACK` | `false` | Dev-only opt-in for unauthenticated non-loopback HTTP binds (e.g., `0.0.0.0`) |
| `MCP_ALLOW_UNAUTHENTICATED_METRICS` | `false` | Opt-in required to bind unauthenticated stdio `/metrics` listener to non-loopback hosts |
| `ALLOWED_IO_ROOTS`          | —           | JSON array or comma-separated list of absolute paths allowed for IO operations |
| `LOG_LEVEL`                 | `info`      | Log verbosity: `debug`, `info`, `notice`, `warning`, `error`, `critical`, `alert`, `emergency` |
| `METADATA_CACHE_TTL_MS`     | `30000`     | Schema cache TTL in ms (auto-invalidated on DDL)                               |
| `MCP_RATE_LIMIT_MAX`        | `100`       | Max requests/minute per IP (HTTP transport)                                    |
| `MCP_CODEMODE_RATE_LIMIT`   | `60`        | Max `sqlite_execute_code` executions per minute per client                     |
| `REDIS_URL`                 | —           | Redis connection URL for distributed HTTP & Code Mode rate limiting in production |
| `FORCE_IN_MEMORY_RATE_LIMIT`| `false`     | Explicitly allow in-memory HTTP & Code Mode rate limiting in production when `REDIS_URL` is unset |
| `ALLOWED_HOSTS`             | —           | Comma-separated additional Host headers allowed for HTTP & stdio `/metrics`    |
| `CSV_EXTENSION_PATH`        | —           | Path to CSV extension binary (native only)                                     |
| `SPATIALITE_PATH`           | —           | Path to SpatiaLite extension binary (native only)                              |
| `MCP_AUTH_TOKEN`            | —           | Static bearer token for HTTP `/mcp` & `/metrics` auth (keeps `/health` public) |
| `ALLOW_HTTP_JWKS`           | `false`     | Allow plain HTTP for non-loopback OAuth JWKS URIs (testing only)               |
| `ALLOW_HTTP_DISCOVERY`      | `false`     | Allow plain HTTP for non-loopback OAuth issuer discovery (testing only)        |
| `AUDIT_LOG`                 | —           | SQLite SystemDb path, or `stderr` for JSONL (`--audit-log`)                    |
| `AUDIT_REDACT`              | `true`      | Redact tool arguments from audit entries (`--audit-no-redact` to disable)      |
| `AUDIT_READS`               | `false`     | Also log read-scoped tool invocations (`--audit-reads`)                        |
| `AUDIT_BACKUP`              | `false`     | Enable pre-mutation DDL snapshots (`--audit-backup`)                           |
| `AUDIT_BACKUP_DATA`         | `false`     | Include sample data rows in snapshots (`--audit-backup-data`)                  |

### Streamable HTTP Transport

For remote access or web-based clients (pass `-e MCP_AUTH_TOKEN=...`, OAuth flags, or `--no-auth-enforcement` for local dev):

```bash
docker run --rm -p 3000:3000 \
  -e MCP_AUTH_TOKEN=replace-me \
  -e FORCE_IN_MEMORY_RATE_LIMIT=true \
  -v ./data:/app/data \
  writenotenow/db-mcp:latest \
  --transport http --port 3000 --server-host 0.0.0.0 --sqlite-native /app/data/database.db --allowed-io-roots /app/data
```

> **Important:** Use `--server-host 0.0.0.0` to bind to all interfaces. Without this, the server may only listen on `localhost` inside the container. Add `--stateless` for serverless deployments (disables `GET /mcp` notification streams and session management). Pass `-e REDIS_URL=...` instead of `FORCE_IN_MEMORY_RATE_LIMIT=true` for distributed multi-instance production (including production stdio Code Mode containers).

**Endpoints:**

| Endpoint       | Description                                       | Mode     |
| -------------- | ------------------------------------------------- | -------- |
| `POST /mcp`    | JSON-RPC requests (initialize, tools/call, etc.)  | Both     |
| `GET /mcp`     | SSE stream for server-to-client notifications     | Stateful |
| `DELETE /mcp`  | Session termination                               | Stateful |
| `GET /metrics` | Prometheus metrics (`--metrics-export prometheus`)| Both     |
| `GET /health`  | Health check (always public)                      | Both     |
| `GET /`        | Server info and available endpoints               | Both     |

**Security:** 7 security headers, server timeouts (slowloris protection), rate limiting (100/min, 429 + Retry-After), CORS deny-all default (programmatic `corsOrigins` in `HttpTransportConfig`), trust proxy (programmatic `trustedProxyIps`), body size limit (programmatic `maxBodyBytes`, default 1MB), opt-in HSTS, session ownership binding, 30m idle / 24h TTL session caps.

### 🔐 Authentication

Full OAuth 2.1 with RFC 9728/8414 compliance:

```bash
docker run --rm -p 3000:3000 \
  -e FORCE_IN_MEMORY_RATE_LIMIT=true \
  -v ./data:/app/data \
  writenotenow/db-mcp:latest \
  --transport http --port 3000 --server-host 0.0.0.0 \
  --oauth-enabled --oauth-issuer https://auth.example.com/realms/db-mcp --oauth-audience db-mcp-server \
  --sqlite-native /app/data/database.db \
  --allowed-io-roots /app/data
```

**Scopes:** `full`, `read`, `write`, `admin`. See [Keycloak Example](https://github.com/neverinfamous/db-mcp/blob/main/config/db-mcp.keycloak.example.json) for provider configuration.

> **Audit identity:** When OAuth is enabled with audit logging (`--audit-log`), write/admin audit entries capture the authenticated user (`claims.sub`) and granted scopes.

## 🔐 Encryption at Rest (Native Only)

db-mcp supports transparent database encryption using SQLCipher via the `--encryption-key` CLI flag or `DB_ENCRYPTION_KEY` environment variable.

For passphrase and raw 256-bit hex key (`x'<64-hex>'`) formatting, plus dual-backend audit log rules, see [Encryption at Rest](https://github.com/neverinfamous/db-mcp#-encryption-at-rest-native-only) and the [Security Policy](https://github.com/neverinfamous/db-mcp/blob/main/SECURITY.md); for migration and key-rotation steps, see the [Database Encryption Wiki](https://github.com/neverinfamous/db-mcp/wiki/Database-Encryption).

## 📦 Image Details

| Platform                  | Features                                       |
| ------------------------- | ---------------------------------------------- |
| **AMD64** (x86_64)        | Full: 177 group / 188 MCP tools, native          |
| **ARM64** (Apple Silicon) | Full: 177 group / 188 MCP tools, native          |

Node.js 24 on Alpine Linux • Multi-stage build • Non-root user • better-sqlite3 native

**Available Tags:**

- `<version>` - Specific version (recommended for production)
- `latest` - Always the newest version
- `sha-<commit>` - Git commit pinned

## 📚 Documentation & Resources

- **[GitHub Wiki](https://github.com/neverinfamous/db-mcp/wiki)** — Complete documentation
- **[Build from Source](https://github.com/neverinfamous/db-mcp#-quick-start)** — Clone, build, and run locally
- **[Issues](https://github.com/neverinfamous/db-mcp/issues)** — Bug reports & feature requests

## 📄 License

MIT License - See [LICENSE](https://github.com/neverinfamous/db-mcp/blob/main/LICENSE)
