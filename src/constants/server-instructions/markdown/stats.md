# db-mcp Help — Statistical Analysis (20 tools: 14 core + 6 window)

## Core Statistics (always available)

```javascript
sqlite_stats_basic({ table: "employees", column: "salary" }); // count, sum, avg, min, max
sqlite_stats_count({ table: "orders", column: "status", distinct: true }); // count rows, optionally distinct
sqlite_stats_group_by({ table: "orders", column: "total", groupBy: "status" }); // aggregate by group
sqlite_stats_percentile({
  table: "sales",
  column: "revenue",
  percentiles: [25, 50, 75, 90],
});
sqlite_stats_histogram({ table: "products", column: "price", buckets: 10 });
sqlite_stats_correlation({ table: "data", column1: "x", column2: "y" }); // Pearson coefficient
sqlite_stats_distinct({ table: "orders", column: "status" }); // distinct values
sqlite_stats_sample({ table: "orders", sampleSize: 50 }); // random sample (options: method, fraction, percentage, strataColumn, seed)
sqlite_stats_sample({ table: "orders", fraction: 0.1, method: "systematic", seed: 42 }); // systematic sample with seed
sqlite_stats_sample({ table: "orders", percentage: 25, method: "stratified", strataColumn: "status" }); // stratified sample
sqlite_stats_summary({
  table: "data",
  columns: ["price", "quantity", "discount"],
}); // multi-column summary
sqlite_stats_frequency({ table: "orders", column: "status" }); // frequency distribution
sqlite_stats_regression({ table: "data", xColumn: "year", yColumn: "revenue" }); // linear
sqlite_stats_regression({
  table: "data",
  xColumn: "year",
  yColumn: "revenue",
  degree: 2,
}); // quadratic, or 3 for cubic
sqlite_stats_outliers({ table: "sales", column: "amount", method: "iqr" }); // or "zscore". Use maxOutliers to limit payload
sqlite_stats_hypothesis({
  table: "samples",
  column: "value",
  testType: "ttest_one",
  expectedMean: 100,
});
```

⚠️ **64-bit integer precision**: `sqlite_stats_basic` (`sum`/`min`/`max`/`range`) and `sqlite_stats_group_by` (group keys and `sum`/`min`/`max` `_mcp_stat_value`) return integers outside ±(2^53 − 1) as exact decimal **strings** (e.g. `"9223372036854775807"`); all other values are numbers. Integer sums that overflow int64 fall back to a REAL (approximate) number. `avg` is always a number, and `sqlite_stats_histogram` range/bucket boundaries are REAL approximations.

⚠️ `sqlite_stats_top_n` — always use `selectColumns` to avoid returning all columns (large payloads with text fields). Note that `BLOB`, `CLOB`, and long-content text columns (like `body`, `description`) are automatically excluded from the default `*` selection to prevent context window bloat. If all columns in a table are filtered out, it will return an error demanding explicit `selectColumns`:

```javascript
sqlite_stats_top_n({
  table: "products",
  column: "price",
  n: 10,
  selectColumns: ["id", "name", "price"],
});
```

## Window Functions (6 tools: `sqlite_window_*` on Native, `sqlite_stats_window*` on WASM; `sqlite.stats.window*` in Code Mode)

```javascript
sqlite_window_row_number({
  table: "employees",
  orderBy: "hire_date",
  partitionBy: "department",
});
sqlite_window_rank({
  table: "sales",
  orderBy: "revenue DESC",
  partitionBy: "region",
  rankType: "dense_rank",
});
sqlite_window_lag_lead({
  table: "sales",
  orderBy: "date",
  column: "revenue",
  partitionBy: "region",
  direction: "lag",
  defaultValue: "Unknown" // String defaults are safely parameterized automatically
}); // access previous/next row values
sqlite_window_running_total({
  table: "transactions",
  column: "amount",
  orderBy: "date",
});
sqlite_window_moving_avg({
  table: "stock_prices",
  column: "close_price",
  orderBy: "date",
  windowSize: 7,
});
sqlite_window_ntile({
  table: "employees",
  orderBy: "salary DESC",
  buckets: 4, // or numBuckets / tiles
  partitionBy: "department",
  limit: 50,
  offset: 10,
}); // quartiles with pagination
```

⚠️ **Payload Sizes**: Window functions retrieve all standard columns by default (up to the `limit`). When querying wide tables, this can result in large payloads. It is highly recommended to pass `selectColumns` to reduce token usage:

```javascript
sqlite_window_moving_avg({
  table: "stock_prices",
  column: "close_price",
  orderBy: "date",
  windowSize: 7,
  selectColumns: ["date"],
});
```

In Code Mode (`sqlite_execute_code`), call these under `sqlite.stats.*` (e.g., `sqlite.stats.statsBasic(...)`, `sqlite.stats.windowRowNumber(...)`).
