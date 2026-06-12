## [Unreleased]

### Fixed
- Removed unneeded defensive code checks in stateful HTTP sessions (`js/unneeded-defensive-code`)
- Removed `isError: true` override for structured error responses (`success: false`) in tool registration, ensuring LLM clients correctly parse P154-style logical errors as structured JSON.
