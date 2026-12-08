# 🔒 Security Policy

The db-mcp SQLite MCP server implements comprehensive security measures to protect your databases across stdio and Streamable HTTP transports.

## 🛡️ **Database Security**

### **Encryption at Rest (SQLCipher)**

- ✅ **SQLCipher Support** — The native backend (`better-sqlite3-multiple-ciphers`) optionally supports full database encryption.
- ✅ **Dynamic Loading** — Enabled by providing a `DB_ENCRYPTION_KEY` via environment variable or the `--encryption-key` CLI flag.
- ✅ **System Database Encryption** — When `DB_ENCRYPTION_KEY` is set via environment variable, the `SystemDb` (which contains audit logs and system metrics) is automatically encrypted using the same key to ensure sensitive queries do not leak through the audit trail. Passing `--encryption-key` alone encrypts only the target database.
- ⚠️ **Native-Only** — Encryption is exclusively available on the native backend. It cannot be used with WASM (`sql.js`).

### **SQL Injection Prevention**

**Identifier Sanitization** (`src/utils/identifiers.ts`)

- ✅ **Comprehensive coverage** — all table, column, and index names validated and quoted across every tool group (`core`, `schema`, `performance`, `monitoring`, `json`, `text`, `stats`, `vector`, `admin`, `transactions`, `geo`, `introspection`, `migration`)
- ✅ **SQLite identifier rules enforced** — start with letter/underscore, contain only alphanumerics and underscores
- ✅ **Length limits** enforced for compatibility and safety
- ✅ **Invalid identifiers** throw `InvalidIdentifierError`

Key functions:

- `sanitizeIdentifier(name)` — Validates and double-quotes an identifier (including `schema.table` qualification)
- `sanitizeTableName(table)` — Validates and double-quotes a table name
- `sanitizeColumnRef(column, table?)` — Handles column references with optional table qualifier
- `sanitizeIdentifiers(names[])` — Batch sanitization for column lists

**Parameterized Queries**

- ✅ **All user-provided values** use parameterized queries via `better-sqlite3` / `sql.js` bindings
- ✅ **Identifier sanitization** complements parameterized values — defense in depth

### **Native Extension Loading & `trusted_schema`**

- ✅ **Defense-in-depth `PRAGMA trusted_schema = OFF`**: Applied on every Native and WASM SQLite connection at startup (temporarily set to `ON` on Native connections only after `mod_spatialite` loads cleanly, as SpatiaLite triggers require it).
- ✅ **Extension paths**: The server relies on native extension loading for advanced capabilities (e.g., via `SPATIALITE_PATH` and `CSV_EXTENSION_PATH`). On Windows, bare relative DLL names are omitted to prevent CWD DLL search-order hijacking, and env paths are validated as absolute non-UNC existing files.
- ✅ Ensure extension paths map only to trusted directories containing verified libraries to prevent arbitrary code execution via malicious `.so`/`.dll`/`.dylib` files.

### **Structured Error Handling**

Every tool returns structured error responses — never raw exceptions or internal details:

```json
{
  "success": false,
  "error": "Descriptive message with context",
  "code": "MODULE_ERROR_CODE",
  "category": "validation",
  "suggestion": "Actionable remediation hint",
  "recoverable": true
}
```

Error codes use canonical uppercase identifiers (module-prefixed such as `DB_CONNECT_FAILED` and `AUTH_TOKEN_INVALID`, or refined domain codes such as `TABLE_NOT_FOUND`). Internal stack traces are logged server-side but never exposed to clients.

## 🔐 **Input Validation**

- ✅ **Zod schemas** — all tool inputs validated at tool boundaries before database operations
- ✅ **Parameterized queries** used throughout — never string interpolation
- ✅ **Identifier sanitization** — table, column, schema, and index names validated against injection
- ✅ **WHERE clause validation** — Core and stats tools accept structured `WhereCondition[]` arrays (`conditions`) and also sanitize legacy string `whereClause` inputs via `sanitizeWhereClause()` and `DANGEROUS_PATTERNS` (rejecting `UNION SELECT`, stacked queries, comment injection, subqueries `(SELECT ...`, `ATTACH DATABASE`, `load_extension`, `PRAGMA`, file I/O functions, FTS tokenizer abuse, hex string literals, `GLOB`, and `RANDOMBLOB`/`ZEROBLOB` memory allocation DoS after Unicode NFC normalization and full-width Latin U+FF01–U+FF5E to ASCII mapping to prevent homoglyph-based blocklist bypasses, CWE-20). Raw query tools (`sqlite_read_query` / `sqlite_write_query`) validate SQL structure via `validateQuery()`, blocking stacked statements, disallowed PRAGMAs, and `UNSAFE_FUNCTIONS`.
- ✅ **JSON path validation** — all JSON path parameters (e.g., `$.key[0].subkey`) are validated against a strict allowlist (summarized as `^\$(\.\w+|\[\d+\]|\[#\]|\[\*\])*$`; also permitting quoted/hyphenated/Unicode keys and `[#-N]` indexing) before SQL interpolation, preventing injection via malicious path values. See `VALID_JSON_PATH_PATTERN` in `src/utils/validate-json-path.ts`
- ✅ **Aggregate function validation** — SQL aggregate functions (`COUNT`, `SUM`, `AVG`, `MIN`, `MAX`, `GROUP_CONCAT`, `TOTAL`) are validated against a strict whitelist with column name sanitization, preventing arbitrary SQL execution via `aggregateFunction` parameters
- ✅ **Path Traversal Prevention** — database exports, backups, dumps, and CSV imports enforce strict path boundaries preventing arbitrary file reads/writes (e.g. `sqlite_dump`, `sqlite_backup`, `sqlite_create_csv_table`). `getUnsafeWin32PathReason()` rejects Win32 device paths, UNC paths, alternate data streams, reserved Win32 device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1..9`, `LPT1..9`), and percent-encoded separator/traversal smuggling (`%2e%2e`, `%2f`, `%5c`, `%00`), paired with symlink-aware `resolveRealpath` validation (`assertSafeIoPath`, `validateSameDirPath`). To prevent ambient filesystem authority, configuring `ALLOWED_IO_ROOTS` is a **hard requirement** when starting HTTP transport (stdio defaults to empty / disabled). _Note: In-memory databases (`:memory:`) disallow filesystem operations when `ALLOWED_IO_ROOTS` is unset and are confined to `ALLOWED_IO_ROOTS` when configured._
- ✅ **Prompt Injection & Cycle Defense** — `sanitizePromptInjection()` escapes LLM control and fence tags (`<database_output>`, `<untrusted_remote_content>`, `<system>`, etc.), redacts external links, and bounds recursion with a `WeakSet` cycle detector and max depth (`64`).
- ✅ **DDL Validation** — Migration tools (`sqlite_migration_apply`, `sqlite_migration_rollback`) use `validateMigrationSql` and backup restore (`sqlite_restore`, `sqlite_audit_restore_backup`) uses `validateDdl` to strictly prevent unauthorized DDL commands (`ATTACH`, `DETACH`, `PRAGMA`, `LOAD_EXTENSION`), `TEMP` shadowing, CTAS/subqueries, generated columns, expression indexes, and `UNSAFE_FUNCTIONS`.
- ✅ **JWT claims sanitization** — prototype-polluting keys (`__proto__`, `constructor`, `prototype`) are filtered from OAuth token payloads before spreading into claims objects, and valid finite `exp` claims are required on all access tokens.

## 🧪 **Code Mode Sandbox Security**

Code Mode executes user-provided JavaScript inside a **process-level `isolated-vm` V8 isolate**, providing strict memory separation and secure C++ execution boundaries. The previous insecure `node:vm` and `worker_threads` architectures have been entirely replaced to mitigate prototype pollution and execution escapes.

### **Sandbox Restrictions**

- ✅ **Strict Memory Separation** — `isolated-vm` enforces true, native V8 isolates. The executing code has absolutely no memory access to the host Node.js environment, `worker_threads`, or shared `vm` namespaces.
- ✅ **Blocked globals** — `require`, `process`, `module`, `exports`, `setTimeout`, `setInterval`, `setImmediate`, `Proxy` are strictly undefined (`global` and `globalThis` are blocked by AST & static pattern validation prior to execution).
- ✅ **Blocked patterns** — 31 static regex rules reject code containing `require()`, `import()`, `eval()`, `Function()`, `__proto__`, `constructor.constructor`, `Reflect.*`, `Symbol.*`, `new Proxy()`, `fetch()`, `WebSocket`, `Object.getPrototypeOf`, `Object.defineProperty`, and filesystem/network/child_process references. Code comments (`/* ... */` and `//`) are stripped, and `\u` / `\x` escapes are explicitly blocked prior to validation to prevent pattern evasion.
- ✅ **RPC boundary enforcement** — Host-side API capabilities (e.g. `sqlite.*` tools) are explicitly bridged into the isolate via private lexical-closure C++ `Reference` instances (`evalClosureSync`), leaving zero host `Reference` handles exposed on `globalThis`. The isolate cannot bridge out to host functions arbitrarily.
- ✅ **Multi-layer Readonly & Scope Guards** — In `readonly: true` mode (and `readOnly` / `read_only` fail-safe aliases, or when forced for `read`-scoped OAuth clients), every write tool, shorthand `METHOD_ALIASES` entry, and top-level binding is wrapped with post-normalization + Dual-Schema Zod readonly guards and backed by a fail-closed reference sweep plus an `AsyncLocalStorage` adapter-level readonly barrier across both Native and WASM backends. Scope-restricted groups/methods return structured `INSUFFICIENT_SCOPE` authorization errors instead of undefined property exceptions.
- ✅ **Execution timeout** — 30s hard limit (configurable), enforced strictly by the isolate engine.
- ✅ **Input limits** — 50KB code input, 10MB result output, 50 host RPC calls per execution (`MAX_RPC_CALLS`).
- ✅ **Rate limiting** — 60 executions per minute per client for Code Mode (configurable via `MCP_CODEMODE_RATE_LIMIT`, backed by Redis in production or an LRU-bounded map capped at 10,000 active clients).
- ✅ **Sandbox pooling** — Isolate instances are managed via a bounded pool (`maxInstances: 10`, `minInstances: 2`, max 2 idle instances retained) to prevent memory exhaustion and host starvation during concurrency bursts.
- ✅ **Audit logging & DDL snapshots** — every Code Mode execution and inner write/admin tool call is audited via `AuditInterceptor` (including `BackupManager` pre-mutation DDL snapshots before destructive operations), with code previews truncated to 200 chars and credential patterns redacted.
- ✅ **Forensic traceability** — each isolate script execution uses a unique `code-mode-<UUID>.js` filename for distinguishable stack traces.
- ✅ **Tiered OAuth Scope Enforcement** — When OAuth is enabled, `read`-scoped tokens are automatically forced into `readonly: true` mode and restricted to `read`-scoped tools; `write`-scoped tokens can run read/write tools (with `admin` tools stubbed to return `INSUFFICIENT_SCOPE`); `admin`/`full` tokens have full Code Mode access.

> **⚠️ Threat Model:** Code Mode is designed for use by **trusted AI agents**, not for executing arbitrary untrusted code from end users. While `isolated-vm` provides robust security against context escapes, this server still runs the isolation within the main Node.js process space.
>
> **For untrusted input deployments:** Use infrastructure-level sandboxing:
>
> 1. Run the container with `--cap-drop=ALL --security-opt=no-new-privileges` to limit post-compromise capabilities.
> 2. Apply Docker resource limits (`--memory`, `--cpus`) and read-only filesystem (`--read-only`) where possible.

## 🌐 **HTTP Transport Security**

When running in HTTP mode (`--transport http`), the following security measures apply:

### **Security Headers & Protections**

- ✅ **DNS Rebinding Protection** — `setupHostValidation()` validates raw `Host` headers (rejecting missing headers or `@/?#\`) and `ALLOWED_HOSTS` / loopback hostnames
- ✅ **X-Powered-By** header suppression — prevents framework version fingerprinting
- ✅ **X-Content-Type-Options: nosniff** — prevents MIME sniffing
- ✅ **X-Frame-Options: DENY** — prevents clickjacking
- ✅ **Content-Security-Policy: default-src 'none'; frame-ancestors 'none'** — prevents XSS and framing
- ✅ **Cache-Control: no-store, no-cache, must-revalidate** — prevents caching of sensitive data
- ✅ **Referrer-Policy: no-referrer** — prevents referrer leakage
- ✅ **Permissions-Policy: camera=(), microphone=(), geolocation=()** — restricts browser APIs
- ✅ **X-Permitted-Cross-Domain-Policies: none** — restricts cross-domain Flash/Acrobat policy loading

### **HSTS Support**

- ✅ **Strict-Transport-Security** header for HTTPS deployments
- ✅ Enable via `--enable-hsts`, `MCP_ENABLE_HSTS=true`, or `enableHSTS: true` configuration

### **CORS Configuration**

- ✅ **Deny-all by default** — `corsOrigins` (`HttpTransportConfig` programmatic option) defaults to `[]` (no origins allowed). Must be explicitly configured for cross-origin access.
- ✅ **Origin whitelist** with `Vary: Origin` header for caching
- ✅ **Wildcard subdomain matching** — `matchesCorsOrigin()` parses `new URL(origin)` strictly by hostname so patterns like `*.example.com` cannot be spoofed via paths or query strings
- ✅ **Optional credentials support** — set automatically for explicit (non-wildcard) origins
- ✅ **MCP-specific headers** allowed (`mcp-session-id`, `mcp-protocol-version`)

### **Rate Limiting & Timeouts**

- ✅ **Built-in Rate Limiting** — 100 requests/minute per IP
- ✅ **Health & Metrics Rate-Limit Bypass** — `/health` and `/metrics` bypass rate limits to ensure reliable load balancer checks and Prometheus scraping. Unauthenticated `/health` requests receive only minimal data (`{ status, timestamp }`) to prevent information disclosure, while `/metrics` still enforces authentication and `read` scope.
- ✅ **Returns 429 Too Many Requests** with proper `Retry-After` headers when limits are exceeded
- ✅ **Slowloris DoS Protection** — fixed HTTP & stdio `/metrics` read/keep-alive timeouts (`120s` request, `65s` keep-alive, `66s` headers)

> **⚠️ Reverse Proxy Note:** When `trustedProxyIps` (`HttpTransportConfig` programmatic option) is enabled, rate limiting uses the rightmost `X-Forwarded-For` IPs (up to the trusted proxy count). **Only configure `trustedProxyIps` when deploying behind a trusted reverse proxy** (e.g., nginx, Cloudflare Tunnel) that securely appends to the `X-Forwarded-For` header. Without a trusted proxy, clients can spoof this header to bypass rate limits. When `trustedProxyIps` is unconfigured (the default), `req.socket.remoteAddress` is used directly and behind a proxy all requests share the same source IP — apply rate limiting at the proxy layer instead.

> **⚠️ Multi-Instance Deployments:** When `NODE_ENV=production`, both HTTP transport and Code Mode require `REDIS_URL` for distributed rate limiting and fail closed at startup if it is omitted (unless `FORCE_IN_MEMORY_RATE_LIMIT=true` is explicitly set). Configure `REDIS_URL` (`redis://...` or `rediss://...`) to enable the built-in Redis rate-limit store automatically across instances.

### **Session Management**

- ✅ **UUID session IDs** — cryptographically random session identifiers via `crypto.randomUUID()`
- ✅ **Session ownership binding & per-principal cap** — each session is bound to the authenticated subject (`req.auth.sub`) at creation with `MAX_SESSIONS_PER_PRINCIPAL = 50`. Every subsequent POST, GET (SSE notification stream), and DELETE request verifies that the requester's identity matches the session owner, preventing cross-client session hijack and session starvation (CWE-284, CWE-639)
- ✅ **Graceful degradation** — when auth is disabled (stdio transport, local dev), session ownership is not enforced (owner is `undefined`)

### **Session Timeout Enforcement**

- ✅ **Idle timeout** — Sessions inactive for 30 minutes are automatically expired and cleaned up via a 1-minute sweep interval.
- ✅ **Absolute TTL** — Sessions have a hard 24-hour maximum lifetime regardless of activity, forcing periodic re-authentication.
- ✅ **In-flight protection** — Sessions with active requests are skipped by the sweep timer to prevent mid-request disconnection.

> **⚠️ In-Memory Sessions:** Session state (including ownership binding and timeout tracking) is stored in-memory. Server restarts clear all sessions, forcing clients to re-establish. In multi-instance deployments, sessions are not shared across instances — use sticky sessions at the load balancer or implement a shared session store for production clusters.

### **Filesystem Hard Gate**

- ✅ **`ALLOWED_IO_ROOTS` Requirement** — To prevent ambient filesystem authority in remote deployments, the HTTP transport will **refuse to start** unless `ALLOWED_IO_ROOTS` (via env var or CLI flag) is explicitly configured. This ensures administrators explicitly define exactly which directory paths the server is authorized to interact with.

### **Request Size Limits**

- ✅ **Configurable body limit** via programmatic `maxBodyBytes` (`HttpTransportConfig`, default: 1 MB) — prevents memory exhaustion DoS

## 🔑 **Authentication (OAuth 2.1)**

Full OAuth 2.1 for production multi-tenant deployments:

- ✅ **RFC 9728** Protected Resource Metadata (`/.well-known/oauth-protected-resource`)
- ✅ **RFC 8414** Authorization Server Discovery with caching
- ✅ **SSRF-guarded JWKS & Discovery fetch** — `assertSafeRemoteUrl()` / `createSsrfSafeFetch()` enforce HTTPS (with explicit local dev exceptions), resolve DNS IPs to block private/loopback/link-local/CGNAT/ULA ranges, disable redirects (`redirect: "error"`), and cap remote responses at 1 MB
- ✅ **JWT validation** with JWKS support (TTL: 1 hour, configurable), mandatory finite `exp` claim verification, and explicit `GET`/`HEAD` scoping on public bypass paths in Express auth middleware
- ✅ **SQLite-specific scopes**: `read`, `write`, `admin`, `full`
- ✅ **Per-tool scope enforcement** via `AsyncLocalStorage` context threading
- ✅ **Resource and Prompt authorization** — Scope enforcement middleware covers `resources/read` and `prompts/get`, requiring `admin` scope for audit resources and `read` scope for others
- ✅ **Fail-closed scope default** — unknown or unmapped tools default to `admin` scope, preventing accidental privilege escalation when new tools are added
- ✅ **Dynamic scope registration & static fallbacks** — Per-tool `requiredScopes` register dynamically into `toolScopeMap` during adapter/server startup (`registerToolScopes()` / `registerToolScope()`), while `READ_SCOPE_GROUPS`/`WRITE_SCOPE_GROUPS`/`ADMIN_SCOPE_GROUPS` and group-level `ADMIN_TOOLS` derive from `TOOL_GROUP_SCOPES` × `TOOL_GROUPS` alongside static `READ_ONLY_TOOLS`, `WRITE_TOOLS`, and supplemental `ADMIN_TOOLS` fallback sets
- ✅ **Generic error responses** — token validation errors return generic `"Token validation failed"` messages to clients, preventing leakage of internal auth infrastructure URLs (e.g., JWKS endpoint addresses). Detailed errors are logged server-side only
- ✅ **WWW-Authenticate sanitization** — `error_description` attributes in `WWW-Authenticate` headers are sanitized (quotes stripped, truncated to 200 chars) to prevent header injection (CWE-113) and information disclosure (CWE-209)

> **⚠️ HTTP Auth & Scope Enforcement:** The HTTP transport fails closed (`AUTH_REQUIRED`) unless `--oauth-enabled`, `MCP_AUTH_TOKEN`, or `--no-auth-enforcement` is explicitly configured. Enabling `--no-auth-enforcement` grants unrestricted access, while `MCP_AUTH_TOKEN` enforces static bearer authentication with `["admin"]` scope (no per-tool OAuth scope granularity). Always enable OAuth for production multi-client HTTP deployments.

## 🐳 **Docker Security**

### **Non-Root User**

- ✅ **Dedicated user**: `appuser` (UID 1001) with minimal privileges
- ✅ **Restricted group**: `appgroup` (GID 1001)
- ✅ **Restricted data directory**: `700` permissions

### **Container Hardening**

- ✅ **Minimal base image**: `node:24-alpine`
- ✅ **Multi-stage build**: Build dependencies not in production image
- ✅ **Production pruning**: `pnpm prune --prod` after build
- ✅ **Health check**: Built-in `HEALTHCHECK` instruction (transport-aware for HTTP/stdio)
- ✅ **Process isolation** from host system

### **Dependency Patching**

The Dockerfile strips `npm`, `pnpm`, and `node_modules/protobufjs/cli` from the runtime image, while `package.json` `overrides`/`resolutions` pin transitive dependency versions for `pnpm audit` and Docker Scout compliance:

- ✅ `diff@9.0.0` — GHSA-73rr-hh4g-fpgx
- ✅ `@isaacs/brace-expansion@5.0.1` — CVE-2026-25547
- ✅ `tar@7.5.22` — CVE-2026-23950, CVE-2026-24842, CVE-2026-26960
- ✅ `minimatch@>=11.0.10` — CVE-2026-26996
- ✅ `brace-expansion@5.0.12` — CVE-2026-45149, CVE-2026-33750
- ✅ Additional `package.json` `resolutions` / `overrides` pins for `esbuild`, `qs`, `js-yaml`, `hono`, `fast-uri`, `proxy-addr`, `ip-address`, `@vitest/mocker`, and `vite`

The `dockerfile-patch-drift.yml` CI workflow runs daily to detect when patches become stale (bundled versions catch up), covering both Dockerfile patches and package.json overrides.

### **Volume Mounting Security**

```bash
# Secure volume mounting
docker run -v ./data:/app/data:rw,noexec,nosuid,nodev writenotenow/db-mcp:latest
```

### **Resource Limits**

```bash
# Apply resource limits
docker run --memory=1g --cpus=1 writenotenow/db-mcp:latest
```

## 🔐 **Logging Security**

### **Audit Subsystem**

- ✅ **Structured Audit Trails** — persisted to the `SystemDb` SQLite database (`audit_logs` table) or streamed as JSONL to `stderr`, capturing mutations, Code Mode executions, and system events
- ✅ **Session Token Estimates** — robust burn-rate tracking appended to log entries
- ✅ **Pre-Mutation Snapshots** — interceptor captures table states before destructive administration operations

### **Credential Redaction**

- ✅ **Sensitive fields automatically redacted** in logs: `password`, `secret`, `token`, `apikey`, `issuer`, `audience`, `jwksUri`, `credentials`, etc.
- ✅ **Recursive sanitization** for nested objects
- ✅ **Streamable HTTP log redaction** — HTTP transport logs only request metadata/session ID at debug level, never serialized message content (prevents bypassing logger redaction via raw JSON payloads)
- ✅ **Code preview redaction** — Code Mode audit log applies credential pattern matching (`sk-`, `Bearer`, `token=`, `password=`, `secret=`, `apikey=`, `api_key=`) to code previews before logging, preventing embedded secrets from leaking to server logs

### **Log Injection Prevention**

- ✅ **Control character sanitization** — log messages replace ASCII `0x00–0x1F`, `0x7F–0x9F`, and Unicode line separators (`\u2028`/`\u2029`) with spaces, while stack traces normalize `\r`/`\n` to ` → ` and strip remaining control bytes except tab (`0x09`)
- ✅ **Prevents log forging** and escape sequence attacks

## 🔄 **CI/CD Security**

- ✅ **CodeQL analysis** — automated static analysis on push/PR
- ✅ **pnpm audit** — dependency vulnerability checking (audit-level: moderate)
- ✅ **Secrets scanning** — dedicated workflow on push and PR (defense-in-depth for direct pushes to main)
- ✅ **Lockfile integrity** — SHA-256 hash and `git diff --exit-code` verification before `pnpm install --frozen-lockfile` to detect post-checkout tampering
- ✅ **Patch drift detection** — daily CI workflow validates `package.json` dependency overrides against upstream versions and confirms Dockerfile npm/pnpm removal
- ✅ **Dependabot Action Updates** — proactive weekly `.github/dependabot.yml` policy monitors and updates GitHub Action versions.
- ✅ **Credential Isolation** — CI workflows strictly pass credentials (`DOCKER_USERNAME`, `DOCKER_TOKEN`, `NPM_TOKEN`) via environment variables rather than command-line arguments to prevent leakage into intermediate shell evaluations or process listings.
- ✅ **E2E transport parity** — Playwright suite validates Streamable HTTP security behavior
- ✅ **Bundled Agent Skills (`skills/`)** — The npm package and Docker image ship an explicit `package.json` `files` whitelist (`sqlite`, `opentelemetry`, `datadog`, and `skills/README.md`) served read-only over SEP-2640 (`skills/list`, `skills/get`, `skill://` reads). The server never executes skill scripts. Over HTTP and in `applyScopePatches`, skill requests require authentication and `read` scope under OAuth; `tests/bundled-skills.test.ts` enforces zero load warnings, the whitelist, and machine-local-path hygiene.
- ✅ **Artifact Exposure Limits** — sensitive workflow artifacts are explicitly purged after 24 hours

## 🚨 **Security Best Practices**

### **For Users**

1. **Never commit database credentials** to version control — use environment variables
2. **Use OAuth 2.1 authentication** for HTTP transport in production — never expose HTTP transport without OAuth
3. **Restrict database user permissions** to minimum required
4. **Restrict filesystem access** to only the required database directory
5. **Enable HSTS** when running over HTTPS (`--enable-hsts`)
6. **Configure CORS origins explicitly** — avoid wildcards
7. **Use resource limits** — apply Docker `--memory` and `--cpus` limits
8. **Apply rate limiting at the proxy layer** when deploying behind a reverse proxy
9. **For WAL mode performance**, consider enabling `PRAGMA journal_mode=WAL;` in your initialization script.
10. **Consider SHA-pinning** critical GitHub Actions in CI workflows for supply-chain defense-in-depth

### **For Developers**

1. **Parameterized queries only** — never interpolate user input into SQL strings
2. **Zod validation** — all tool inputs validated via schemas at tool boundaries
3. **No secrets in code** — use environment variables (`.env` files are gitignored)
4. **Typed error classes** — descriptive messages with context; don't expose internals
5. **Regular updates** — keep Node.js and pnpm dependencies updated
6. **Security scanning** — regularly scan Docker images for vulnerabilities

## 📋 **Security Checklist**

- [x] Parameterized SQL queries throughout
- [x] Identifier sanitization (table, column, schema, index names)
- [x] WHERE clause validation with subquery detection
- [x] WHERE clause Unicode NFC normalization + full-width→ASCII mapping (homoglyph bypass prevention)
- [x] Input validation via Zod schemas
- [x] Strict DDL validation with boundary regexes
- [x] Global comment/literal-stripped lexing and regex pre-validation rejecting blocked/mutating PRAGMAs (with multi-line comment stripping evasion protection)
- [x] Strict escaping for DDL identifiers (foreign keys, check constraints)
- [x] JWT claims sanitization (prototype pollution and missing `exp` prevention)
- [x] Code Mode sandbox isolation (`isolated-vm` native V8 isolate with `"use strict";`, `Object.create(null)` namespaces, and C++ memory boundary)
- [x] Code Mode AST & lexer-aware comment stripping validation (blocking `eval`, `Function`, `global`, `globalThis`, `.constructor`, `.__proto__`, and `with`)
- [x] Code Mode private closure `Reference` bridging (zero host references exposed on `globalThis`)
- [x] Code Mode blocked patterns (31 static regex rules + Unicode escape blocking)
- [x] Code Mode `Proxy` constructor nullified in sandbox context after `sqlite.*` initialization
- [x] Code Mode RPC allowlist & tiered OAuth scope validation (host-side method authorization)
- [x] Code Mode multi-layer readonly guards (canonical + `METHOD_ALIASES` + `readOnly`/`read_only` aliases + post-normalization hybrid guards + `AsyncLocalStorage` adapter barrier)
- [x] Code Mode execution timeout (30s hard limit)
- [x] Code Mode RPC bridge quota enforcement (50 calls/execution)
- [x] Code Mode source length limit (`maxCodeLength` = 50 KB rejected before isolate execution) and text regex VM timeouts / 10,000-row chunked batch processing
- [x] Code Mode rate limiting (60 executions/min, enforced prior to code AST validation)
- [x] LRU eviction algorithm for rate-limit map to prevent starvation DoS
- [x] Code Mode result size limit (10 MB `maxResultSize` cap)
- [x] Code Mode audit logging
- [x] HTTP body size limit (configurable, default 1 MB)
- [x] CORS deny-all by default (explicit origin configuration required; strict `URL.hostname` wildcard parsing)
- [x] Rate limiting (100 req/min per IP)
- [x] Slowloris DoS timeouts (`120s` request, `65s` keep-alive, `66s` headers)
- [x] DNS rebinding protection via strict `Host` header validation (`setupHostValidation`)
- [x] Security headers (CSP, X-Content-Type-Options, X-Frame-Options, Cache-Control, Referrer-Policy, Permissions-Policy, X-Permitted-Cross-Domain-Policies)
- [x] HSTS (opt-in)
- [x] OAuth 2.1 with JWT/JWKS validation (RFC 9728, RFC 8414) + SSRF DNS/IP/redirect/size guards
- [x] Stateful HTTP session cap (`MAX_SESSIONS_PER_PRINCIPAL = 50`) + `GET`/`HEAD` scoping on public bypass paths
- [x] SQLite-specific scope enforcement (`read`, `write`, `admin`, `full`)
- [x] Fail-closed scope default (`admin`) for unknown tools
- [x] Per-tool scope enforcement via `AsyncLocalStorage` and protocol-layer `tools/list` filtering
- [x] Credential redaction in logs
- [x] Log injection prevention
- [x] Non-root Docker user
- [x] Multi-stage Docker build with production pruning
- [x] Transitive dependency CVE patching (Dockerfile + package.json overrides)
- [x] Patch drift detection (daily CI workflow)
- [x] Lockfile integrity verification (SHA-256 + git diff in CI)
- [x] CI/CD security pipeline (CodeQL, pnpm audit, secrets scanning on push+PR)
- [x] Artifact retention limited to 1 day for sensitive workflow outputs
- [x] Structured error responses (no internal details leaked)
- [x] Session ownership binding (session ID → auth subject verification)
- [x] Streamable HTTP log redaction (no raw request/tool payload content in debug transport logs)
- [x] Code preview credential redaction in audit logs
- [x] Recursive structural JSON credential redaction (deep-clone) in audit logs to prevent serialization corruption
- [x] WWW-Authenticate header sanitization (quote stripping, truncation)
- [x] Generic token validation error responses (no internal URL leakage)
- [x] Per-execution UUID filenames in `isolated-vm` for forensic traceability
- [x] Strict HTTPS JWKS enforcement in production (via ALLOW_HTTP_JWKS)
- [x] CI/CD pipeline Trivy SHA-pinning
- [x] SQL string literal credential redaction in audit logs
- [x] DSN/URI regex credential scrubbing in error formatters
- [x] Strict PRAGMA blocklist extended for DoS prevention (`locking_mode`, `mmap_size`)
- [x] Strict path boundary blocking for in-memory virtual paths (`:memory:`) when `ALLOWED_IO_ROOTS` is unset (confined to `ALLOWED_IO_ROOTS` when set)
- [x] Scope enforcement without implicit admin fallback
- [x] Strict JWT clockTolerance defaults (30 seconds)
- [x] CI/CD concurrent execution block safeguards
- [x] Unauthenticated HTTP transport implicitly fails closed without `--no-auth-enforcement` flag
- [x] Session ID format and length validation (36-character hex/hyphen UUID format and length) for stateful transport
- [x] Session idle timeout enforcement (30-minute default, 1-minute sweep)
- [x] Session absolute TTL enforcement (24-hour hard cap)
- [x] In-flight request protection during session expiry sweep
- [x] WebAssembly and SharedArrayBuffer blocked in Code Mode sandbox
- [x] File I/O functions (`WRITEFILE`, `READFILE`) blocked in restore tool
- [x] Obfuscated adapter ID mapping in built-in tools
- [x] Low entropy startup warning for single-tenant tokens
- [x] Comprehensive security documentation
- [x] DDL Validation blocklist for `ATTACH` / `DETACH` / `LOAD_EXTENSION` (CWE-89, CWE-22)
- [x] Code Mode recursive credential redaction for deeply nested array objects (CWE-200)
- [x] Tool annotations with exact allowlist enforcement for `openWorldHint=true` (filesystem-touching tools and `sqlite_execute_code`)

## 🔍 **Data Privacy**

### **Architecture Characteristics**

- ✅ **Full data ownership**: SQLite databases stay on your infrastructure
- ✅ **No telemetry**: No data sent to external telemetry endpoints
- ⚠️ **External Services**: If configured for HTTP transport with OAuth, communicates with authorization server discovery (JWKS) endpoints.

### **Context Security**

- ✅ **No sensitive data harvesting**: Doesn't harvest private keys or credentials
- ✅ **Schema and Data Secrecy**: The server operates strictly on the databases you configure. It does not phone home schemas, queries, or query results.

## 📜 **Compliance**

### **Data Protection**

**GDPR-friendly:**

- No telemetry collection
- No external data transmission of database records
- Controlled local or containerized storage
- User controls all data
- Easy database export/backup via built-in tools

**No PII collection:**

- No implicit collection of user identities
- No tracking
- No analytics

## ⛓️ **Supply Chain Security**

### **SHA-Pinned Images**

**Recommended (highest security):**

```bash
# Use SHA-256 digest for immutable reference
docker pull writenotenow/db-mcp@sha256:abc123...

# Find SHA digests at:
# https://hub.docker.com/r/writenotenow/db-mcp/tags
```

**Benefits:**

- Immutable image reference
- Protection against tag hijacking
- Reproducible deployments
- Supply chain verification

**Tag-based (convenience):**

```bash
docker pull writenotenow/db-mcp:latest
```

## 🚨 **Reporting Security Issues**

| Version | Supported |
| ------- | --------- |
| 6.x.x   | ✅        |
| 5.x.x   | ✅        |
| 4.x.x   | ✅        |
| 3.x.x   | ✅        |
| 2.x.x   | ✅        |
| 1.x.x   | ❌        |
| < 1.0   | ❌        |

If you discover a security vulnerability:

1. **Do not** open a public GitHub issue
2. **Email** security concerns to: **admin@adamic.tech**
3. **Include** detailed reproduction steps and potential impact
4. **Allow** reasonable time for a fix before public disclosure

### Response Timeline

- **Initial Response**: Within 48 hours
- **Status Update**: Within 7 days
- **Fix Timeline**: Depends on severity

We appreciate responsible disclosure and will acknowledge your contribution in our release notes (unless you prefer to remain anonymous).

## 🔄 **Security Updates**

- **Container updates**: Rebuild Docker images when base images are updated
- **Dependency updates**: Keep pnpm packages updated via `pnpm audit` and manual dependency upgrades
- **Database maintenance**: Run `ANALYZE` and `VACUUM` regularly for optimal performance
- **Security patches**: Apply host system security updates

The db-mcp SQLite MCP server is designed with **security-first principles** to protect your databases while maintaining excellent performance and full SQLite capability.
