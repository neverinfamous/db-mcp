# db-mcp Help — JSON Operations (25 tools)

## Collection & CRUD

- `sqlite_create_json_collection({ tableName, indexes: [{ path: "$.type" }, { path: "$.author" }] })` — creates table with JSON indexes
- `sqlite_json_insert({ table, column, data: { type: "article", title: "Hello", tags: ["news"] }, otherColumns?: { user_id: 123 } })` — insert a new row with a JSON document (creates new table row). Use `otherColumns` to provide values for `NOT NULL` columns.
- `sqlite_json_select({ table, column, paths?, conditions?, whereClause?, limit?, offset? })` — select rows, optionally extract specific JSON paths (supports condition arrays/objects and whereClause)
- `sqlite_json_update({ table, column, path, value, conditions })` — update value at JSON path (only if path already exists)
- `sqlite_json_query({ table, column, filterPaths: { "$.type": "article" }, selectPaths?: ["$.title"], conditions?, whereClause?, limit?, offset? })` — query with path-based filters (up to 50 keys), projections, and conditions

## Path Operations

- `sqlite_json_extract({ table, column, path: "$.title", conditions?, limit?: 100 })` — extract value at path (supports condition arrays/objects and whereClause). Returns null if path doesn't exist. Use `limit` for large tables (default: 100).
- `sqlite_json_set({ table, column, path: "$.views", value: 100, conditions: [{ column: "id", operator: "=", value: 1 }] })` — set value at path (creates if missing). Use `sets: [{path, value}]` for multiple paths.
- `sqlite_json_merge({ table, column, mergeData: { featured: true }, conditions: [{ column: "id", operator: "=", value: 1 }] })` — merge object into existing JSON
- `sqlite_json_remove({ table, column, path, conditions })` — remove key at path. Use `paths: ["$.a", "$.b"]` for multiple paths.
- `sqlite_json_validate_path({ path: "$.store.books[0].title" })` — validate JSON path syntax without executing a query
- `sqlite_json_type({ table, column, path?, limit?: 100 })` — get JSON type (null, true, false, integer, real, text, array, object)

## Array Operations

⚠️ `json_each` multiplies output rows — use `limit` param for large arrays

- `sqlite_json_array_append({ table, column, path: "$.tags", value: "featured", conditions: [{ column: "id", operator: "=", value: 1 }] })` — append to array
- `sqlite_json_array_length({ table, column, path?, limit?: 100 })` — get array length
- `sqlite_json_each({ table, column, path: "$.tags", limit: 50 })` — expand array to rows

## Aggregation & Analysis

```javascript
// Regular tables: use column names directly
sqlite_json_group_array({
  table: "events",
  valueColumn: "user_id",
  groupByColumn: "event_type",
});

// JSON collections: use allowExpressions with json_extract for both columns
// ⚠️ allowExpressions is for column extraction ONLY, NOT aggregate functions
// ⚠️ Without groupByColumn, all matched rows are aggregated into a single JSON array
sqlite_json_group_array({
  table: "docs",
  valueColumn: "json_extract(data, '$.author')",
  groupByColumn: "json_extract(data, '$.type')",
  allowExpressions: true,
});

// ⚠️ keyColumn is required for views and WITHOUT ROWID tables (defaults to rowid otherwise)
// For aggregate values (COUNT, SUM, AVG), use aggregateFunction parameter instead
sqlite_json_group_object({
  table: "events",
  keyColumn: "event_type",
  aggregateFunction: "COUNT(*)",
});
sqlite_json_group_object({
  table: "orders",
  keyColumn: "status",
  aggregateFunction: "SUM(total)",
});
```

- `sqlite_json_keys({ table, column, path? })` — get distinct keys of JSON objects
- `sqlite_json_pretty({ json: "{\"name\": \"Alice\"}" })` — format JSON string with indentation for readability
- `sqlite_json_valid({ json: "{\"name\": \"Alice\"}" })` — check if a string is valid JSON (returns exact error position in SQLite 3.45+)
- `sqlite_json_analyze_schema({ table, column })` — infer schema types
- `sqlite_json_diff({ table, column, path1, path2, conditions?, whereClause?, limit?, onlyDifferences? })` — compare two JSON paths within the same row

## Security

- `sqlite_json_security_scan({ table, column, sampleSize?, conditions? })` — scan JSON column for sensitive keys (password, token, ssn, etc.), SQL injection patterns, and XSS patterns. Returns `riskLevel` (low/medium/high) and issue details. Use larger `sampleSize` for thorough scans

## JSONB Optimization (SQLite 3.45+)

- `sqlite_json_storage_info({ table, column, sampleSize?, conditions? })` — check text vs JSONB format. Default sample size is 100. Use conditions to filter rows.
- `sqlite_jsonb_convert({ table, column, conditions? })` — convert to JSONB for faster queries. Use conditions to filter rows.
- `sqlite_json_normalize_column({ table, column, outputFormat? })` — normalize JSON (sort keys, compact). ⚠️ Defaults to `"preserve"` (maintains original format); use `outputFormat: "text"` to force text output
