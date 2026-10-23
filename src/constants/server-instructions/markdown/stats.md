# db-mcp Help — Statistical Analysis (23N/17W: 17 core + 6 window [NATIVE ONLY])

## Core Statistics (always available)

```javascript
sqlite.stats.statsBasic({ table: "employees", column: "salary" }); // count, sum, avg, min, max
sqlite.stats.statsCount({ table: "orders", column: "status", distinct: true }); // count rows, optionally distinct
sqlite.stats.statsGroupBy({ table: "orders", column: "total", groupBy: "status" }); // aggregate by group
sqlite.stats.statsPercentile({
  table: "sales",
  column: "revenue",
  percentiles: [25, 50, 75, 90],
});
sqlite.stats.statsHistogram({ table: "products", column: "price", buckets: 10 });
sqlite.stats.statsCorrelation({ table: "data", column1: "x", column2: "y" }); // Pearson coefficient
sqlite.stats.statsDistinct({ table: "orders", column: "status" }); // distinct values
sqlite.stats.statsSample({ table: "orders", sampleSize: 50 }); // random sample (aliases: method, fraction, percentage, strataColumn, seed)
sqlite.stats.statsSample({ table: "orders", fraction: 0.1, method: "systematic", seed: 42 }); // systematic sample with seed
sqlite.stats.statsSample({ table: "orders", percentage: 25, method: "stratified", strataColumn: "status" }); // stratified sample
sqlite.stats.statsSummary({
  table: "data",
  columns: ["price", "quantity", "discount"],
}); // multi-column summary
sqlite.stats.statsFrequency({ table: "orders", column: "status" }); // frequency distribution
sqlite.stats.statsRegression({ table: "data", xColumn: "year", yColumn: "revenue" }); // linear
sqlite.stats.statsRegression({
  table: "data",
  xColumn: "year",
  yColumn: "revenue",
  degree: 2,
}); // quadratic, or 3 for cubic
sqlite.stats.statsOutliers({ table: "sales", column: "amount", method: "iqr" }); // or "zscore". Use maxOutliers to limit payload
sqlite.stats.statsHypothesis({
  table: "samples",
  column: "value",
  testType: "ttest_one",
  expectedMean: 100,
});
```

⚠️ **64-bit integer precision**: `statsBasic` (`sum`/`min`/`max`/`range`) and `statsGroupBy` (group keys and `sum`/`min`/`max` `_mcp_stat_value`) return integers outside ±(2^53 − 1) as exact decimal **strings** (e.g. `"9223372036854775807"`); all other values are numbers. Integer sums that overflow int64 fall back to a REAL (approximate) number. `avg` is always a number, and `statsHistogram` range/bucket boundaries are REAL approximations.

⚠️ `sqlite_stats_top_n` — always use `selectColumns` to avoid returning all columns (large payloads with text fields). Note that `BLOB`, `CLOB`, and long-content text columns (like `body`, `description`) are automatically excluded from the default `*` selection to prevent context window bloat. If all columns in a table are filtered out, it will return an error demanding explicit `selectColumns`:

```javascript
sqlite.stats.statsTopN({
  table: "products",
  column: "price",
  n: 10,
  selectColumns: ["id", "name", "price"],
});
```

## Anomaly Detection (3 tools)

```javascript
// Data distribution anomaly detection — z-score analysis on numeric columns
sqlite.performance.detectQueryAnomalies({ table: "sales", threshold: 2.0 }); // auto-detects numeric columns
sqlite.performance.detectQueryAnomalies({
  table: "metrics",
  columns: ["latency_ms", "error_rate"],
  threshold: 3.0,
  limit: 20,
});

// Fragmentation/bloat risk scoring — PRAGMA + dbstat analysis
sqlite.performance.detectBloatRisk(); // riskiest tables (>0 score), default limit 25
sqlite.performance.detectBloatRisk({ includeZeroRisk: true, limit: 10 }); // include zero risk, top 10

// Schema health risk scoring — FK indexes, PKs, wide tables
sqlite.performance.detectSchemaRisks(); // riskiest tables (>0 score)
sqlite.performance.detectSchemaRisks({ excludeSystemTables: false }); // include SpatiaLite tables
```

## Window Functions (6 tools, Native only)

```javascript
sqlite.stats.windowRowNumber({
  table: "employees",
  orderBy: "hire_date",
  partitionBy: "department",
});
sqlite.stats.windowRank({
  table: "sales",
  orderBy: "revenue DESC",
  partitionBy: "region",
  rankType: "dense_rank",
});
sqlite.stats.windowLagLead({
  table: "sales",
  orderBy: "date",
  column: "revenue",
  partitionBy: "region",
  direction: "lag",
  defaultValue: "Unknown" // String defaults are safely parameterized automatically
}); // access previous/next row values
sqlite.stats.windowRunningTotal({
  table: "transactions",
  column: "amount",
  orderBy: "date",
});
sqlite.stats.windowMovingAvg({
  table: "stock_prices",
  column: "close_price",
  orderBy: "date",
  windowSize: 7,
});
sqlite.stats.windowNtile({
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
sqlite.stats.windowMovingAvg({
  table: "stock_prices",
  column: "close_price",
  orderBy: "date",
  windowSize: 7,
  selectColumns: ["date"],
});
```
