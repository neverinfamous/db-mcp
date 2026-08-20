# db-mcp Advanced Stress Testing Rules

<!-- [BOUNDARY]: Agent-optimized guide for Advanced Stress Testing -->

> [!IMPORTANT]
> **GOAL:** Validate deep edge cases (concurrency, vector normalization, strict JSON schemas).

## Execution Rules

- **Execution Constraint:** You MUST execute all tests using ONLY `sqlite_execute_code`.
- **Pre-requisite:** These are second-pass tests. The standard checklists must pass before running these. Do not skip testing items.

## Commit Scope
Use `commit.ts` with `--msg "test(advanced): ..."` when pushing fixes discovered here.
