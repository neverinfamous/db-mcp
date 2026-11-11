# db-mcp Direct Usability & Hallucination Test - Master Index

This directory contains the Direct Usability & Hallucination Test suite.

## Execution Rules

1. **State Management:** Track progress directly in THIS file by updating the `[ ]` checkboxes to `[x]` as each subagent completes its task.
2. **Execution:** Execute tests sequentially. Invoke a single `self` subagent for each test. Do not execute the test files yourself in the main thread.
3. **Reporting:** When a subagent finishes, kill it to save context. You MUST report progress to me using this exact format:
   `Test X (<name>) out of Y: A Prompt Fixes / B Code Fixes / C Infrastructure Absent`

## Subagent Instructions

When calling `invoke_subagent`, you MUST use the following exact prompt (replacing `{test_file}`):

<subagent_prompt>

<task>

Read and execute the test: {test_file} (located in `test-server/test-usability-direct/`).

</task>

<instructions>

Follow the rules in `coordinator-workflow.md`, subject to these strict overrides:

1. **Direct MCP Tool Testing:** Test tools using direct MCP tool calls (`call_mcp_tool`). DO NOT use `sqlite_execute_code` or `run_command` to execute bash scripts as a substitute for direct MCP tools. Intentionally fuzz JSON payloads (parameter aliases, type coercions, wrapper objects, and qualified/dotted identifiers).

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

## Phase: admin
- [ ] `test-usability-direct-admin-part1.md`
- [ ] `test-usability-direct-admin-part2.md`
- [ ] `test-usability-direct-admin-part3.md`
- [ ] `test-usability-direct-admin-part4.md`
- [ ] `test-usability-direct-admin-part5.md`
- [ ] `test-usability-direct-admin-part6.md`
- [ ] `test-usability-direct-admin-part7.md`
- [ ] `test-usability-direct-admin-part8.md`
- [ ] `test-usability-direct-admin-part9.md`
- [ ] `test-usability-direct-admin-part10.md`
- [ ] `test-usability-direct-admin-part11.md`
- [ ] `test-usability-direct-admin-part12.md`
- [ ] `test-usability-direct-admin-part13.md`

## Phase: core
- [ ] `test-usability-direct-core-part1.md`
- [ ] `test-usability-direct-core-part2.md`
- [ ] `test-usability-direct-core-part3.md`
- [ ] `test-usability-direct-core-part4.md`
- [ ] `test-usability-direct-core-part5.md`
- [ ] `test-usability-direct-core-part6.md`
- [ ] `test-usability-direct-core-part7.md`

## Phase: geo
- [ ] `test-usability-direct-geo-part1.md`
- [ ] `test-usability-direct-geo-part2.md`
- [ ] `test-usability-direct-geo-part3.md`
- [ ] `test-usability-direct-geo-part4.md`
- [ ] `test-usability-direct-geo-part5.md`
- [ ] `test-usability-direct-geo-part6.md`

## Phase: introspection
- [ ] `test-usability-direct-introspection-part1.md`
- [ ] `test-usability-direct-introspection-part2.md`
- [ ] `test-usability-direct-introspection-part3.md`
- [ ] `test-usability-direct-introspection-part4.md`
- [ ] `test-usability-direct-introspection-part5.md`

## Phase: json
- [ ] `test-usability-direct-json-part1.md`
- [ ] `test-usability-direct-json-part2.md`
- [ ] `test-usability-direct-json-part3.md`
- [ ] `test-usability-direct-json-part4.md`
- [ ] `test-usability-direct-json-part5.md`
- [ ] `test-usability-direct-json-part6.md`
- [ ] `test-usability-direct-json-part7.md`
- [ ] `test-usability-direct-json-part8.md`
- [ ] `test-usability-direct-json-part9.md`
- [ ] `test-usability-direct-json-part10.md`
- [ ] `test-usability-direct-json-part11.md`
- [ ] `test-usability-direct-json-part12.md`
- [ ] `test-usability-direct-json-part13.md`

## Phase: migration
- [ ] `test-usability-direct-migration-part1.md`
- [ ] `test-usability-direct-migration-part2.md`
- [ ] `test-usability-direct-migration-part3.md`

## Phase: monitoring
- [ ] `test-usability-direct-monitoring-part1.md`
- [ ] `test-usability-direct-monitoring-part2.md`
- [ ] `test-usability-direct-monitoring-part3.md`

## Phase: performance
- [ ] `test-usability-direct-performance-part1.md`
- [ ] `test-usability-direct-performance-part2.md`
- [ ] `test-usability-direct-performance-part3.md`

## Phase: schema
- [ ] `test-usability-direct-schema-part1.md`
- [ ] `test-usability-direct-schema-part2.md`
- [ ] `test-usability-direct-schema-part3.md`
- [ ] `test-usability-direct-schema-part4.md`
- [ ] `test-usability-direct-schema-part5.md`
- [ ] `test-usability-direct-schema-part6.md`
- [ ] `test-usability-direct-schema-part7.md`
- [ ] `test-usability-direct-schema-part8.md`

## Phase: stats
- [ ] `test-usability-direct-stats-part1.md`
- [ ] `test-usability-direct-stats-part2.md`
- [ ] `test-usability-direct-stats-part3.md`
- [ ] `test-usability-direct-stats-part4.md`
- [ ] `test-usability-direct-stats-part5.md`
- [ ] `test-usability-direct-stats-part6.md`
- [ ] `test-usability-direct-stats-part7.md`
- [ ] `test-usability-direct-stats-part8.md`
- [ ] `test-usability-direct-stats-part9.md`
- [ ] `test-usability-direct-stats-part10.md`

## Phase: text
- [ ] `test-usability-direct-text-part1.md`
- [ ] `test-usability-direct-text-part2.md`
- [ ] `test-usability-direct-text-part3.md`
- [ ] `test-usability-direct-text-part4.md`
- [ ] `test-usability-direct-text-part5.md`
- [ ] `test-usability-direct-text-part6.md`
- [ ] `test-usability-direct-text-part7.md`
- [ ] `test-usability-direct-text-part8.md`
- [ ] `test-usability-direct-text-part9.md`
- [ ] `test-usability-direct-text-part10.md`

## Phase: transactions
- [ ] `test-usability-direct-transactions-part1.md`
- [ ] `test-usability-direct-transactions-part2.md`
- [ ] `test-usability-direct-transactions-part3.md`
- [ ] `test-usability-direct-transactions-part4.md`

## Phase: vector
- [ ] `test-usability-direct-vector-part1.md`
- [ ] `test-usability-direct-vector-part2.md`
- [ ] `test-usability-direct-vector-part3.md`
- [ ] `test-usability-direct-vector-part4.md`
- [ ] `test-usability-direct-vector-part5.md`
- [ ] `test-usability-direct-vector-part6.md`

