# db-mcp Agent Rules

- **Chunked Async Loops:** Use `runAsyncChunkLoop` (in `src/adapters/sqlite-helpers.ts`) instead of recursive `async` chunk-tail calls so long-running chunked SQLite/I/O loops never pin stack or microtask frames.
- **Lazy Proxy Bindings:** Never call `Object.keys()`, `Object.getOwnPropertyNames()`, or spread syntax on lazy `Proxy` bindings (such as Code Mode sandbox APIs) in hot paths, which eagerly materializes every wrapper.
- **Benchmarks:** Run `pnpm run bench` sequentially (`--no-file-parallelism` in `package.json`); never parallelize `.bench.ts` files.
- **Shared SQLite Blocklists & Path Prefixes:** Derive DDL, restore, and expression forbidden function lists from `UNSAFE_FUNCTIONS` (in `src/adapters/query-validation-constants.ts`) rather than duplicating regexes, and reject mixed-slash Win32 UNC/device prefixes (`/^[\\/]{2}/`) before any `path.resolve`/`lstatSync`/`realpathSync` call.
- **Auth Short-Circuits & Single-Walk Schema Guards:** Short-circuit O(1) `authCtx`/scope checks before SQL comment-stripping or regex validation in `query-validation.ts`, and mark root-validated schema graphs in a module `WeakSet` so nested field preprocessors never re-walk `rows`/`params` arrays.
- **Prototype-Safe POJO Copying:** Use `setSafeOwnProp()` (in `src/adapters/sqlite-helpers.ts`) instead of `out[k] = ...` when copying dynamic or untrusted keys in `for..in` loops over plain objects so `__proto__` keys remain own properties and cannot invoke prototype setters, bypass `.strict()`, or drop SQLite columns.
