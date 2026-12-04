# Tests (`tests/`)

This directory contains comprehensive testing suites for the `db-mcp` project, separated logically by the type of testing performed.

## Structure

- **`e2e/`**: End-to-end tests validating the full lifecycle of the MCP server, from initialization to complex protocol requests and database teardowns.
- **`benchmarks/`**: Performance benchmarks tracking execution speed, memory footprint, and query throughput.
- **`security/`**: Security tests ensuring authorization boundaries, injection defenses, and proper audit trailing.
- **`adapters/`**: Integration tests specific to SQLite database adapters (WASM and Native).
- **`audit/`, `auth/`, `cli/`, `codemode/`, `filtering/`, `observability/`, `scripts/`, `server/`, `transports/`, `utils/`**: Unit and integration tests for respective core systems and helper utilities.
- **Root smoke & E2E tests**: `build-externals.test.ts` (built bundle externals smoke test), `bundled-skills.test.ts` (bundled SEP-2640 skill serving and hygiene tests), `cli-e2e.test.ts` (CLI end-to-end execution test), and `stdio-mcp-e2e.test.ts` (stdio MCP protocol round-trip E2E test).

## Running Tests

- **Unit & Integration**: `pnpm test` (Uses Vitest across `tests/`, plus co-located `*.test.ts` suites in `src/`).
- **E2E**: Run `pnpm run test:e2e` to execute the Playwright suites in `e2e/` (`playwright.config.ts`). Vitest CLI/stdio E2E suites (`cli-e2e.test.ts`, `stdio-mcp-e2e.test.ts`) run with `pnpm test` (`vitest.config.ts`).
- **Benchmarks**: Run `pnpm run bench` (or `pnpm run bench:verbose` for detailed timings) to execute the Vitest benchmark suites in `benchmarks/`.
