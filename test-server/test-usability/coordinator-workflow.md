# db-mcp Usability & Hallucination Test - Master Index

This directory contains the Usability & Hallucination Test suite.

## Execution Rules

1. **State Management:** Track progress directly in THIS file by updating the `[ ]` checkboxes to `[x]` as each subagent completes its task.
2. **Execution:** Execute tests sequentially. Invoke a single `self` subagent for each test. Do not execute the test files yourself in the main thread.
3. **Reporting:** When a subagent finishes, kill it to save context. You MUST report progress to me using this exact format:
   `Test X (<name>) out of Y: A Prompt Fixes / B Code Fixes / C Infrastructure Absent`

## Subagent Instructions

When calling `invoke_subagent`, you MUST use the following exact prompt (replacing `{test_file}`):

<subagent_prompt>

<task>

Read and execute the test: {test_file} (located in `test-server/test-usability/`).

</task>

<instructions>

Follow the rules in `coordinator-workflow.md`, subject to these strict overrides:

1. **Code Mode Testing:** Test tools using Code Mode (`sqlite_execute_code`). DO NOT use `call_mcp_tool` directly or `run_command` to execute bash scripts as a substitute for MCP tools. Intentionally fuzz Code Mode calls (positional argument permutations, parameter aliases, type coercions, iterable/boxed wrappers, and qualified/dotted identifiers).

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
- [ ] `test-usability-admin-part1.md`
- [ ] `test-usability-admin-part2.md`
- [ ] `test-usability-admin-part3.md`
- [ ] `test-usability-admin-part4.md`
- [ ] `test-usability-admin-part5.md`
- [ ] `test-usability-admin-part6.md`
- [ ] `test-usability-admin-part7.md`
- [ ] `test-usability-admin-part8.md`
- [ ] `test-usability-admin-part9.md`
- [ ] `test-usability-admin-part10.md`
- [ ] `test-usability-admin-part11.md`
- [ ] `test-usability-admin-part12.md`
- [ ] `test-usability-admin-part13.md`

## Phase: core
- [ ] `test-usability-core-part1.md`
- [ ] `test-usability-core-part2.md`
- [ ] `test-usability-core-part3.md`
- [ ] `test-usability-core-part4.md`
- [ ] `test-usability-core-part5.md`
- [ ] `test-usability-core-part6.md`
- [ ] `test-usability-core-part7.md`

## Phase: geo
- [ ] `test-usability-geo-part1.md`
- [ ] `test-usability-geo-part2.md`
- [ ] `test-usability-geo-part3.md`
- [ ] `test-usability-geo-part4.md`
- [ ] `test-usability-geo-part5.md`
- [ ] `test-usability-geo-part6.md`

## Phase: introspection
- [ ] `test-usability-introspection-part1.md`
- [ ] `test-usability-introspection-part2.md`
- [ ] `test-usability-introspection-part3.md`
- [ ] `test-usability-introspection-part4.md`
- [ ] `test-usability-introspection-part5.md`

## Phase: json
- [ ] `test-usability-json-part1.md`
- [ ] `test-usability-json-part2.md`
- [ ] `test-usability-json-part3.md`
- [ ] `test-usability-json-part4.md`
- [ ] `test-usability-json-part5.md`
- [ ] `test-usability-json-part6.md`
- [ ] `test-usability-json-part7.md`
- [ ] `test-usability-json-part8.md`
- [ ] `test-usability-json-part9.md`
- [ ] `test-usability-json-part10.md`
- [ ] `test-usability-json-part11.md`
- [ ] `test-usability-json-part12.md`
- [ ] `test-usability-json-part13.md`

## Phase: migration
- [ ] `test-usability-migration-part1.md`
- [ ] `test-usability-migration-part2.md`
- [ ] `test-usability-migration-part3.md`

## Phase: monitoring
- [ ] `test-usability-monitoring-part1.md`
- [ ] `test-usability-monitoring-part2.md`
- [ ] `test-usability-monitoring-part3.md`

## Phase: performance
- [ ] `test-usability-performance-part1.md`
- [ ] `test-usability-performance-part2.md`
- [ ] `test-usability-performance-part3.md`

## Phase: schema
- [ ] `test-usability-schema-part1.md`
- [ ] `test-usability-schema-part2.md`
- [ ] `test-usability-schema-part3.md`
- [ ] `test-usability-schema-part4.md`
- [ ] `test-usability-schema-part5.md`
- [ ] `test-usability-schema-part6.md`
- [ ] `test-usability-schema-part7.md`
- [ ] `test-usability-schema-part8.md`

## Phase: stats
- [ ] `test-usability-stats-part1.md`
- [ ] `test-usability-stats-part2.md`
- [ ] `test-usability-stats-part3.md`
- [ ] `test-usability-stats-part4.md`
- [ ] `test-usability-stats-part5.md`
- [ ] `test-usability-stats-part6.md`
- [ ] `test-usability-stats-part7.md`
- [ ] `test-usability-stats-part8.md`
- [ ] `test-usability-stats-part9.md`
- [ ] `test-usability-stats-part10.md`

## Phase: text
- [ ] `test-usability-text-part1.md`
- [ ] `test-usability-text-part2.md`
- [ ] `test-usability-text-part3.md`
- [ ] `test-usability-text-part4.md`
- [ ] `test-usability-text-part5.md`
- [ ] `test-usability-text-part6.md`
- [ ] `test-usability-text-part7.md`
- [ ] `test-usability-text-part8.md`
- [ ] `test-usability-text-part9.md`
- [ ] `test-usability-text-part10.md`

## Phase: transactions
- [ ] `test-usability-transactions-part1.md`
- [ ] `test-usability-transactions-part2.md`
- [ ] `test-usability-transactions-part3.md`
- [ ] `test-usability-transactions-part4.md`

## Phase: vector
- [ ] `test-usability-vector-part1.md`
- [ ] `test-usability-vector-part2.md`
- [ ] `test-usability-vector-part3.md`
- [ ] `test-usability-vector-part4.md`
- [ ] `test-usability-vector-part5.md`
- [ ] `test-usability-vector-part6.md`

