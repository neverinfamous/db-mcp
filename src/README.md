# Source Code (`src/`)

This directory contains the primary TypeScript source code for the `db-mcp` server.

## Architecture Overview

- **`adapters/`**: Database-specific adapters (SQLite WASM via `sql.js` and Native via `better-sqlite3`) that handle connection logic and query execution.
- **`auth/`**: Authentication and authorization logic, including token validation and access control.
- **`server/`**: The core MCP Server implementation, protocol definitions, and request handling.
- **`cli/` / `cli.ts`**: Command-line interface entrypoints for running or managing the server.
- **`codemode/`**: Logic for the Code Mode Sandbox Proxy, optimizing developer workflows and code evaluation.
- **`constants/`**: Server instructions, help markdown sources (`server-instructions/`), and SQLite PRAGMA return-value constants (`sqlite-pragmas.ts`).
- **`filtering/`**: Dynamic tool-group and meta-group filtering parser and registry (`TOOL_GROUPS`, `META_GROUPS`).
- **`audit/`**: Audit logging and security compliance trails.
- **`observability/`**: Telemetry, logging, and metrics integrations.
- **`transports/`**: Streamable HTTP transport (`http/`, session management, CORS, security headers, rate limiting); stdio transport wiring lives in `server/transports.ts`.
- **`types/`**: Global TypeScript interfaces and type definitions.
- **`utils/`**: Shared helper functions and utility libraries.

_Note: Unit tests for specific modules are typically co-located alongside the source files (e.g., `module.test.ts`)._
