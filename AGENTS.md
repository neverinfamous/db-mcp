# db-mcp Agent Rules

- **Chunked Async Loops:** Use `runAsyncChunkLoop` (in `src/adapters/sqlite-helpers.ts`) instead of recursive `async` chunk-tail calls so long-running chunked SQLite/I/O loops never pin stack or microtask frames.
- **Lazy Proxy Bindings:** Never call `Object.keys()`, `Object.getOwnPropertyNames()`, or spread syntax on lazy `Proxy` bindings (such as Code Mode sandbox APIs) in hot paths, which eagerly materializes every wrapper.
- **Benchmarks:** Run `pnpm run bench` sequentially (`--no-file-parallelism` in `package.json`); never parallelize `.bench.ts` files.
