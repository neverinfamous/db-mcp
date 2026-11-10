## Advanced Stress Testing

> **Instructions**: You must execute ALL tests using ONLY code mode (`sqlite_execute_code`).
> 
> **CRITICAL EXECUTION & BOUNDARY REQUIREMENTS**:
> 1. **Strict Schema Adherence (No Usability Fuzzing)**: This suite is **NOT** open-ended fuzzing (`test-usability` and `test-usability-direct` cover fuzzing). You MUST strictly adhere to the documented Code Mode method signatures and tool schemas in `tool-reference.md` and `src/adapters/sqlite/schemas/`. Do **NOT** invent undocumented parameter aliases, arbitrary positional argument permutations, wrong parameter types (e.g., `Set`, `Map`, boxed primitives), or artificial multi-dot identifier collisions.
> 2. **Data & Domain Stress Testing**: Provide realistic, complex data and execution scenarios using valid schema parameters (e.g., empty tables, `NULL`/`NaN`/`Infinity` values, Unicode/special characters in data, deeply nested valid JSON payloads, vector normalization boundaries, date edge cases, and multi-step Code Mode workflows).
> 3. **Error Paths & Graceful Degradation**: Test expected negative domain scenarios using valid schema structures (e.g., non-existent tables/columns, constraint violations, invalid SQL syntax) and verify that the tool returns a structured `{ success: false, error, code }` response rather than an unhandled exception.
> 4. **Bounded Code Fixes**: Only apply a code fix if a **schema-compliant** call fails, produces incorrect SQLite results, or throws an unhandled exception. Do **NOT** add speculative heuristic coercions for undocumented or malformed inputs. If you modify any handler or validation logic, you MUST run the corresponding unit test file (`pnpm vitest run tests/adapters/sqlite/tools/...`) to ensure no existing unit tests regress.
