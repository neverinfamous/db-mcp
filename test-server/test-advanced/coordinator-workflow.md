# db-mcp Advanced Stress Testing - Master Index

This directory contains the Advanced Stress Testing suite.

## Execution Rules

1. **State Management:** Track progress directly in THIS file by updating the `[ ]` checkboxes to `[x]` as each subagent completes its task.
2. **Execution:** Execute tests sequentially. Invoke a single `self` subagent for each test. Do not execute the test files yourself in the main thread.
3. **Reporting:** When a subagent finishes, kill it to save context. You MUST report progress to me using this exact format:
   `Test X (<name>) out of Y: A Prompt Fixes / B Code Fixes / C Infrastructure Absent`

## Subagent Instructions

When calling `invoke_subagent`, you MUST use the following exact prompt (replacing `{test_file}`):

<subagent_prompt>

<task>

Read and execute the test: {test_file} (located in `test-server/test-advanced/`).

</task>

<instructions>

Follow the rules in `coordinator-workflow.md`, subject to these strict overrides:

1. **Code Mode Testing:** Test tools using Code Mode (`sqlite_execute_code`). DO NOT use `call_mcp_tool` directly or `run_command` to execute bash scripts as a substitute for MCP tools.

2. **Environment Immutability:** DO NOT modify `mcp_config.json` manually to change ports or environment variables. You must test against the default environment provided.

3. **No Full Validation:** DO NOT run `pnpm run check` or `pnpm run test` manually. The main coordinator agent will handle full test suite verification at the end.

4. **Code Fixes & TDD Verification:** If you make a code fix to resolve an issue, you MUST verify it. First, run `pnpm run lint` and `pnpm run typecheck` to ensure your code is clean and will not crash the server. Then, PAUSE and ask the user to manually click the "Refresh" button in the IDE UI to restart the server before you continue testing. DO NOT attempt to run any scripts like `restart-mcp.ts` as they will not work.

5. **Infrastructure Absent:** If a tool's primary execution (the "happy path") cannot be completed due to missing infrastructure, credentials, or binaries, you MUST count it as "Infrastructure Absent" (e.g., +1 Infrastructure Absent). You may fix the code to handle the missing infrastructure gracefully, but you MUST still report it as Infrastructure Absent.

6. **Handoff:** When complete, stop calling tools to await further instructions. DO NOT loop.

7. **DO NOT Edit the Test Markdown File:** The `{test_file}` is strictly read-only. DO NOT check the `[ ]` task boxes or fill out the markdown tables inside it, as your manual edits will be wiped out by the generator script. Track all your findings, fuzzed payloads, and results strictly via `mj_execute_code` in your `memory-journal-mcp` entry and your final summary.

* Note: db-mcp is project #4 in the memory-journal-mcp system/database.

When creating memory journal entries via `mj_execute_code`, use this exact format to ensure success:
```javascript
mj.core.createEntry({
  content: "Your concise summary of findings/bug fixes here...",
  entry_type: "bug_fix", // or "decision", "architecture" (do NOT use "retrospective")
  tags: ["testing", "db-mcp"],
  project_number: 4
});
```

</instructions>
</subagent_prompt>

## Phase: admin
- [x] `test-advanced-admin-part1.md`
- [x] `test-advanced-admin-part2.md`
- [x] `test-advanced-admin-part3.md`
- [x] `test-advanced-admin-part4.md`
- [x] `test-advanced-admin-part5.md`
- [x] `test-advanced-admin-part6.md`
- [x] `test-advanced-admin-part7.md`
- [x] `test-advanced-admin-part8.md`
- [x] `test-advanced-admin-part9.md`
- [x] `test-advanced-admin-part10.md`
- [x] `test-advanced-admin-part11.md`
- [x] `test-advanced-admin-part12.md`
- [x] `test-advanced-admin-part13.md`

## Phase: core
- [x] `test-advanced-core-part1.md`
- [x] `test-advanced-core-part2.md`
- [x] `test-advanced-core-part3.md`
- [x] `test-advanced-core-part4.md`
- [x] `test-advanced-core-part5.md`
- [x] `test-advanced-core-part6.md`
- [x] `test-advanced-core-part7.md`

## Phase: geo
- [x] `test-advanced-geo-part1.md`
- [x] `test-advanced-geo-part2.md`
- [x] `test-advanced-geo-part3.md`
- [x] `test-advanced-geo-part4.md`
- [x] `test-advanced-geo-part5.md`
- [x] `test-advanced-geo-part6.md`

## Phase: introspection
- [x] `test-advanced-introspection-part1.md`
- [x] `test-advanced-introspection-part2.md`
- [x] `test-advanced-introspection-part3.md`
- [x] `test-advanced-introspection-part4.md`
- [x] `test-advanced-introspection-part5.md`

## Phase: json
- [x] `test-advanced-json-part1.md`
- [x] `test-advanced-json-part2.md`
- [x] `test-advanced-json-part3.md`
- [x] `test-advanced-json-part4.md`
- [x] `test-advanced-json-part5.md`
- [x] `test-advanced-json-part6.md`
- [x] `test-advanced-json-part7.md`
- [x] `test-advanced-json-part8.md`
- [x] `test-advanced-json-part9.md`
- [x] `test-advanced-json-part10.md`
- [x] `test-advanced-json-part11.md`
- [x] `test-advanced-json-part12.md`
- [x] `test-advanced-json-part13.md`

## Phase: migration
- [x] `test-advanced-migration-part1.md`
- [x] `test-advanced-migration-part2.md`
- [x] `test-advanced-migration-part3.md`

## Phase: monitoring
- [x] `test-advanced-monitoring-part1.md`
- [x] `test-advanced-monitoring-part2.md`
- [x] `test-advanced-monitoring-part3.md`

## Phase: performance
- [x] `test-advanced-performance-part1.md`
- [x] `test-advanced-performance-part2.md`
- [x] `test-advanced-performance-part3.md`

## Phase: schema
- [x] `test-advanced-schema-part1.md`
- [x] `test-advanced-schema-part2.md`
- [x] `test-advanced-schema-part3.md`
- [x] `test-advanced-schema-part4.md`
- [x] `test-advanced-schema-part5.md`
- [x] `test-advanced-schema-part6.md`
- [x] `test-advanced-schema-part7.md`
- [x] `test-advanced-schema-part8.md`

## Phase: stats
- [x] `test-advanced-stats-part1.md`
- [x] `test-advanced-stats-part2.md`
- [x] `test-advanced-stats-part3.md`
- [x] `test-advanced-stats-part4.md`
- [x] `test-advanced-stats-part5.md`
- [x] `test-advanced-stats-part6.md`
- [x] `test-advanced-stats-part7.md`
- [x] `test-advanced-stats-part8.md`
- [x] `test-advanced-stats-part9.md`
- [x] `test-advanced-stats-part10.md`

## Phase: text
- [x] `test-advanced-text-part1.md`
- [x] `test-advanced-text-part2.md`
- [x] `test-advanced-text-part3.md`
- [x] `test-advanced-text-part4.md`
- [x] `test-advanced-text-part5.md`
- [x] `test-advanced-text-part6.md`
- [x] `test-advanced-text-part7.md`
- [x] `test-advanced-text-part8.md`
- [x] `test-advanced-text-part9.md`
- [x] `test-advanced-text-part10.md`

## Phase: transactions
# db-mcp Advanced Stress Testing - Master Index

This directory contains the Advanced Stress Testing suite.

## Execution Rules

1. **State Management:** Track progress directly in THIS file by updating the `[ ]` checkboxes to `[x]` as each subagent completes its task.
2. **Execution:** Execute tests sequentially. Invoke a single `self` subagent for each test. Do not execute the test files yourself in the main thread.
3. **Reporting:** When a subagent finishes, kill it to save context. You MUST report progress to me using this exact format:
   `Test X (<name>) out of Y: A Prompt Fixes / B Code Fixes / C Infrastructure Absent`

## Subagent Instructions

When calling `invoke_subagent`, you MUST use the following exact prompt (replacing `{test_file}`):

<subagent_prompt>

<task>

Read and execute the test: {test_file} (located in `test-server/test-advanced/`).

</task>

<instructions>

Follow the rules in `coordinator-workflow.md`, subject to these strict overrides:

1. **Code Mode Testing:** Test tools using Code Mode (`sqlite_execute_code`). DO NOT use `call_mcp_tool` directly or `run_command` to execute bash scripts as a substitute for MCP tools.

2. **Environment Immutability:** DO NOT modify `mcp_config.json` manually to change ports or environment variables. You must test against the default environment provided.

3. **No Full Validation:** DO NOT run `pnpm run check` or `pnpm run test` manually. The main coordinator agent will handle full test suite verification at the end.

4. **Code Fixes & TDD Verification:** If you make a code fix to resolve an issue, you MUST verify it. First, run `pnpm run lint` and `pnpm run typecheck` to ensure your code is clean and will not crash the server. Then, PAUSE and ask the user to manually click the "Refresh" button in the IDE UI to restart the server before you continue testing. DO NOT attempt to run any scripts like `restart-mcp.ts` as they will not work.

5. **Infrastructure Absent:** If a tool's primary execution (the "happy path") cannot be completed due to missing infrastructure, credentials, or binaries, you MUST count it as "Infrastructure Absent" (e.g., +1 Infrastructure Absent). You may fix the code to handle the missing infrastructure gracefully, but you MUST still report it as Infrastructure Absent.

6. **Handoff:** When complete, stop calling tools to await further instructions. DO NOT loop.

7. **DO NOT Edit the Test Markdown File:** The `{test_file}` is strictly read-only. DO NOT check the `[ ]` task boxes or fill out the markdown tables inside it, as your manual edits will be wiped out by the generator script. Track all your findings, fuzzed payloads, and results strictly via `mj_execute_code` in your `memory-journal-mcp` entry and your final summary.

* Note: db-mcp is project #4 in the memory-journal-mcp system/database.

When creating memory journal entries via `mj_execute_code`, use this exact format to ensure success:
```javascript
mj.core.createEntry({
  content: "Your concise summary of findings/bug fixes here...",
  entry_type: "bug_fix", // or "decision", "architecture" (do NOT use "retrospective")
  tags: ["testing", "db-mcp"],
  project_number: 4
});
```

</instructions>
</subagent_prompt>

## Phase: admin
- [x] `test-advanced-admin-part1.md`
- [x] `test-advanced-admin-part2.md`
- [x] `test-advanced-admin-part3.md`
- [x] `test-advanced-admin-part4.md`
- [x] `test-advanced-admin-part5.md`
- [x] `test-advanced-admin-part6.md`
- [x] `test-advanced-admin-part7.md`
- [x] `test-advanced-admin-part8.md`
- [x] `test-advanced-admin-part9.md`
- [x] `test-advanced-admin-part10.md`
- [x] `test-advanced-admin-part11.md`
- [x] `test-advanced-admin-part12.md`
- [x] `test-advanced-admin-part13.md`

## Phase: core
- [x] `test-advanced-core-part1.md`
- [x] `test-advanced-core-part2.md`
- [x] `test-advanced-core-part3.md`
- [x] `test-advanced-core-part4.md`
- [x] `test-advanced-core-part5.md`
- [x] `test-advanced-core-part6.md`
- [x] `test-advanced-core-part7.md`

## Phase: geo
- [x] `test-advanced-geo-part1.md`
- [x] `test-advanced-geo-part2.md`
- [x] `test-advanced-geo-part3.md`
- [x] `test-advanced-geo-part4.md`
- [x] `test-advanced-geo-part5.md`
- [x] `test-advanced-geo-part6.md`

## Phase: introspection
- [x] `test-advanced-introspection-part1.md`
- [x] `test-advanced-introspection-part2.md`
- [x] `test-advanced-introspection-part3.md`
- [x] `test-advanced-introspection-part4.md`
- [x] `test-advanced-introspection-part5.md`

## Phase: json
- [x] `test-advanced-json-part1.md`
- [x] `test-advanced-json-part2.md`
- [x] `test-advanced-json-part3.md`
- [x] `test-advanced-json-part4.md`
- [x] `test-advanced-json-part5.md`
- [x] `test-advanced-json-part6.md`
- [x] `test-advanced-json-part7.md`
- [x] `test-advanced-json-part8.md`
- [x] `test-advanced-json-part9.md`
- [x] `test-advanced-json-part10.md`
- [x] `test-advanced-json-part11.md`
- [x] `test-advanced-json-part12.md`
- [x] `test-advanced-json-part13.md`

## Phase: migration
- [x] `test-advanced-migration-part1.md`
- [x] `test-advanced-migration-part2.md`
- [x] `test-advanced-migration-part3.md`

## Phase: monitoring
- [x] `test-advanced-monitoring-part1.md`
- [x] `test-advanced-monitoring-part2.md`
- [x] `test-advanced-monitoring-part3.md`

## Phase: performance
- [x] `test-advanced-performance-part1.md`
- [x] `test-advanced-performance-part2.md`
- [x] `test-advanced-performance-part3.md`

## Phase: schema
- [x] `test-advanced-schema-part1.md`
- [x] `test-advanced-schema-part2.md`
- [x] `test-advanced-schema-part3.md`
- [x] `test-advanced-schema-part4.md`
- [x] `test-advanced-schema-part5.md`
- [x] `test-advanced-schema-part6.md`
- [x] `test-advanced-schema-part7.md`
- [x] `test-advanced-schema-part8.md`

## Phase: stats
- [x] `test-advanced-stats-part1.md`
- [x] `test-advanced-stats-part2.md`
- [x] `test-advanced-stats-part3.md`
- [x] `test-advanced-stats-part4.md`
- [x] `test-advanced-stats-part5.md`
- [x] `test-advanced-stats-part6.md`
- [x] `test-advanced-stats-part7.md`
- [x] `test-advanced-stats-part8.md`
- [x] `test-advanced-stats-part9.md`
- [x] `test-advanced-stats-part10.md`

## Phase: text
- [x] `test-advanced-text-part1.md`
- [x] `test-advanced-text-part2.md`
- [x] `test-advanced-text-part3.md`
- [x] `test-advanced-text-part4.md`
- [x] `test-advanced-text-part5.md`
- [x] `test-advanced-text-part6.md`
- [x] `test-advanced-text-part7.md`
- [x] `test-advanced-text-part8.md`
- [x] `test-advanced-text-part9.md`
- [x] `test-advanced-text-part10.md`

## Phase: transactions
- [x] `test-advanced-transactions-part1.md`
- [x] `test-advanced-transactions-part2.md`
- [x] `test-advanced-transactions-part3.md`
- [x] `test-advanced-transactions-part4.md`

## Phase: vector
- [x] `test-advanced-vector-part1.md`
- [x] `test-advanced-vector-part2.md`
- [/] `test-advanced-vector-part3.md`
- [ ] `test-advanced-vector-part4.md`
- [ ] `test-advanced-vector-part5.md`
- [ ] `test-advanced-vector-part6.md`
