## Code Mode Integration Testing (Determinative — Zero Fuzzing)

> **Instructions**: Execute ALL tests using ONLY `sqlite_execute_code`.
>
> **CRITICAL EXECUTION & DETERMINISTIC BOUNDARY REQUIREMENTS**:
> 1. **Strict Schema Adherence (No Usability Fuzzing)**: Call `sqlite_execute_code` strictly with documented parameters (`code`, `timeout`, `readonly`) and documented `sqlite.<group>.*` signatures from `tool-reference.md` and `src/adapters/sqlite/schemas/`. Do **NOT** fuzz undocumented parameter aliases, arbitrary positional argument swaps, or malformed wrapper types (`test-usability` covers Code Mode fuzzing).
> 2. **V8 Isolate (`isolated-vm`) Sandbox Isolation & Resource Caps**: Verify prototype immutability/freezing, blocked host/Node escapes (`require`, `process`, `import()`, `Function`, `eval`, global mutations), memory-limit enforcement, `timeout` termination, and `maxResultSize` egress truncation/capping.
> 3. **Fail-Closed `readonly` Barrier**: Verify `readonly: true` permits read-only tools (`readOnlyHint === true`) and deterministically blocks all write, DDL, admin, and unannotated tools with structured `{ success: false, error, code, category, suggestion, recoverable }` errors.
> 4. **Complex Multi-Step Workflows & JS-to-SQLite Type Fidelity**: Verify chained multi-step queries/aggregations across `sqlite.*` namespaces, transaction commit/rollback (Native) vs. graceful degradation (WASM), and exact round-trip fidelity for `NULL`, safe integers, floats, UTF-8/Unicode strings, BLOB/`Uint8Array`, JSON/JSONB, ISO-8601 dates/timestamps, and empty result sets.
> 5. **Namespace Discovery & Structured Error Contracts**: Verify `sqlite.help()` and exposed namespaces match Native (`188`) vs. WASM (`162`) capabilities, and verify expected negative scenarios (invalid SQL, missing table/column, constraint violation, thrown JS error) return structured errors without leaking raw stack traces or poisoning subsequent executions.
> 6. **Clean Baseline Teardown**: Target `schema: "temp"` or wrap temporary `main` objects and baseline-row mutations in `try/finally` drops so `data/test.db` always returns to exact baseline (`13` objects).
