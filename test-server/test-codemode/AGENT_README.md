# db-mcp Code Mode Integration Testing Rules

<!-- [BOUNDARY]: Agent-optimized guide for Code Mode Testing -->

> [!IMPORTANT]
> **GOAL:** Validate sandbox isolation and `sqlite_execute_code` fidelity.

## Execution Rules

- **Execution Constraint:** You MUST execute all tests using ONLY `sqlite_execute_code`.
- **Focus:** Verify that complex logic executes reliably inside the sandbox and that return types exactly match the `sqlite` backend engine's guarantees.

## Commit Scope
Use `commit.ts` with `--msg "test(codemode): ..."` when pushing fixes discovered here.
