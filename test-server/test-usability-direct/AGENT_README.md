# db-mcp Direct Usability & Hallucination Testing Rules

<!-- [BOUNDARY]: Agent-optimized guide for Direct Usability Testing -->

> [!IMPORTANT]
> **GOAL:** Harden the codebase against LLM hallucinations by fuzzing inputs via DIRECT MCP calls.

## Execution Rules

- **Execution Constraint:** You MUST execute all tests using ONLY **direct MCP tool calls** (e.g. `sqlite_read_query`). Do NOT use `sqlite_execute_code`.
- **Fuzzing Directive:** Do not script out perfect payloads. Provide messy, ambiguous parameters to discover where the agent hallucinates schema requirements.
- **Healing Mandate:** If an agent hallucinates, do not just "report" it. **Fix the code** (harden the Zod schema, improve error messages, update hints).

## Commit Scope
Use `commit.ts` with `--msg "test(usability): ..."` when pushing fixes discovered here.
