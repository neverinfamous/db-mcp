# db-mcp Advanced Stress Testing Rules

This directory contains Advanced Stress Testing prompts.

## Execution Rules
1. Execute ALL tests using ONLY code mode (`sqlite_execute_code`).
2. These are second-pass stress tests — basic checklists must pass first. Do not skip tests.
3. Validate deep domain edge cases such as concurrency limits, binary type handling, Date parsing complexities, and JSON validation strictness.
