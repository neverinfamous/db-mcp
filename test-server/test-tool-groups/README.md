# db-mcp Tool Group Audit Testing Rules

This directory contains systematic, boundary-condition audits for each tool group, validating that each discrete MCP tool functions properly without Code Mode wrappers.

## Execution Rules
1. Systematically test each tool in the group for boundary conditions, edge cases, and proper domain error throwing.
2. Ensure you test via direct MCP tool calls (no `sqlite_execute_code`), ensuring the direct interface is fully valid and strictly typed according to Zod schemas.
