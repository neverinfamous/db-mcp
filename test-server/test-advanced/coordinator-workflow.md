# Workflow Coordinator

> **Agent Directives for Execution:**
> 1. **Act as Orchestrator:** Do not execute the test files yourself in the main thread.
> 2. **Delegate via Subagents:** For each file below, use the `invoke_subagent` tool to spawn a `self` subagent. Instruct it to: "Execute the test plan in [test file path]. Perform tests using sqlite_execute_code. Fix any logic bugs, commit changes using the commit.ts script, and provide a final summary."
> 3. **Run Sequentially:** Run one test at a time. Wait for the subagent to finish before proceeding to the next file. Only proceed to the next phase when all tests in the current phase pass.
> 4. **Track Progress:** Update the `[ ]` checkboxes to `[x]` directly in THIS file as each subagent completes its task.

## Phase: admin
- [ ] `test-advanced-admin-part1.md`
- [ ] `test-advanced-admin-part2.md`
- [ ] `test-advanced-admin-part3.md`
- [ ] `test-advanced-admin-part4.md`
- [ ] `test-advanced-admin-part5.md`
- [ ] `test-advanced-admin-part6.md`
- [ ] `test-advanced-admin-part7.md`
- [ ] `test-advanced-admin-part8.md`
- [ ] `test-advanced-admin-part9.md`
- [ ] `test-advanced-admin-part10.md`
- [ ] `test-advanced-admin-part11.md`
- [ ] `test-advanced-admin-part12.md`
- [ ] `test-advanced-admin-part13.md`

## Phase: core
- [ ] `test-advanced-core-part1.md`
- [ ] `test-advanced-core-part2.md`
- [ ] `test-advanced-core-part3.md`
- [ ] `test-advanced-core-part4.md`
- [ ] `test-advanced-core-part5.md`
- [ ] `test-advanced-core-part6.md`
- [ ] `test-advanced-core-part7.md`

## Phase: geo
- [ ] `test-advanced-geo-part1.md`
- [ ] `test-advanced-geo-part2.md`
- [ ] `test-advanced-geo-part3.md`
- [ ] `test-advanced-geo-part4.md`
- [ ] `test-advanced-geo-part5.md`
- [ ] `test-advanced-geo-part6.md`

## Phase: introspection
- [ ] `test-advanced-introspection-part1.md`
- [ ] `test-advanced-introspection-part2.md`
- [ ] `test-advanced-introspection-part3.md`
- [ ] `test-advanced-introspection-part4.md`
- [ ] `test-advanced-introspection-part5.md`

## Phase: json
- [ ] `test-advanced-json-part1.md`
- [ ] `test-advanced-json-part2.md`
- [ ] `test-advanced-json-part3.md`
- [ ] `test-advanced-json-part4.md`
- [ ] `test-advanced-json-part5.md`
- [ ] `test-advanced-json-part6.md`
- [ ] `test-advanced-json-part7.md`
- [ ] `test-advanced-json-part8.md`
- [ ] `test-advanced-json-part9.md`
- [ ] `test-advanced-json-part10.md`
- [ ] `test-advanced-json-part11.md`
- [ ] `test-advanced-json-part12.md`
- [ ] `test-advanced-json-part13.md`

## Phase: migration
- [ ] `test-advanced-migration-part1.md`
- [ ] `test-advanced-migration-part2.md`
- [ ] `test-advanced-migration-part3.md`

## Phase: monitoring
- [ ] `test-advanced-monitoring-part1.md`
- [ ] `test-advanced-monitoring-part2.md`
- [ ] `test-advanced-monitoring-part3.md`

## Phase: performance
- [ ] `test-advanced-performance-part1.md`
- [ ] `test-advanced-performance-part2.md`
- [ ] `test-advanced-performance-part3.md`

## Phase: schema
- [ ] `test-advanced-schema-part1.md`
- [ ] `test-advanced-schema-part2.md`
- [ ] `test-advanced-schema-part3.md`
- [ ] `test-advanced-schema-part4.md`
- [ ] `test-advanced-schema-part5.md`
- [ ] `test-advanced-schema-part6.md`
- [ ] `test-advanced-schema-part7.md`
- [ ] `test-advanced-schema-part8.md`

## Phase: stats
- [ ] `test-advanced-stats-part1.md`
- [ ] `test-advanced-stats-part2.md`
- [ ] `test-advanced-stats-part3.md`
- [ ] `test-advanced-stats-part4.md`
- [ ] `test-advanced-stats-part5.md`
- [ ] `test-advanced-stats-part6.md`
- [ ] `test-advanced-stats-part7.md`
- [ ] `test-advanced-stats-part8.md`
- [ ] `test-advanced-stats-part9.md`
- [ ] `test-advanced-stats-part10.md`

## Phase: text
- [ ] `test-advanced-text-part1.md`
- [ ] `test-advanced-text-part2.md`
- [ ] `test-advanced-text-part3.md`
- [ ] `test-advanced-text-part4.md`
- [ ] `test-advanced-text-part5.md`
- [ ] `test-advanced-text-part6.md`
- [ ] `test-advanced-text-part7.md`
- [ ] `test-advanced-text-part8.md`
- [ ] `test-advanced-text-part9.md`
- [ ] `test-advanced-text-part10.md`

## Phase: transactions
- [ ] `test-advanced-transactions-part1.md`
- [ ] `test-advanced-transactions-part2.md`
- [ ] `test-advanced-transactions-part3.md`
- [ ] `test-advanced-transactions-part4.md`

## Phase: vector
- [ ] `test-advanced-vector-part1.md`
- [ ] `test-advanced-vector-part2.md`
- [ ] `test-advanced-vector-part3.md`
- [ ] `test-advanced-vector-part4.md`
- [ ] `test-advanced-vector-part5.md`
- [ ] `test-advanced-vector-part6.md`

