## Hallucination & Usability Fuzzing (Code Mode)

> **Instructions**: You must organically test the tool group using **ONLY Code Mode (`sqlite_execute_code`)**, intentionally fuzzing the inputs to discover agent hallucinations and normalization gaps.
> 
> **CRITICAL FUZZING & HARDENING REQUIREMENTS**:
> 1. **Code Mode Call & Positional Fuzzing**: Fuzz positional argument shorthands, swapped positional argument permutations (e.g., `(table, column, options)`, `("schema.table.column")`, trailing/leading options objects), and single-argument vs multi-argument calling patterns in `sqlite.<group>.<method>(...)`.
> 2. **Parameter Alias & Hallucination Fuzzing**: Pass common LLM parameter hallucinations and aliases inside options objects (e.g., `tableName`/`tbl` vs `table`, `col`/`columnName`/`field` vs `column`, `where` vs `whereClause`, `sql` vs `query`).
> 3. **Type Coercion & Wrapper Fuzzing**: Pass unexpected JavaScript types and boundary values (e.g., numeric/boolean strings like `"10"` or `"true"`, single-element arrays/Sets or iterable wrappers, boxed primitives, `null`/`undefined`/empty objects `{}`, whitespace-only strings, and out-of-range numbers).
> 4. **Identifier & Qualification Fuzzing**: Fuzz schema-qualified and table-qualified dotted identifiers (e.g., `"main.table"`, `"table.column"`, `"main.table.column"`, quoted identifiers, and tables/columns containing literal dots).
> 5. **Structured Error & Regression Guarantee**: Ensure every call either succeeds via normalization/coercion or returns a structured `{ success: false, error, code }` domain/validation error—never an unhandled exception, raw MCP `-32602`, or `FAILED_FILE_NOT_FOUND`. When you find an unhandled hallucination or normalization gap, apply a permanent fix and run the corresponding unit test file (`pnpm vitest run tests/adapters/sqlite/tools/...`) to verify no existing unit tests regress.
