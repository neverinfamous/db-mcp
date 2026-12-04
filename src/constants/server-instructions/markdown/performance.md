# Performance Group

Tools for analyzing queries, evaluating indexes, and identifying performance anomalies.

## Core Capabilities

- **Query Analysis**: `sqlite_explain_query`, `sqlite_query_cost`
- **Indexes**: `sqlite_index_hit_rate`
- **Anomaly Detection**: `sqlite_detect_query_anomalies`, `sqlite_detect_bloat_risk`, `sqlite_detect_schema_risks`

## Best Practices

1. **EXPLAIN QUERY PLAN**: Use `sqlite_explain_query` to understand how SQLite executes a statement before running large updates. Look for `SCAN TABLE` (full table scans) as candidates for indexing.
2. **Anomaly Detection**: Run `sqlite_detect_query_anomalies` on problematic tables to detect data distribution anomalies in numeric columns using z-score analysis.
3. **Bloat and Risks**: Use `sqlite_detect_bloat_risk` and `sqlite_detect_schema_risks` periodically to find optimization opportunities.
