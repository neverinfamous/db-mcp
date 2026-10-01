# Task Tracker
- [x] Ensure full coverage for sqlite.text.split
- [x] Ensure full coverage for sqlite.text.concat

Tested with:
- Happy paths
- Missing tables/columns
- Extreme edge cases (null limit, deeply nested json, etc)
- Empty strings
- Null values
- Views (WITHOUT ROWID test fallback)

Everything passed successfully.
