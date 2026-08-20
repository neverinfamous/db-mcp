# db-mcp Tool Group Audit Testing Rules

<!-- [BOUNDARY]: Agent-optimized guide for Direct Tool Group Audits -->

> [!IMPORTANT]
> **GOAL:** Validate individual tools directly via MCP calls without sandbox wrappers.

## Execution Rules

- **Execution Constraint:** You MUST execute all tests using **ONLY direct MCP calls** (e.g. calling `sqlite_read_query`). Do NOT use `sqlite_execute_code`.
- **Focus:** Systematically test boundary conditions, ensure proper Zod parsing, and verify that invalid inputs yield structured domain errors (not raw engine crashes).

## Commit Scope
Use `commit.ts` with `--msg "test(tool-groups): ..."` when pushing fixes discovered here.
