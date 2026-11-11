## Group Focus

> **Instructions**: Systematically audit the explicitly required tools below using direct MCP tool calls and valid schema parameters.
> 
> **CRITICAL EXECUTION & BOUNDARY REQUIREMENTS**:
> 1. **Live Direct Execution**: You MUST execute live direct MCP tool calls. Do NOT simulate or mock responses, and do NOT use `sqlite_execute_code` as a substitute for direct tool calls.
> 2. **Strict Schema Adherence (No Usability Fuzzing)**: This suite is **NOT** open-ended fuzzing (`test-usability` and `test-usability-direct` cover fuzzing). You MUST strictly adhere to the defined tool schema in `tool-reference.md` and `src/adapters/sqlite/schemas/`. Do **NOT** invent undocumented parameter aliases, pass wrong parameter types to test coercions, or fabricate artificial multi-dot identifier collisions.
> 3. **Realistic Data & Boundary Conditions**: Use realistic database schemas, queries, and valid-schema boundary scenarios (e.g., empty tables, `NULL` values, standard boundary values) relevant to this domain. Do NOT use lazy placeholders like `foo` or `bar`.
> 4. **Error Paths & Graceful Degradation**: Test expected negative domain scenarios using valid schema structures (e.g., non-existent tables/columns, constraint violations) and ensure the tool returns a properly formatted structured error response (`{ success: false, error, code }`), not an unhandled stack trace or raw MCP `-32602`.
> 5. **Bounded Code Fixes**: Only apply a code fix if a **schema-compliant** call fails, produces incorrect SQLite results, or throws an unhandled exception. Do **NOT** add speculative heuristic coercions for undocumented or malformed inputs. If you modify any handler or validation logic, you MUST run the corresponding unit test file (`pnpm vitest run tests/adapters/sqlite/tools/...`) to ensure no existing unit tests regress.
