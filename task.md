# Tasks

- [x] Read the server help content (`src/constants/server-instructions/markdown/gotchas.md`, `schema.md`)
- [x] Execute all tests using `sqlite_execute_code` (Code Mode only)
  - [x] `sqlite.schema.listConstraints`: tested basic schemas, schemas with spaces, complex CHECK constraints with comments, string literals, multiple parentheses, schema prefixes, case-insensitivity. Works flawlessly.
  - [x] `sqlite.schema.alterTable`: tested adding columns, renaming columns, renaming tables, dropping columns, renaming to existing tables, invalid column names, dropping primary keys, reserved keywords. Handled broken schema views with clean structured errors. Works flawlessly.
- [x] Validate results
- [x] No fixes required
- [x] Retrieve token audit metrics
