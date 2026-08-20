# db-mcp Usability & Hallucination Testing Rules

This directory contains the Usability & Hallucination test prompts.

## The Goal
The primary goal of usability testing is to **harden the codebase against LLM hallucinations**.

We do this by:
1. Intentionally fuzzing the inputs (providing messy, ambiguous, or incorrect parameters).
2. Forcing the agent to use `sqlite_execute_code` organically, without step-by-step hand-holding.
3. Discovering where the agent hallucinates schema requirements, uses deprecated APIs, or fails to handle edge cases.
4. **Permanently fixing the underlying code** so the hallucination becomes impossible in the future (via better domain errors, stricter Zod schemas, or more resilient handlers).

## Execution Rules

1. **Use ONLY Code Mode**: You MUST execute all tests using ONLY `sqlite_execute_code`. Do not call the direct MCP tools unless specifically testing the direct MCP surface area (in `test-usability-direct`).
2. **Organic Execution**: Do not script out perfect, pristine payloads. Write messy, fuzzy Code Mode scripts that a user or another agent might write.
3. **Structured Domain Errors**: Always verify that errors returned from the tool are highly structured, user-facing domain errors (e.g., "Table 'users' does not exist") rather than generic SQL syntax errors or raw engine crashes.

## Reporting & Fixing Rules

If you discover a hallucination or poor usability edge case:
1. **Fix the Root Cause**: Do not just "report" it. Fix the code. This usually involves:
   - Enhancing the Zod schema in the tool definition.
   - Adding a specific domain error check in the handler.
   - Providing better hints in the `src/constants/instructions/markdown/` help files.
2. **Log the Fix**: Record the hallucination and the fix in the coverage matrix of the test prompt.
3. **Commit**: Use `commit.ts` to log the changes using the `usability` scope.
