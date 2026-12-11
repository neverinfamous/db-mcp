# Contributing to db-mcp

Thank you for your interest in contributing to db-mcp! This project is built by developers, for developers, and we welcome contributions that make the SQLite MCP experience better for everyone.

## 🚀 Quick Start

1. **Fork the repository** on GitHub
2. **Clone your fork** locally
3. **Create a feature branch** from `main`
4. **Make your changes** and test thoroughly
5. **Submit a pull request** with a clear description

## 🛠️ Development Setup

### Prerequisites

- **Node.js 24+** (see `engines` in `package.json`)
- **pnpm** (`corepack enable` or `npm install -g pnpm`)
- **Git** (for version control)
- **Docker** (optional, for container testing)

### Local Development

```bash
# Clone your fork
git clone https://github.com/YOUR_USERNAME/db-mcp.git
cd db-mcp

# Install dependencies
pnpm install

# Build TypeScript (native addon + tsup bundle + declaration types)
pnpm run build

# Run the test suite
pnpm test

# Run the full quality check
pnpm run check   # Runs ESLint + TypeScript strict-mode type checking
```

### Running the Server Locally

```bash
# Connect to a local SQLite instance via stdio
node dist/cli.js --transport stdio --sqlite-native ./data/test.db

### HTTP Server (requires an auth flag — use --no-auth-enforcement only for local dev)
node dist/cli.js --transport http --port 3000 --sqlite-native ./data/test.db --allowed-io-roots $(pwd)/data --no-auth-enforcement
```

> **Database path required.** The server requires a valid SQLite database path. For local testing, you can use a `.env` file or pass the string directly.

### Docker Development (Optional)

```bash
# Build the Docker image locally
docker build -f Dockerfile -t db-mcp-dev .

# Run with a connection string (FORCE_IN_MEMORY_RATE_LIMIT=true opts out of REDIS_URL for single-container Code Mode)
docker run --rm -i -e FORCE_IN_MEMORY_RATE_LIMIT=true db-mcp-dev --transport stdio --sqlite-native /app/data/test.db
```

## 📋 What We're Looking For

We especially welcome contributions in these areas:

### 🎯 High Priority

- **Bug fixes** and stability improvements
- **Performance improvements** (faster tool dispatch, reduced overhead, query/schema cache tuning)
- **New tools** that extend SQLite capabilities within existing groups
- **Better error messages** with actionable remediation hints

### 🔍 Medium Priority

- **Enhanced Code Mode** `isolated-vm` V8 isolate operations and sandbox capabilities
- **Additional SpatiaLite** advanced spatial/math tool coverage
- **New SQLite extensions integrations** (e.g., pgvector equivalent, full-text search improvements)
- **Documentation improvements** and Playwright end-to-end examples

### 💡 Future Features

- **New tool groups** for specialized SQLite workflows
- **Additional SQLite extension** integrations
- **Performance benchmarks** for new hot paths
- **IDE-specific integrations** beyond MCP

## 🧪 Testing Your Changes

### Automated Testing

```bash
# Run all tests
pnpm test

# Run tests with coverage
pnpm run test:coverage

# Run a specific test file
pnpm exec vitest run tests/your-test-file.test.ts

# Run benchmarks
pnpm run bench
```

### Quality Checks

```bash
# Lint + type check (required before submitting)
pnpm run check   # ESLint + TypeScript strict-mode

# Or individually
pnpm run lint        # ESLint only
pnpm run typecheck   # TypeScript strict-mode type checking
```

### End-to-End Tests

The Playwright E2E suite validates Streamable HTTP transport and MCP API parity:

```bash
pnpm run test:e2e
```

### Manual Testing with MCP Client

Add your local build to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "db-mcp-dev": {
      "command": "node",
      "args": [
        "path/to/your/db-mcp/dist/cli.js",
        "--transport",
        "stdio",
        "--sqlite-native",
        "./data/test.db"
      ]
    }
  }
}
```

### Docker Testing

```bash
# Build and run locally
docker build -f Dockerfile -t db-mcp-dev .
docker run --rm -i -e FORCE_IN_MEMORY_RATE_LIMIT=true db-mcp-dev --transport stdio --sqlite-native /app/data/test.db
```

## 📝 Coding Standards

### TypeScript Code Style

- **Strict mode** — `tsconfig.json` enforces strict TypeScript
- **ESLint** — Run `pnpm run lint` to check, `pnpm run lint:fix` to auto-fix (when available)
- **Type safety** — Avoid `any`; use proper types and Zod schemas
- **Modularity** — Keep files under ~500 lines; split into sub-modules when approaching the limit
- **Error handling** — Use structured `{success, error, code, category, suggestion, recoverable}` responses in tool handlers

### File Naming

All files and directories use **kebab-case** (lowercase with dashes):

- ✅ `database-adapter.ts`, `tool-filter.ts`, `server-instructions/`
- ❌ `DatabaseAdapter.ts`, `toolFilter.ts`

### Structured Error Handling

Every tool must return structured error responses — never raw exceptions:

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

Error logic should leverage the `DbMcpError` hierarchy (e.g., `ValidationError`, `QueryError`). Our Auto-refinement system automatically maps generic codes to specific ones (e.g., `QUERY_ERROR` → `TABLE_NOT_FOUND`) and populates suggestions. Catch at the handler boundary and return `formatHandlerError(error)` to ensure a highly-compliant JSON payload. Always propagate stack traces — don't swallow errors.

### Input Validation

- All parameters are validated via **Zod schemas** with explicit coercion controls (e.g., `z.preprocess(coerceNumber, z.number().optional())` instead of aggressive `z.coerce.number()`)
- Output schemas are strictly defined on adapter and server/audit tools to guarantee AI agents receive deterministic MCP output structures extending `ErrorFieldsMixin.shape` (`ErrorResponseFields`), with `openWorldHint: false` on database tools and `openWorldHint: true` on filesystem-touching tools and `sqlite_execute_code`
- Invalid inputs must return structured errors, automatically handled by `formatHandlerError()` without raw Zod validation messages
- SQL injection is prevented via **parameter binding** — never interpolate user input into SQL strings

### Logging

Use the centralized logger with structured payloads. Include: `module`, `operation`, `entityId`, `context`, and `stack` (for errors). Severity levels (RFC 5424): `emergency`, `alert`, `critical`, `error`, `warning`, `notice`, `info`, `debug`.

### Docker Considerations

- **Multi-stage builds** — Keep images lean
- **Security** — Run as non-root user, minimal privileges
- **Multi-platform** — Test on both amd64 and arm64 when possible
- **Documentation** — Update Docker guides if needed

## 🔧 Adding or Modifying Tools

db-mcp organizes tools into 14 groups covering: `core`, `json`, `text`, `stats`, `vector`, `admin`, `schema`, `transactions`, `geo`, `introspection`, `performance`, `monitoring`, `migration`, and `codemode`. When adding a new tool:

1. **Define the tool input and output schemas** using Zod in the appropriate group under `src/adapters/sqlite/schemas/` (Native-only `transactions` and `spatialite` input schemas live in `src/adapters/sqlite-native/tools/`)
2. **Implement the handler** in the corresponding adapter directory under `src/adapters/sqlite/tools/` (or `src/adapters/sqlite-native/tools/` for Native-only `transactions`, `spatialite/`, and `window/` tools)
3. **Add structured error handling** by letting the handler return `formatHandlerError()` when exceptions are caught
4. **Write meaningful Vitest tests** and update E2E spec files if making systemic changes
5. **Add the tool to the group's help resource** (the markdown file under `src/constants/server-instructions/markdown/*.md`, then run `pnpm run generate:instructions`)
6. **Regenerate the tool reference documentation** by running `pnpm run generate:docs` (updates `test-server/tool-reference.md`) and update the filtering constants in `src/filtering/tool-constants.ts`
7. **Verify OAuth Scope** — ensure the new tool aligns with its group's defined OAuth 2.1 scope (`read`, `write`, or `admin`)
8. **Document releases** — significant user-facing changes belong in git commit history (`feat`/`fix` scopes) and release notes under `releases/`

## 🐛 Bug Reports

When reporting bugs, please include:

1. **Environment details** (OS, Node.js version, pnpm version)
2. **Steps to reproduce** the issue
3. **Expected vs actual behavior**
4. **SQLite version** and relevant extensions enabled
5. **MCP client details** (Cursor version, Claude Desktop, configuration)
6. **Relevant logs** or error messages

Use our [Bug Report template](.github/ISSUE_TEMPLATE/bug_report.md) for consistency.

## 💡 Feature Requests

For new features, please provide:

1. **Use case description** — What problem does this solve?
2. **Proposed solution** — How should it work?
3. **Tool group fit** — Which group does this belong to, or does it need a new one?
4. **Alternatives considered** — What other approaches did you think about?
5. **Implementation notes** — Any technical considerations

Use our [Feature Request template](.github/ISSUE_TEMPLATE/feature_request.md).

## 🔄 Pull Request Process

### Before Submitting

- [ ] **Fork** the repository and create a feature branch
- [ ] **Test** your changes (`pnpm run check && pnpm test`)
- [ ] **Update documentation** if you changed APIs or behavior
- [ ] **Add examples** for new features
- [ ] **Document releases** in commit messages / release notes (`releases/`)
- [ ] **Check** that existing functionality still works

### PR Description Should Include

- **Summary** of changes made
- **Testing** performed (how did you verify it works?)
- **Breaking changes** (if any)
- **Related issues** (fixes #123)

### Review Process

1. **Automated checks** must pass (lint, typecheck, tests)
2. **Maintainer review** — we'll provide feedback
3. **Address feedback** — make requested changes
4. **Merge** — once approved, we'll merge your PR

### What CI Will Check

| Workflow             | What It Does                                                |
| -------------------- | ----------------------------------------------------------- |
| **Lint & Test**            | ESLint, TypeScript strict-mode, build, Vitest suite, `pnpm audit`, multi-arch Docker smoke test |
| **Dockerfile Patch Drift** | Validates `package.json` override drift and `Dockerfile` npm cleanup on Docker/dependency PRs |
| **CodeQL**           | Static analysis for security vulnerabilities                |
| **Secrets Scanning** | TruffleHog and Gitleaks secret detection                    |
| **Security Update**  | Trivy Docker container image vulnerability scan             |
| **E2E**              | Playwright end-to-end transport parity tests                |

All checks must pass before merge. Security steps **hard-fail on fixable issues** — this is intentional.

## 📄 Changelog

See **[`CHANGELOG.md`](CHANGELOG.md)** (which directs to git commit history and release notes under `releases/`). Use conventional commits (`feat`, `fix`, `docs`, `security`) so changes are captured cleanly.

## 🎯 Development Tips

### Working with MCP

- **Test with a real SQLite database** — behaviour varies across versions and extension states
- **Check tool responses** — Ensure JSON responses are well-formed
- **Output schemas** — All adapter and server/audit tools define Zod output schemas; error responses must pass validation
- **Dual-schema pattern** — Relaxed schemas for SDK validation, strict schemas inside handlers

### Architecture Overview

```
src/
├── adapters/       # SQLite queries, handlers, Zod schemas, prompts, and resources
├── audit/          # SQLite SystemDb / stderr JSONL audit trail with session token estimates, pre-mutation snapshots, interceptor
├── auth/           # Transport-agnostic OAuth 2.1, scopes, RFC 6750 enforcement
├── cli/            # CLI commands (start, init, doctor, auth, config), env & config loaders
├── cli.ts          # CLI binary entrypoint
├── codemode/       # Sandboxed JavaScript execution (Code Mode — isolated-vm V8 Isolate)
├── constants/      # Help content generation and dynamic server instructions
├── filtering/      # Tool filter parsing, group resolution
├── observability/  # Prometheus metrics & SystemDb historical telemetry
├── server/         # MCP server setup, handler registration
├── transports/     # Streamable HTTP transport (stdio lives in server/transports.ts)
├── types/          # Core TypeScript types (errors, schema, mcp, oauth)
├── utils/          # Logging, sanitization, validation, errors helpers
├── version.ts      # Centralized version constant (reads package.json)
└── index.ts        # Public API exports
```

### Available Scripts

| Script                   | Purpose                                                          |
| ------------------------ | ---------------------------------------------------------------- |
| `pnpm run build`         | Production build (`build:native`, `tsup` bundle, `tsgo` types)   |
| `pnpm run dev`           | Watch mode (`tsx watch src/index.ts`)                          |
| `pnpm run check`         | **Quality gate** — lint + typecheck (run before PRs)             |
| `pnpm run lint`          | ESLint only                                                      |
| `pnpm run typecheck`     | TypeScript strict-mode type checking                             |
| `pnpm test`              | Run all unit tests (Vitest)                                      |
| `pnpm run test:coverage` | Tests with V8 coverage report                                    |
| `pnpm run test:e2e`      | Playwright end-to-end tests (Streamable HTTP transport)          |
| `pnpm run bench`         | Performance benchmarks (tinybench via Vitest)                    |
| `pnpm run bench:verbose` | Benchmarks with detailed timings                                 |

### Benchmarks

If your change touches a hot path (tool dispatch, schema parsing, auth, Code Mode, database operations), run benchmarks to verify you haven't introduced a regression:

```bash
pnpm run bench
```

## 🔐 Security

If you discover a security vulnerability, **do not** open a public issue. Please follow our [Security Policy](SECURITY.md) and report it to **admin@adamic.tech**.

When contributing code, follow these security practices:

- **Parameter binding** for all SQL — never string interpolation
- **Input validation** via Zod schemas at tool boundaries
- **No secrets in code** — use environment variables (`.env` files are gitignored)
- **Typed error classes** with descriptive messages — don't expose internal details to end users
- **Transport Security** — preserve DNS rebinding protection and Slowloris DoS timeouts in HTTP layers

## 🤝 Community

- **Be respectful** — Follow our [Code of Conduct](CODE_OF_CONDUCT.md)
- **Ask questions** — Use GitHub Issues for discussion
- **Share ideas** — Feature requests and feedback welcome
- **Help others** — Answer questions and review PRs

## 📞 Getting Help

- **GitHub Issues** — Bug reports and feature requests
- **Documentation** — Check [README.md](README.md), [Wiki](https://github.com/neverinfamous/db-mcp/wiki), and Docker guides first
- **Email** — **admin@adamic.tech**

## 🏆 Recognition

Contributors are recognized in:

- **Release notes** — Major contributions highlighted
- **Git history** — Your commits are permanent record

Thank you for helping make db-mcp better for the developer community! 🚀
