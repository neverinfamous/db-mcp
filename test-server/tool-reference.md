<!-- AUTO_GENERATED_DOCS_START -->
# Tool Reference

Complete reference of all db-mcp tools organized by 13 domain groups + Code Mode (188 Native / 168 WASM total). Each group automatically includes Code Mode (`sqlite_execute_code`) unless explicitly excluded.

<!-- AUTO_GENERATED_COUNTS_START -->
## Tool Count Taxonomy

| Scope | What it includes | Native | WASM |
| --- | --- | --- | --- |
| **Group tools** | 13 domain groups (excluding Code Mode) | 177 | 157 |
| **Audit tools** | Server-level audit & admin tools | 7 | 7 |
| **Inventory** | Group + Audit | 184 | 164 |
| **Built-in** | server_info, server_health, list_adapters, sqlite_execute_code | 4 | 4 |
| **MCP total** | Inventory + Built-in | 188 | 168 |

<!-- AUTO_GENERATED_COUNTS_END -->

> Use Tool Filtering to select the groups you need. See Code Mode for the `sqlite.*` API that exposes every group tool through sandboxed JavaScript.

---

## codemode (1 tool)

Sandboxed JavaScript execution that exposes all enabled domain tool groups through the `sqlite.*` API.

| MCP Tool Name | Code Mode Name | Description |
| :--- | :--- | :--- |
| `sqlite_execute_code` | _N/A_ | Execute JavaScript in a sandboxed environment with access to all SQLite tools via the `sqlite.*` API. Enables complex multi-step operations in a single call with 70–90% token savings. |

---

## core (13 tools + Code Mode)

| MCP Tool Name | Code Mode Name | Description |
| :--- | :--- | :--- |
| `sqlite_read_query` | `sqlite.core.readQuery` | Execute a SELECT query on the SQLite database. Returns rows as JSON. Use parameter binding for safety. |
| `sqlite_write_query` | `sqlite.core.writeQuery` | Execute an INSERT, UPDATE, or DELETE query. Returns affected row count. Use parameter binding for safety. |
| `sqlite_upsert` | `sqlite.core.upsert` | Insert a row or update it if it already exists (INSERT ON CONFLICT DO UPDATE / INSERT OR REPLACE). |
| `sqlite_batch_insert` | `sqlite.core.batchInsert` | Insert multiple rows in a single statement. |
| `sqlite_count` | `sqlite.core.count` | Count rows in a table, optionally filtered by a WHERE clause. |
| `sqlite_exists` | `sqlite.core.exists` | Check whether rows exist in a table, optionally filtered by a WHERE clause. |
| `sqlite_truncate` | `sqlite.core.truncate` | Truncate a table (executes DELETE FROM table). |
| `sqlite_date_add` | `sqlite.core.dateAdd` | Add or subtract time from a date column |
| `sqlite_date_diff` | `sqlite.core.dateDiff` | Calculate the difference between two date/time columns |
| `sqlite_enable_versioning` | `sqlite.core.enableVersioning` | Enable optimistic concurrency control (OCC) on a table. Adds a _version column and an auto-increment trigger. |
| `sqlite_disable_versioning` | `sqlite.core.disableVersioning` | Disable optimistic concurrency control (OCC) on a table. Drops the _version column and its trigger. |
| `sqlite_check_version` | `sqlite.core.checkVersion` | Read the current _version of a specific row for optimistic concurrency control. |
| `sqlite_conditional_update` | `sqlite.core.conditionalUpdate` | Update a row only if its _version matches expectedVersion. Prevents lost updates in multi-agent environments. |

---

## json (25 tools + Code Mode)

| MCP Tool Name | Code Mode Name | Description |
| :--- | :--- | :--- |
| `sqlite_json_insert` | `sqlite.json.insert` | Insert a new row with JSON data into a JSON column. Note: This creates a new table row, rather than modifying an existing JSON object. |
| `sqlite_json_update` | `sqlite.json.update` | Update a value at a specific JSON path using json_replace(). Only updates if the key already exists. |
| `sqlite_json_select` | `sqlite.json.select` | Select rows and optionally extract specific JSON paths. |
| `sqlite_json_query` | `sqlite.json.query` | Query JSON data with path-based filters and projections. |
| `sqlite_json_validate_path` | `sqlite.json.validatePath` | Validate a JSON path syntax without executing a query. |
| `sqlite_json_merge` | `sqlite.json.merge` | Merge JSON object into existing JSON column using json_patch(). |
| `sqlite_json_analyze_schema` | `sqlite.json.analyzeSchema` | Analyze JSON data in a column to infer its schema (types, nullability, counts). |
| `sqlite_create_json_collection` | `sqlite.json.createJsonCollection` | Create an optimized JSON document collection table with ID, data column, optional timestamps, and JSON path indexes. |
| `sqlite_json_valid` | `sqlite.json.valid` | Check if a string is valid JSON. |
| `sqlite_json_extract` | `sqlite.json.extract` | Extract a value from a JSON column at the specified path using json_extract(). |
| `sqlite_json_set` | `sqlite.json.set` | Set a value at a JSON path using json_set(). Creates path if it does not exist. |
| `sqlite_json_remove` | `sqlite.json.remove` | Remove a value at a JSON path using json_remove(). |
| `sqlite_json_type` | `sqlite.json.type` | Get the JSON type (null, true, false, integer, real, text, array, object) at a path. |
| `sqlite_json_array_length` | `sqlite.json.arrayLength` | Get the length of a JSON array at the specified path. |
| `sqlite_json_array_append` | `sqlite.json.arrayAppend` | Append a value to a JSON array using json_insert(). |
| `sqlite_json_keys` | `sqlite.json.keys` | Get the distinct keys of JSON objects at the specified path (returns unique keys across all matching rows). |
| `sqlite_json_each` | `sqlite.json.each` | Expand a JSON array or object into rows using json_each(). |
| `sqlite_json_group_array` | `sqlite.json.groupArray` | Aggregate column values into a JSON array using json_group_array(). |
| `sqlite_json_group_object` | `sqlite.json.groupObject` | Aggregate key-value pairs into a JSON object using json_group_object(). |
| `sqlite_json_pretty` | `sqlite.json.pretty` | Format JSON string with indentation for readability. |
| `sqlite_jsonb_convert` | `sqlite.json.jsonbConvert` | Convert a text JSON column to JSONB binary format for faster processing. Requires SQLite 3.45+. |
| `sqlite_json_storage_info` | `sqlite.json.storageInfo` | Analyze storage format of a JSON column (text vs JSONB) and report statistics. |
| `sqlite_json_normalize_column` | `sqlite.json.normalizeColumn` | Normalize JSON data in a column (sort keys, compact format) for consistent storage and comparison. |
| `sqlite_json_security_scan` | `sqlite.json.securityScan` | Scan a JSON column for security issues (sensitive keys, SQL injection, XSS patterns). Use larger sampleSize for thorough scans. |
| `sqlite_json_diff` | `sqlite.json.diff` | Compare two JSON paths within the same row to find differences. Returns each row's values at both paths and whether they are identical. Useful for before/after comparisons in JSON columns. |

---

## text (20 Native / 15 WASM tools + Code Mode)

| MCP Tool Name | Code Mode Name | Description |
| :--- | :--- | :--- |
| `sqlite_regex_extract` | `sqlite.text.regexExtract` | Extract text matching a regex pattern. Processed in JavaScript after fetching data. |
| `sqlite_regex_match` | `sqlite.text.regexMatch` | Find rows where column matches a regex pattern. Processed in JavaScript. |
| `sqlite_text_split` | `sqlite.text.split` | Split a text column by delimiter into array results. |
| `sqlite_text_concat` | `sqlite.text.concat` | Concatenate multiple columns with optional separator. |
| `sqlite_text_replace` | `sqlite.text.replace` | Replace text in a column using SQLite replace() function. |
| `sqlite_text_trim` | `sqlite.text.trim` | Trim whitespace from text column values. |
| `sqlite_text_case` | `sqlite.text.case` | Convert text to uppercase or lowercase. |
| `sqlite_text_substring` | `sqlite.text.substring` | Extract a substring from text column using substr(). |
| `sqlite_fuzzy_match` | `sqlite.text.fuzzyMatch` | Find fuzzy matches using Levenshtein distance. By default, splits values into tokens and matches against each word (use tokenize:false to match entire value). Use maxDistance 1-3 for similar-length strings. |
| `sqlite_phonetic_match` | `sqlite.text.phoneticMatch` | Find phonetically similar values using Soundex (SQLite native) or Metaphone algorithm. |
| `sqlite_text_normalize` | `sqlite.text.normalize` | Normalize text using Unicode normalization (NFC, NFD, NFKC, NFKD) or strip accents. |
| `sqlite_text_validate` | `sqlite.text.validate` | Validate text values against patterns: email, phone, URL, UUID, IPv4, or custom regex. |
| `sqlite_advanced_search` | `sqlite.text.advancedSearch` | Advanced search combining exact, fuzzy (Levenshtein), and phonetic (Soundex) matching |
| `sqlite_hybrid_search` | `sqlite.text.hybridSearch` | Hybrid search combining full-text search and vector similarity using Reciprocal Rank Fusion (RRF). |
| `sqlite_text_sentiment` | `sqlite.text.sentiment` | Perform basic sentiment analysis on text column using keyword matching. |
| `sqlite_fts_create` | `sqlite.text.ftsCreate` | Create an FTS5 full-text search virtual table. _(Native only)_ |
| `sqlite_fts_search` | `sqlite.text.ftsSearch` | Search an FTS5 table using full-text query syntax. _(Native only)_ |
| `sqlite_fts_rebuild` | `sqlite.text.ftsRebuild` | Rebuild an FTS5 index to optimize search performance. _(Native only)_ |
| `sqlite_fts_match_info` | `sqlite.text.ftsMatchInfo` | Get FTS5 match ranking information using bm25. _(Native only)_ |
| `sqlite_fts_headline` | `sqlite.text.ftsHeadline` | Generate highlighted snippets from FTS5 full-text search results. Returns headline (highlight) and snippet (context window) for each match. _(Native only)_ |

---

## stats (20 tools + Code Mode)

| MCP Tool Name | Code Mode Name | Description |
| :--- | :--- | :--- |
| `sqlite_stats_basic` | `sqlite.stats.statsBasic` | Get basic statistics (count, sum, avg, min, max) for a numeric column. |
| `sqlite_stats_count` | `sqlite.stats.statsCount` | Count rows, optionally distinct values in a column. |
| `sqlite_stats_group_by` | `sqlite.stats.statsGroupBy` | Aggregate statistics grouped by a column. |
| `sqlite_stats_histogram` | `sqlite.stats.statsHistogram` | Create a histogram with specified number of buckets. |
| `sqlite_stats_percentile` | `sqlite.stats.statsPercentile` | Calculate percentiles (median, quartiles, etc.) for a column. |
| `sqlite_stats_correlation` | `sqlite.stats.statsCorrelation` | Calculate Pearson correlation coefficient between two numeric columns. |
| `sqlite_stats_top_n` | `sqlite.stats.statsTopN` | Get top N values from a column. |
| `sqlite_stats_distinct` | `sqlite.stats.statsDistinct` | Get distinct values from a column. |
| `sqlite_stats_summary` | `sqlite.stats.statsSummary` | Get summary statistics for multiple columns at once. |
| `sqlite_stats_frequency` | `sqlite.stats.statsFrequency` | Get frequency distribution of values in a column. |
| `sqlite_stats_outliers` | `sqlite.stats.statsOutliers` | Detect outliers using IQR (Interquartile Range) or Z-score method. |
| `sqlite_stats_regression` | `sqlite.stats.statsRegression` | Perform linear or polynomial regression analysis between two columns. |
| `sqlite_stats_hypothesis` | `sqlite.stats.statsHypothesis` | Perform statistical hypothesis tests: one-sample t-test, two-sample t-test, or chi-square test. |
| `sqlite_window_row_number` | `sqlite.stats.windowRowNumber` | Assign sequential row numbers based on ordering. Useful for pagination and ranking. |
| `sqlite_window_rank` | `sqlite.stats.windowRank` | Calculate rank of rows. RANK leaves gaps after ties, DENSE_RANK does not, PERCENT_RANK gives 0-1 range, CUME_DIST gives cumulative distribution. |
| `sqlite_window_lag_lead` | `sqlite.stats.windowLagLead` | Access previous (LAG) or next (LEAD) row values. Useful for comparing consecutive rows. |
| `sqlite_window_running_total` | `sqlite.stats.windowRunningTotal` | Calculate running (cumulative) total. Useful for balance tracking, cumulative metrics. |
| `sqlite_window_moving_avg` | `sqlite.stats.windowMovingAvg` | Calculate moving (rolling) average. Useful for smoothing time series data. |
| `sqlite_window_ntile` | `sqlite.stats.windowNtile` | Divide rows into N buckets. E.g., 4 buckets = quartiles, 10 = deciles, 100 = percentiles. |
| `sqlite_stats_sample` | `sqlite.stats.statsSample` | Get a random sample of rows for exploratory analysis. Uses ORDER BY RANDOM() which is O(N) — may be slow on very large tables (>1M rows). |

> **WASM (`--sqlite`):** In the WASM backend, the 6 SQL `sqlite_window_*` tools are replaced by JS-emulated `WASM_WINDOW_TOOLS`: `sqlite_stats_windowRowNumber`, `sqlite_stats_windowRank`, `sqlite_stats_windowLagLead`, `sqlite_stats_windowRunningTotal`, `sqlite_stats_windowMovingAvg`, `sqlite_stats_windowNtile` (same `sqlite.stats.window*` Code Mode signatures).

---

## vector (11 tools + Code Mode)

| MCP Tool Name | Code Mode Name | Description |
| :--- | :--- | :--- |
| `sqlite_vector_create_table` | `sqlite.vector.createTable` | Create a table optimized for vector storage with JSON vector column. |
| `sqlite_vector_store` | `sqlite.vector.store` | Store or update a vector in the database. |
| `sqlite_vector_batch_store` | `sqlite.vector.batchStore` | Store multiple vectors in a batch operation. |
| `sqlite_vector_search` | `sqlite.vector.search` | Find similar vectors using cosine, euclidean, or dot product similarity. |
| `sqlite_vector_get` | `sqlite.vector.get` | Retrieve a vector by its ID. |
| `sqlite_vector_delete` | `sqlite.vector.delete` | Delete vectors by their IDs. |
| `sqlite_vector_count` | `sqlite.vector.count` | Count vectors in a table. |
| `sqlite_vector_stats` | `sqlite.vector.stats` | Get statistics about vectors in a table. |
| `sqlite_vector_dimensions` | `sqlite.vector.dimensions` | Get the dimensions of vectors in a table. |
| `sqlite_vector_normalize` | `sqlite.vector.normalize` | Normalize a vector to unit length. |
| `sqlite_vector_distance` | `sqlite.vector.distance` | Calculate distance or similarity between two vectors. |

---

## admin (26 tools + Code Mode)

| MCP Tool Name | Code Mode Name | Description |
| :--- | :--- | :--- |
| `sqlite_backup` | `sqlite.admin.backup` | Create a backup of the database to a file. |
| `sqlite_analyze` | `sqlite.admin.analyze` | Analyze table statistics to improve query performance. |
| `sqlite_integrity_check` | `sqlite.admin.integrityCheck` | Check database integrity for corruption or errors. |
| `sqlite_optimize` | `sqlite.admin.optimize` | Optimize database by reindexing and/or analyzing. |
| `sqlite_restore` | `sqlite.admin.restore` | Restore database from a backup file. WARNING: This replaces the current database. |
| `sqlite_verify_backup` | `sqlite.admin.verifyBackup` | Verify a backup file's integrity without restoring it. |
| `sqlite_index_stats` | `sqlite.admin.indexStats` | Get detailed statistics for database indexes. |
| `sqlite_pragma_database_list` | `sqlite.admin.pragmaDatabaseList` | List all attached databases. |
| `sqlite_pragma_optimize` | `sqlite.admin.pragmaOptimize` | Run PRAGMA optimize to update query planner statistics |
| `sqlite_pragma_settings` | `sqlite.admin.pragmaSettings` | Get or set a PRAGMA value. |
| `sqlite_pragma_table_info` | `sqlite.admin.pragmaTableInfo` | Get detailed column information for a table. |
| `sqlite_dbstat` | `sqlite.admin.dbstat` | Get database storage statistics using dbstat virtual table. |
| `sqlite_vacuum` | `sqlite.admin.vacuum` | Rebuild the database to reclaim space and optimize structure. |
| `sqlite_list_virtual_tables` | `sqlite.admin.listVirtualTables` | List all virtual tables in the database. |
| `sqlite_virtual_table_info` | `sqlite.admin.virtualTableInfo` | Get metadata about a specific virtual table. |
| `sqlite_drop_virtual_table` | `sqlite.admin.dropVirtualTable` | Drop a virtual table. |
| `sqlite_create_csv_table` | `sqlite.admin.createCsvTable` | Create a virtual table from a CSV file. Requires the csv extension. |
| `sqlite_analyze_csv_schema` | `sqlite.admin.analyzeCsvSchema` | Analyze a CSV file structure and infer column types. Uses a temporary virtual table. |
| `sqlite_create_rtree_table` | `sqlite.admin.createRtreeTable` | Create an R-Tree virtual table for spatial indexing. Supports 1-5 dimensions. |
| `sqlite_create_series_table` | `sqlite.admin.createSeriesTable` | Create a table populated with a series of numbers. Unlike generate_series, this creates a persistent table. |
| `sqlite_attach_database` | `sqlite.admin.attachDatabase` | Attach an external SQLite database file under a schema alias. The filepath must be within the explicitly authorized ALLOWED_IO_ROOTS, or in the same directory as the primary database if no roots are configured. Use DETACH DATABASE to remove. |
| `sqlite_detach_database` | `sqlite.admin.detachDatabase` | Detach a previously attached database by its schema alias. Cannot detach 'main' or 'temp'. |
| `sqlite_vacuum_into` | `sqlite.admin.vacuumInto` | Create a compacted, defragmented copy of the database at the specified path using VACUUM INTO. Does not modify the original database. The output path must be within the explicitly authorized ALLOWED_IO_ROOTS, or in the same directory as the primary database if no roots are configured. |
| `sqlite_dump` | `sqlite.admin.dump` | Export the database schema and data as a SQL text dump |
| `sqlite_reindex` | `sqlite.admin.reindex` | Rebuild indexes to fix corruption or update after collation changes. Targets a specific index, all indexes on a table, or all indexes in the database. Use after sqlite_integrity_check reports index issues. |
| `sqlite_wal` | `sqlite.admin.wal` | Manage SQLite Write-Ahead Logging (WAL) mode. WAL improves concurrent read/write performance and is recommended for production databases. Actions: 'status' = check current journal mode, 'enable' = switch to WAL mode, 'disable' = switch back to DELETE (default) mode, 'checkpoint' = force a WAL checkpoint to sync WAL file to database. |

---

## transactions (8 Native / 0 WASM tools + Code Mode)

| MCP Tool Name | Code Mode Name | Description |
| :--- | :--- | :--- |
| `sqlite_transaction_begin` | `sqlite.transactions.begin` | Begin a new transaction. Use immediate or exclusive mode for write-heavy operations. _(Native only)_ |
| `sqlite_transaction_status` | `sqlite.transactions.status` | Check whether a transaction is currently active. Returns status and a boolean flag. Read-only — does not alter transaction state. _(Native only)_ |
| `sqlite_transaction_commit` | `sqlite.transactions.commit` | Commit the current transaction, making all changes permanent. _(Native only)_ |
| `sqlite_transaction_rollback` | `sqlite.transactions.rollback` | Rollback the current transaction, discarding all changes. _(Native only)_ |
| `sqlite_transaction_savepoint` | `sqlite.transactions.savepoint` | Create a savepoint within the current transaction for partial rollback. _(Native only)_ |
| `sqlite_transaction_release` | `sqlite.transactions.release` | Release a savepoint, keeping the changes made since it was created. _(Native only)_ |
| `sqlite_transaction_rollback_to` | `sqlite.transactions.rollbackTo` | Rollback to a savepoint, discarding changes made after it was created. _(Native only)_ |
| `sqlite_transaction_execute` | `sqlite.transactions.execute` | Execute multiple SQL statements in a single transaction. Automatically commits on success or rolls back on error. _(Native only)_ |

---

## geo (11 Native / 4 WASM tools + Code Mode)

| MCP Tool Name | Code Mode Name | Description |
| :--- | :--- | :--- |
| `sqlite_geo_distance` | `sqlite.geo.distance` | Calculate the distance between two geographic points using Haversine formula. |
| `sqlite_geo_nearby` | `sqlite.geo.nearby` | Find points within a radius of a center point. |
| `sqlite_geo_bounding_box` | `sqlite.geo.boundingBox` | Find points within a rectangular bounding box. |
| `sqlite_geo_cluster` | `sqlite.geo.cluster` | Cluster geographic points into grid cells. |
| `sqlite_spatialite_load` | `sqlite.geo.spatialiteLoad` | Load SpatiaLite extension for geospatial capabilities. Required before using other spatial tools. _(Native only)_ |
| `sqlite_spatialite_create_table` | `sqlite.geo.spatialiteCreateTable` | Create a spatial table with geometry column using SpatiaLite. _(Native only)_ |
| `sqlite_spatialite_query` | `sqlite.geo.spatialiteQuery` | Execute spatial SQL queries using SpatiaLite functions (ST_Distance, ST_Within, etc.). _(Native only)_ |
| `sqlite_spatialite_analyze` | `sqlite.geo.spatialiteAnalyze` | Perform spatial analysis: nearest neighbor, point in polygon, distance matrix, spatial_extent. For point_in_polygon, sourceTable should contain POINTs and targetTable should contain POLYGONs. _(Native only)_ |
| `sqlite_spatialite_index` | `sqlite.geo.spatialiteIndex` | Create, drop, or check spatial R-Tree index on geometry column. _(Native only)_ |
| `sqlite_spatialite_transform` | `sqlite.geo.spatialiteTransform` | Perform geometry operations: buffer, intersection, union, difference, centroid, envelope, simplify. _(Native only)_ |
| `sqlite_spatialite_import` | `sqlite.geo.spatialiteImport` | Import geometry data from WKT or GeoJSON into a spatial table. _(Native only)_ |

---

## introspection (10 tools + Code Mode)

| MCP Tool Name | Code Mode Name | Description |
| :--- | :--- | :--- |
| `sqlite_dependency_graph` | `sqlite.introspection.dependencyGraph` | Build a foreign key dependency graph showing relationships between all tables. Returns nodes (tables), edges (FK references), circular dependency detection, and root/leaf table identification. |
| `sqlite_topological_sort` | `sqlite.introspection.topologicalSort` | Generate a safe DDL execution order for tables based on foreign key dependencies. 'create' direction lists parent tables first; 'drop' direction lists child tables first. |
| `sqlite_cascade_simulator` | `sqlite.introspection.cascadeSimulator` | Simulate the impact of a DELETE, DROP, or TRUNCATE on a table. Shows which tables would be affected through cascading foreign key actions, with severity scoring. |
| `sqlite_schema_snapshot` | `sqlite.introspection.schemaSnapshot` | Generate a comprehensive snapshot of the database schema — tables, views, indexes, and triggers — in a single call. Useful for understanding an unfamiliar database or diffing schema changes. |
| `sqlite_schema_diff` | `sqlite.introspection.schemaDiff` | Compare two schema snapshots and report structured drift — added, removed, and modified tables, views, indexes, and triggers. Accepts 'current' to capture the live database, or an inline snapshot object from a previous sqlite_schema_snapshot call. |
| `sqlite_constraint_analysis` | `sqlite.introspection.constraintAnalysis` | Analyze database schema for constraint health issues: missing primary keys, columns that should be NOT NULL, foreign keys without indexes, and tables that could benefit from FK relationships. |
| `sqlite_migration_risks` | `sqlite.introspection.migrationRisks` | Analyze DDL statements for SQLite-specific migration risks. Detects ALTER TABLE limitations, large table operations, column type changes, destructive operations, and FTS5 rebuild requirements. |
| `sqlite_storage_analysis` | `sqlite.introspection.storageAnalysis` | Analyze database storage health: fragmentation, size breakdown per table, and optimization recommendations. Aggregates PRAGMA + dbstat data into an actionable report. |
| `sqlite_index_audit` | `sqlite.introspection.indexAudit` | Audit index effectiveness: find redundant indexes (prefix duplicates), missing foreign key indexes, and large tables without secondary indexes. Returns actionable suggestions. |
| `sqlite_query_plan` | `sqlite.introspection.queryPlan` | Analyze a SQL query's execution plan. Returns structured EXPLAIN QUERY PLAN output with scan-type classification (full scan, index scan, covering index) and optimization suggestions. |

---

## migration (6 tools + Code Mode)

| MCP Tool Name | Code Mode Name | Description |
| :--- | :--- | :--- |
| `sqlite_migration_init` | `sqlite.migration.migrationInit` | Initialize the migration tracking system by creating the _mcp_migrations table. Safe to call multiple times — idempotent. |
| `sqlite_migration_record` | `sqlite.migration.migrationRecord` | Record a migration that was applied externally (not executed by this tool). Uses SHA-256 hashing for dedup — duplicate SQL blocks are rejected. |
| `sqlite_migration_apply` | `sqlite.migration.migrationApply` | Execute migration SQL and record it atomically. If the SQL fails, partial changes are rolled back and a tracking record is created with status 'failed'. Uses SHA-256 hashing for dedup. |
| `sqlite_migration_rollback` | `sqlite.migration.migrationRollback` | Roll back a migration by ID or version. Requires that rollback SQL was recorded with the migration. Supports dry-run mode to preview the rollback SQL without executing. |
| `sqlite_migration_history` | `sqlite.migration.migrationHistory` | Query migration history with optional filters by status and source system. Supports pagination. |
| `sqlite_migration_status` | `sqlite.migration.migrationStatus` | Get a summary of migration tracking state — latest version, counts by status, and unique source systems. |

---

## performance (6 tools + Code Mode)

| MCP Tool Name | Code Mode Name | Description |
| :--- | :--- | :--- |
| `sqlite_explain_query` | `sqlite.performance.explainQuery` | Explains the execution plan of a SQLite query using EXPLAIN QUERY PLAN. |
| `sqlite_query_cost` | `sqlite.performance.queryCost` | Estimates the cost of a SQLite query. Note: SQLite does not provide exact numeric cost like PostgreSQL, so this approximates based on EXPLAIN QUERY PLAN. |
| `sqlite_index_hit_rate` | `sqlite.performance.indexHitRate` | Retrieves index usage statistics (hit rates). Note: Requires SQLITE_ENABLE_STMT_SCANSTATUS or sqlite_stat1 table. If unsupported, returns a message. |
| `sqlite_detect_query_anomalies` | `sqlite.performance.detectQueryAnomalies` | Detects data distribution anomalies in numeric columns using z-score analysis. Flags rows where values deviate beyond a configurable threshold from the column mean. Returns per-column anomaly counts, top deviations, and an overall risk level. |
| `sqlite_detect_bloat_risk` | `sqlite.performance.detectBloatRisk` | Scores database and tables by fragmentation/bloat risk using multiple factors: free page ratio, per-table size, auto_vacuum status, and journal mode. Returns per-table risk scores (0-100), database-level metrics, and actionable recommendations. |
| `sqlite_detect_schema_risks` | `sqlite.performance.detectSchemaRisks` | Scores tables by schema health risk using multiple factors: missing indexes on foreign key columns, tables without primary keys, wide tables (>20 columns), and large unindexed tables. Returns per-table risk scores (0-100) with actionable recommendations. |

---

## schema (16 tools + Code Mode)

| MCP Tool Name | Code Mode Name | Description |
| :--- | :--- | :--- |
| `sqlite_create_table` | `sqlite.schema.createTable` | Create a new table in the database with specified columns and constraints. Idempotent if ifNotExists is set to true. |
| `sqlite_list_tables` | `sqlite.schema.listTables` | List all tables and views in the database with their column counts. |
| `sqlite_describe_table` | `sqlite.schema.describeTable` | Get detailed schema information for a table including columns, types, and constraints. |
| `sqlite_drop_table` | `sqlite.schema.dropTable` | Drop (delete) a table from the database. This is irreversible! |
| `sqlite_get_indexes` | `sqlite.schema.getIndexes` | List all indexes in the database, optionally filtered by table. |
| `sqlite_create_index` | `sqlite.schema.createIndex` | Create an index on one or more columns to improve query performance. |
| `sqlite_drop_index` | `sqlite.schema.dropIndex` | Drop (delete) an index from the database. |
| `sqlite_list_triggers` | `sqlite.schema.listTriggers` | List database triggers. Optionally filter by associated table name. Shows trigger name, table, event type (INSERT/UPDATE/DELETE), timing (BEFORE/AFTER/INSTEAD OF), and full SQL definition. |
| `sqlite_create_trigger` | `sqlite.schema.createTrigger` | Create a database trigger that fires on INSERT, UPDATE, or DELETE events. Supports BEFORE/AFTER/INSTEAD OF timing, column-specific UPDATE triggers, and WHEN conditions. Use for audit trails, updated_at timestamps, FTS5 sync, and data validation. |
| `sqlite_drop_trigger` | `sqlite.schema.dropTrigger` | Drop (delete) a database trigger. This is irreversible. |
| `sqlite_list_constraints` | `sqlite.schema.listConstraints` | List all constraints for a table: primary key columns, foreign keys, unique indexes, and CHECK constraints. Provides a unified view of table integrity rules. |
| `sqlite_alter_table` | `sqlite.schema.alterTable` | Alter a table's structure. Supports: add_column (add a new column), rename_column (rename an existing column), drop_column (remove a column, SQLite 3.35+), rename_table (rename the table). Provides validation and SQLite-specific constraint checking. |
| `sqlite_generate_series` | `sqlite.schema.generateSeries` | Generate a series of numbers using generate_series() virtual table. |
| `sqlite_create_view` | `sqlite.schema.createView` | Create a view based on a SELECT query. |
| `sqlite_list_views` | `sqlite.schema.listViews` | List all views in the database. |
| `sqlite_drop_view` | `sqlite.schema.dropView` | Drop (delete) a view from the database. |

---

## monitoring (5 tools + Code Mode)

| MCP Tool Name | Code Mode Name | Description |
| :--- | :--- | :--- |
| `sqlite_active_locks` | `sqlite.monitoring.activeLocks` | Check for active locks on the database using PRAGMA lock_status. |
| `sqlite_wal_size` | `sqlite.monitoring.walSize` | Check the size of the Write-Ahead Log (WAL) file. |
| `sqlite_memory_usage` | `sqlite.monitoring.memoryUsage` | Get estimated memory usage based on page size and cache size. |
| `sqlite_database_stats` | `sqlite.monitoring.databaseStats` | Get general database statistics and compilation info. |
| `sqlite_pragma_compile_options` | `sqlite.monitoring.pragmaCompileOptions` | Get the compile-time options used to build SQLite. Use the filter parameter to reduce output (~50+ options by default). |

---

## Server Management & Audit Tools (7 tools)

> These tools manage runtime configuration and pre-mutation DDL snapshots. They are not exposed in Code Mode.

| MCP Tool Name | Code Mode Name | Description |
| :--- | :--- | :--- |
| `sqlite_server_config` | — | Get or update runtime configuration values for the server. Currently supports updating the log level. |
| `sqlite_audit_list_backups` | — | List pre-mutation DDL snapshots captured before destructive operations. Returns metadata for each snapshot including timestamp, tool, target, and size. |
| `sqlite_audit_get_backup` | — | Retrieve a specific pre-mutation DDL snapshot by filename. Returns the full snapshot content including DDL and optional data. |
| `sqlite_audit_cleanup` | — | Apply retention policy to audit backup snapshots. Deletes snapshots exceeding age or count limits. |
| `sqlite_audit_diff_backup` | — | Compare a pre-mutation DDL snapshot against the live database schema. Shows objects that have been added, removed, or modified since the snapshot was taken. |
| `sqlite_audit_restore_backup` | — | Restore a pre-mutation DDL snapshot by executing its DDL statements against the live database. Use dryRun=true to preview the DDL without applying changes. |
| `sqlite_audit_search` | — | Search and filter structured audit logs from the System Database. Returns recent tool invocations, outcomes, token estimates, and parameters. |

<!-- AUTO_GENERATED_DOCS_END -->

## outputSchema Registry

Every tool in db-mcp has a mandatory `outputSchema` defined via Zod. The Vitest invariant test (`tests/adapters/tool-output-schemas.test.ts`) enforces this — adding a tool without an outputSchema will fail CI.

All schemas are centralized in `src/adapters/sqlite/schemas/` with named exports. **No inline `z.object()` definitions** exist in handler files.

| Schema File        | Groups                       | Key Schemas                                                                                                                                                                                                                                                                                                                   |
| :----------------- | :--------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core.ts`          | core                         | `ReadQueryOutputSchema`, `WriteQueryOutputSchema`, `CountOutputSchema`, `ExistsOutputSchema`, `DateMathOutputSchema`, `EnableVersioningOutputSchema`, `DisableVersioningOutputSchema`, `CheckVersionOutputSchema`, `ConditionalUpdateOutputSchema`                                                                        |
| `schema.ts`        | schema                       | `CreateTableOutputSchema`, `ListTablesOutputSchema`, `DescribeTableOutputSchema`, `DropTableOutputSchema`, `AlterTableOutputSchema`, `GetIndexesOutputSchema`, `CreateIndexOutputSchema`, `DropIndexOutputSchema`, `ListViewsOutputSchema`, `DropViewOutputSchema`, `CreateTriggerOutputSchema`, `DropTriggerOutputSchema`, `ListTriggersOutputSchema`, `ListConstraintsOutputSchema`, `GenerateSeriesOutputSchema` |
| `json.ts`          | json                         | `JsonDiffOutputSchema` + schemas for all 25 JSON tools                                                                                                                                                                                                                                                                        |
| `text.ts`          | text                         | `TextConcatOutputSchema`, `TextTrimOutputSchema`, `TextCaseOutputSchema`, `TextSubstringOutputSchema`, `AdvancedSearchOutputSchema`, `HybridSearchOutputSchema` + schemas for all 15 text tools                                                                                                                               |
| `fts.ts`           | text (FTS5)                  | `FtsCreateOutputSchema`, `FtsSearchOutputSchema`, `FtsRebuildOutputSchema`, `FtsHeadlineOutputSchema` |
| `stats.ts`         | stats                        | `StatsBasicOutputSchema`, `StatsCountOutputSchema`, `StatsGroupByOutputSchema`, `StatsHistogramOutputSchema`, `StatsPercentileOutputSchema`, `StatsCorrelationOutputSchema`, `StatsHypothesisOutputSchema`, plus outlier/summary/moving-average output schemas                                                                  |
| `performance.ts`   | performance                  | `PerformanceExplainQueryOutputSchema`, `PerformanceQueryCostOutputSchema`, `PerformanceIndexHitRateOutputSchema`, `PerformanceDetectAnomaliesOutputSchema`, `PerformanceDetectBloatOutputSchema`, `PerformanceDetectSchemaRisksOutputSchema`                                                                                  |
| `monitoring.ts`    | monitoring                   | `ActiveLocksOutputSchema`, `WalSizeOutputSchema`, `MemoryUsageOutputSchema`, `DatabaseStatsOutputSchema`, `PragmaCompileOptionsOutputSchema`                                                                                                                                                                                  |
| `vector.ts`        | vector                       | `VectorSearchOutputSchema`, `VectorStoreOutputSchema`, `VectorBatchStoreOutputSchema`, `VectorGetOutputSchema`, `VectorDeleteOutputSchema`, `VectorCountOutputSchema`, `VectorStatsOutputSchema`, `VectorDimensionsOutputSchema`, `VectorNormalizeOutputSchema`, `VectorDistanceOutputSchema`                                 |
| `geo.ts`           | geo                          | Schemas for all 4 geo tools                                                                                                                                                                                                                                                                                                   |
| `admin.ts`         | admin, server                | `BackupOutputSchema`, `RestoreOutputSchema`, `VerifyBackupOutputSchema`, `AnalyzeOutputSchema`, `OptimizeOutputSchema`, `IntegrityCheckOutputSchema`, `PragmaSettingsOutputSchema`, `AttachDatabaseOutputSchema`, `DetachDatabaseOutputSchema`, `VacuumIntoCopyOutputSchema`, `ServerConfigOutputSchema`, `Audit*OutputSchema` |
| `virtual.ts`       | admin (virtual)              | `ListVirtualTablesOutputSchema`, `VirtualTableInfoOutputSchema`, `DropVirtualTableOutputSchema`, `CreateCsvTableOutputSchema`, `AnalyzeCsvSchemaOutputSchema`, `CreateRtreeTableOutputSchema`, `CreateSeriesTableOutputSchema`, `DbstatOutputSchema`                                                                          |
| `introspection.ts` | introspection                | `DependencyGraphOutputSchema`, `TopologicalSortOutputSchema`, `CascadeSimulatorOutputSchema`, `SchemaSnapshotOutputSchema`, `SchemaDiffOutputSchema`, `ConstraintAnalysisOutputSchema`, `MigrationRisksOutputSchema`, `StorageAnalysisOutputSchema`, `IndexAuditOutputSchema`, `QueryPlanOutputSchema`                        |
| `migration.ts`     | migration                    | `MigrationInitOutputSchema`, `MigrationRecordOutputSchema`, `MigrationApplyOutputSchema`, `MigrationRollbackOutputSchema`, `MigrationHistoryOutputSchema`, `MigrationStatusOutputSchema`                                                                                                                                      |
| `native.ts`        | transactions, stats (window) | `TransactionBeginOutputSchema` … `TransactionExecuteOutputSchema` (8 schemas), `WindowRowNumberOutputSchema` … `WindowNtileOutputSchema` (6 schemas)                                                                                                                                                                          |
| `spatialite.ts`    | geo (SpatiaLite)             | `SpatialiteLoadOutputSchema` … `SpatialiteImportOutputSchema` (7 schemas)                                                                                                                                                                                                                                                     |
| `codemode.ts`      | codemode                     | `ExecuteCodeOutputSchema`                                                                                                                                                                                                                                                                                                     |
| `common.ts`        | _(shared)_                   | `RowRecordSchema` — base row shape                                                                                                                                                                                                                                                                                            |
| `error-mixin.ts`   | _(shared)_                   | `ErrorFieldsMixin` — 6 optional error fields merged into all output schemas                                                                                                                                                                                                                                                   |
