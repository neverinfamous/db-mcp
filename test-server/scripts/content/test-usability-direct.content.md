## Hallucination & Usability Fuzzing (Direct MCP Tools)

> **Instructions**: You must organically test the tool group using **ONLY direct MCP tool calls (`call_mcp_tool`)**, intentionally fuzzing the JSON input payloads. Do NOT use `sqlite_execute_code`.
> 
> **CRITICAL FUZZING & HARDENING REQUIREMENTS**:
> 1. **Parameter Alias & Hallucination Fuzzing**: Fuzz the direct MCP JSON payload with common LLM parameter name hallucinations and aliases (e.g., `tableName`/`tbl` vs `table`, `col`/`columnName`/`field` vs `column`, `where` vs `whereClause`, `sql` vs `query`, nested `options`/`params` wrappers).
> 2. **Type Coercion & Payload Fuzzing**: Provide unexpected JSON types and boundary values directly in the MCP tool arguments (e.g., stringified numbers/booleans like `"10"` or `"true"`, stringified JSON arrays/objects, single values where arrays are expected or single-element arrays where scalars are expected, `null`, empty strings `""`, whitespace-only strings, and out-of-range numbers).
> 3. **Identifier & Qualification Fuzzing**: Fuzz schema-qualified and table-qualified dotted identifiers (e.g., `"main.table"`, `"table.column"`, `"main.table.column"`, quoted identifiers, and tables/columns containing literal dots).
> 4. **Structured Error & Regression Guarantee**: Ensure that the tool gracefully handles malformed or hallucinated inputs by either normalizing/coercing them via Zod preprocessors or returning a structured `{ success: false, error, code }` error response—never crashing or returning raw MCP `-32602` or `FAILED_FILE_NOT_FOUND` errors. When you apply a permanent fix to harden the codebase, you MUST run the corresponding unit test file (`pnpm vitest run tests/adapters/sqlite/tools/...`) to verify no existing unit tests regress.

