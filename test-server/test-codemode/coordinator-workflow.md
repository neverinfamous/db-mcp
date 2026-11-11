# db-mcp Code Mode Integration Test - Master Index

This directory contains the Code Mode Integration Test suite.

## Execution Rules

1. **State Management:** Track progress directly in THIS file by updating the `[ ]` checkboxes to `[x]` as each subagent completes its task.
2. **Execution:** Execute tests sequentially. Invoke a single `self` subagent for each test. Do not execute the test files yourself in the main thread.
3. **Reporting:** When a subagent finishes, kill it to save context. You MUST report progress to me using this exact format:
   `Test X (<name>) out of Y: A Prompt Fixes / B Code Fixes / C Infrastructure Absent`

## Subagent Instructions

When calling `invoke_subagent`, you MUST use the following exact prompt (replacing `{test_file}`):

<subagent_prompt>

<task>

Read and execute the test: {test_file} (located in `test-server/test-codemode/`).

</task>

<instructions>

Follow the rules in `coordinator-workflow.md`, subject to these strict overrides:

1. **Code Mode Testing:** Test tools using Code Mode (`sqlite_execute_code`). DO NOT use `call_mcp_tool` directly or `run_command` to execute bash scripts as a substitute for MCP tools. Strictly adhere to documented Code Mode signatures and tool schemas (no usability fuzzing).

2. **Environment Immutability:** DO NOT modify `mcp_config.json` manually to change ports or environment variables. You must test against the default environment provided.

3. **No Full Validation:** DO NOT run `pnpm run check` or `pnpm run test` manually. The main coordinator agent will handle full test suite verification at the end.

4. **Code Fixes & TDD Verification:** If you make a code fix to resolve an issue, you MUST verify it. First, run `pnpm run lint`, `pnpm run typecheck`, and the corresponding unit test file (`pnpm vitest run tests/adapters/sqlite/tools/...`) to ensure your code is clean and does not regress existing tests. Then, PAUSE and ask the user to manually click the "Refresh" button in the IDE UI to restart the server before you continue testing. DO NOT attempt to run any scripts like `restart-mcp.ts` as they will not work.

5. **Infrastructure Absent:** If a tool's primary execution (the "happy path") cannot be completed due to missing infrastructure, credentials, or binaries, you MUST count it as "Infrastructure Absent" (e.g., +1 Infrastructure Absent). You may fix the code to handle the missing infrastructure gracefully, but you MUST still report it as Infrastructure Absent.

6. **Handoff:** When complete, stop calling tools to await further instructions. DO NOT loop.

7. **DO NOT Edit the Test Markdown File:** The `{test_file}` is strictly read-only. DO NOT check the `[ ]` task boxes or fill out the markdown tables inside it, as your manual edits will be wiped out by the generator script. Track all your findings, test payloads, and results strictly via `mj_execute_code` in your `memory-journal-mcp` entry and your final summary.

* Note: db-mcp is project #15 in the memory-journal-mcp system/database.

When creating memory journal entries via `mj_execute_code`, use this exact format to ensure success:
```javascript
mj.core.createEntry({
  content: "Your concise summary of findings/bug fixes here...",
  entry_type: "bug_fix", // or "decision", "architecture" (do NOT use "retrospective")
  tags: ["testing", "db-mcp"],
  project_number: 15
});
```

</instructions>
</subagent_prompt>

## Phase: codemode
- [ ] `test-codemode-codemode-part1.md`

