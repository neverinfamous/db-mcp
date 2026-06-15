## [Unreleased]

### Added
- Added CONTEXT BLOAT WARNING on server start when loading without a tool filter, establishing parity with `mysql-mcp`.
- Exhaustive codemode test prompt restructuring and Zod validation audits across the `db-mcp` testing infrastructure, splitting large test files to prevent context exhaustion and maintaining strict adherence to `prompt-template.md`.

### Fixed
- Removed unneeded defensive code checks in stateful HTTP sessions (`js/unneeded-defensive-code`)
- Removed `isError: true` override for structured error responses (`success: false`) in tool registration, ensuring LLM clients correctly parse P154-style logical errors as structured JSON.
