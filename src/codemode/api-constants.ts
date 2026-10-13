/**
 * db-mcp - Code Mode API Constants
 *
 * Static constant maps for the sandbox API:
 * - METHOD_ALIASES: shorthand names within each group
 * - GROUP_EXAMPLES: help() output per group
 * - POSITIONAL_PARAM_MAP: positional → named arg mapping
 * - GROUP_PREFIX_MAP: tool name prefix stripping rules
 * - KEEP_PREFIX_GROUPS: groups that retain their prefix in method names
 */

// =============================================================================
// Method Aliases
// =============================================================================

/**
 * Aliases for common naming shortcuts within each group.
 * Maps alias name → canonical method name.
 */
export const METHOD_ALIASES: Record<string, Record<string, string>> = {
  core: {
    query: "readQuery",
    select: "readQuery",
    exec: "writeQuery",
    tables: "listTables",
    schema: "describeTable",
    describe: "describeTable",
    indexes: "getIndexes",
    triggers: "listTriggers",
    constraints: "listConstraints",
  },
  json: {
    get: "extract",
    put: "set",
    add: "insert",
    delete: "remove",
    validate: "validatePath",
    schema: "analyzeSchema",
    collection: "createJsonCollection",
  },
  text: {
    extract: "regexExtract",
    regex: "regexMatch",
    match: "regexMatch",
    fuzzy: "fuzzyMatch",
    phonetic: "phoneticMatch",
    search: "advancedSearch",
    hybrid: "hybridSearch",
    headline: "ftsHeadline",
    matchInfo: "ftsMatchInfo",
    textSplit: "split",
    textConcat: "concat",
    textReplace: "replace",
    textTrim: "trim",
    textCase: "case",
    textSubstring: "substring",
    substr: "substring",
    textSubstr: "substring",
    textNormalize: "normalize",
    textValidate: "validate",
    sentiment: "sentiment",
    textSentiment: "sentiment",
    createFts: "ftsCreate",
    createFtsTable: "ftsCreate",
    fts: "ftsCreate",
    ftsCreate: "ftsCreate",
  },
  stats: {
    summary: "statsSummary",
    describe: "statsSummary",
    average: "statsBasic",
    detectAnomalies: "statsDetectAnomalies",
    detectBloat: "statsDetectBloat",
    detectSchemaRisks: "statsDetectSchemaRisks",
    sample: "statsSample",
    hypothesis: "statsHypothesis",
    rowNumber: "windowRowNumber",
    rank: "windowRank",
    ntile: "windowNtile",
    lagLead: "windowLagLead",
    lag: "windowLagLead",
    lead: "windowLagLead",
    windowLag: "windowLagLead",
    windowLead: "windowLagLead",
    windowMovingAverage: "windowMovingAvg",
    runningTotal: "windowRunningTotal",
    movingAvg: "windowMovingAvg",
    movingAverage: "windowMovingAvg",
  },
  vector: {
    find: "search",
    insert: "store",
    batchInsert: "batchStore",
    remove: "delete",
    dist: "distance",
  },
  admin: {
    check: "integrityCheck",
    tables: "listVirtualTables",
    pragma: "pragmaSettings",
    tableInfo: "pragmaTableInfo",
  },
  transactions: {
    start: "begin",
    save: "savepoint",
    exec: "execute",
  },
  geo: {
    near: "nearby",
    bbox: "boundingBox",
    createTable: "spatialiteCreateTable",
    load: "spatialiteLoad",
    query: "spatialiteQuery",
  },
  introspection: {
    deps: "dependencyGraph",
    toposort: "topologicalSort",
    cascade: "cascadeSimulator",
    snapshot: "schemaSnapshot",
    constraints: "constraintAnalysis",
    risks: "migrationRisks",
    storage: "storageAnalysis",
  },
  migration: {
    setup: "migrationInit",
    log: "migrationHistory",
    run: "migrationApply",
    undo: "migrationRollback",
    init: "migrationInit",
    record: "migrationRecord",
    apply: "migrationApply",
    rollback: "migrationRollback",
    history: "migrationHistory",
    status: "migrationStatus",
  },
  schema: {
    tables: "listTables",
    describe: "describeTable",
    indexes: "getIndexes",
    triggers: "listTriggers",
    constraints: "listConstraints",
    views: "listViews",
    alter: "alterTable",
  },
  monitoring: {
    locks: "activeLocks",
    wal: "walSize",
    stats: "databaseStats",
    memory: "memoryUsage",
  },
};

// =============================================================================
// Group Examples (for help())
// =============================================================================

/**
 * Usage examples for each group's help() output
 */
export const GROUP_EXAMPLES: Record<string, string[]> = {
  core: [
    'sqlite.core.readQuery({ query: "SELECT * FROM users LIMIT 10" })',
    'sqlite.core.writeQuery({ query: "INSERT INTO users (name) VALUES (\'Alice\')" })',
    'sqlite.core.count({ table: "users" })',
    'sqlite.core.batchInsert({ table: "users", rows: [{ name: "Bob" }] })',
  ],
  json: [
    'sqlite.json.extract({ table: "docs", column: "data", path: "$.title" })',
    'sqlite.json.insert({ table: "docs", column: "data", data: { title: "Hello" } })',
    'sqlite.json.query({ table: "docs", column: "data", filterPaths: { "$.type": "article" } })',
    'sqlite.json.analyzeSchema({ table: "docs", column: "data" })',
  ],
  text: [
    'sqlite.text.regexExtract({ table: "users", column: "email", pattern: "@([a-zA-Z0-9.-]+)", groupIndex: 1 })',
    'sqlite.text.regexMatch({ table: "logs", column: "message", pattern: "ERROR" })',
    'sqlite.text.split({ table: "users", column: "email", delimiter: "@" })',
    'sqlite.text.concat({ table: "users", columns: ["first_name", "last_name"], separator: " " })',
    'sqlite.text.fuzzyMatch({ table: "products", column: "name", search: "laptop", maxDistance: 2 })',
    'sqlite.text.advancedSearch({ table: "products", column: "name", searchTerm: "laptop" })',
    'sqlite.text.hybridSearch({ table: "articles", query: "machine learning", vectorColumn: "embedding", queryVector: [0.1, 0.2, 0.3] })',
    'sqlite.text.replace({ table: "articles", column: "content", search: "draft", replacement: "published" })',
    'sqlite.text.trim({ table: "users", column: "name", mode: "both" })',
    'sqlite.text.case({ table: "products", column: "name", mode: "upper" })',
    'sqlite.text.substring({ table: "users", column: "email", start: 1, length: 5 })',
    'sqlite.text.normalize({ table: "docs", column: "content", mode: "nfc" })',
    'sqlite.text.validate({ table: "users", column: "email", pattern: "email" })',
    'sqlite.text.sentiment({ text: "Great product, highly recommend!" })',
    'sqlite.text.sentiment({ table: "reviews", column: "content" })',
    'sqlite.text.ftsCreate({ tableName: "articles_fts", sourceTable: "articles", columns: ["title", "body"] })',
  ],
  stats: [
    'sqlite.stats.statsBasic({ table: "orders", column: "amount" })',
    'sqlite.stats.statsHistogram({ table: "products", column: "price", buckets: 10 })',
    'sqlite.stats.statsPercentile({ table: "sales", column: "revenue", percentiles: [25, 50, 75] })',
  ],
  vector: [
    'sqlite.vector.createTable({ tableName: "docs", dimensions: 384 })',
    'sqlite.vector.store({ table: "docs", idColumn: "id", vectorColumn: "emb", id: 1, vector: [...] })',
    'sqlite.vector.search({ table: "docs", vectorColumn: "emb", queryVector: [...], limit: 10 })',
  ],
  admin: [
    "sqlite.admin.vacuum()",
    "sqlite.admin.integrityCheck({ maxErrors: 10 })",
    'sqlite.admin.analyze({ table: "orders" })',
    'sqlite.admin.backup({ targetPath: "/path/to/backup.db" })',
    'sqlite.admin.listVirtualTables({ pattern: "fts_%" })',
  ],
  transactions: [
    'sqlite.transactions.begin({ mode: "immediate" })',
    'sqlite.transactions.execute({ statements: ["UPDATE a SET x=1", "UPDATE b SET y=2"] })',
    "sqlite.transactions.status()",
    "sqlite.transactions.commit()",
  ],
  geo: [
    "sqlite.geo.distance({ lat1: 40.7128, lon1: -74.006, lat2: 34.0522, lon2: -118.2437 })",
    'sqlite.geo.nearby({ table: "stores", latColumn: "lat", lonColumn: "lon", centerLat: 40.7, centerLon: -74, radius: 10 })',
    "sqlite.geo.spatialiteLoad()",
    'sqlite.geo.spatialiteCreateTable({ tableName: "places", geometryColumn: "geom", geometryType: "POINT", srid: 4326 })',
  ],
  introspection: [
    "sqlite.introspection.dependencyGraph()",
    'sqlite.introspection.cascadeSimulator({ table: "users" })',
    'sqlite.introspection.schemaSnapshot({ sections: ["tables", "indexes"] })',
    'sqlite.introspection.constraintAnalysis({ table: "orders" })',
  ],
  migration: [
    "sqlite.migration.migrationInit()",
    'sqlite.migration.migrationApply({ version: "1.0.0", sql: "ALTER TABLE users ADD COLUMN email TEXT" })',
    "sqlite.migration.migrationStatus()",
    'sqlite.migration.migrationHistory({ status: "applied" })',
  ],
  schema: [
    "sqlite.schema.listTables()",
    'sqlite.schema.describeTable({ table: "users" })',
    'sqlite.schema.createTable({ table: "test", columns: [{ name: "id", type: "INTEGER", primaryKey: true }] })',
    'sqlite.schema.dropTable({ table: "test" })',
  ],
  monitoring: [
    "sqlite.monitoring.activeLocks()",
    'sqlite.monitoring.walSize({ database: "main" })',
    'sqlite.monitoring.memoryUsage({ database: "main" })',
    'sqlite.monitoring.databaseStats({ database: "main" })',
    'sqlite.monitoring.pragmaCompileOptions({ filter: "THREADSAFE" })',
  ],
  performance: [
    'sqlite.performance.explainQuery({ query: "SELECT * FROM users" })',
    'sqlite.performance.queryCost({ query: "SELECT * FROM users" })',
    'sqlite.performance.indexHitRate({ table: "users" })',
    "sqlite.performance.detectBloatRisk()",
    "sqlite.performance.detectSchemaRisks()",
  ],
};

// =============================================================================
// Positional Parameter Mapping
// =============================================================================

/**
 * Maps method names to their parameter names for positional argument support.
 * Single string = first positional arg maps to this key.
 * Array = multiple positional args map to these keys in order.
 *
 * Enables:
 * - `sqlite.core.readQuery("SELECT...")` → `{ query: "SELECT..." }`
 * - `sqlite.core.describeTable("users")` → `{ table: "users" }`
 */
export const POSITIONAL_PARAM_MAP: Record<string, string | string[]> = {
  // Core
  readQuery: ["query", "params"],
  writeQuery: ["query", "params"],
  describeTable: "table",
  dropTable: "table",
  getIndexes: "table",
  dropIndex: "indexName",
  createTable: ["table", "columns"],
  createIndex: ["table", "columns", "indexName"],
  listTriggers: "table",
  createTrigger: ["name", "table", "event", "body"],
  dropTrigger: "name",
  listConstraints: "table",
  alterTable: ["table", "operation", "column", "newName", "type", "nullable", "defaultValue"],
  dateAdd: ["table", "column", "amount", "unit", "whereClause"],
  dateDiff: ["table", "column1", "column2", "unit", "whereClause"],
  enableVersioning: "table",
  disableVersioning: "table",
  checkVersion: ["table", "rowId"],
  conditionalUpdate: ["table", "data", "conditions", "expectedVersion"],
  upsert: ["table", "data", "conflictColumns", "updateColumns"],
  batchInsert: ["table", "rows", "returning"],
  count: ["table", "conditions", "column"],
  exists: ["table", "conditions"],
  truncate: ["table", "restartIdentity"],

  // JSON
  extract: ["table", "column", "path", "whereClause"],
  set: ["table", "column", "path", "value", "whereClause"],
  remove: ["table", "column", "path", "whereClause"],
  insert: ["table", "column", "data"],
  update: ["table", "column", "path", "value", "whereClause"],
  select: ["table", "column", "paths"],
  query: ["table", "column", "filterPaths"],
  merge: ["table", "column", "mergeData", "whereClause"],
  validatePath: "path",
  analyzeSchema: ["table", "column"],
  valid: "json",
  type: ["table", "column", "path", "whereClause"],
  diff: ["table", "column", "path1", "path2", "whereClause"],
  arrayLength: ["table", "column", "path", "whereClause"],
  arrayAppend: ["table", "column", "path", "value", "whereClause"],
  keys: ["table", "column", "path", "whereClause"],
  each: ["table", "column", "path", "whereClause"],
  groupArray: ["table", "valueColumn"],
  groupObject: ["table", "keyColumn"],
  pretty: "json",
  storageInfo: ["table", "column"],
  normalizeColumn: ["table", "column"],
  jsonbConvert: ["table", "column"],
  createJsonCollection: "tableName",
  securityScan: ["table", "column"],

  // Text
  sentiment: "text",
  "text.sentiment": "text",
  textSentiment: "text",
  "text.textSentiment": "text",
  regexExtract: ["table", "column", "pattern", "groupIndex"],
  "text.regexExtract": ["table", "column", "pattern", "groupIndex"],
  regexMatch: ["table", "column", "pattern"],
  "text.regexMatch": ["table", "column", "pattern"],
  split: ["table", "column", "delimiter", "limit"],
  "text.split": ["table", "column", "delimiter", "limit"],
  textSplit: ["table", "column", "delimiter", "limit"],
  "text.textSplit": ["table", "column", "delimiter", "limit"],
  concat: ["table", "columns", "separator", "limit"],
  "text.concat": ["table", "columns", "separator", "limit"],
  textConcat: ["table", "columns", "separator", "limit"],
  "text.textConcat": ["table", "columns", "separator", "limit"],
  replace: ["table", "column", "search", "replacement", "whereClause"],
  "text.replace": ["table", "column", "search", "replacement", "whereClause"],
  textReplace: ["table", "column", "search", "replacement", "whereClause"],
  "text.textReplace": ["table", "column", "search", "replacement", "whereClause"],
  trim: ["table", "column", "mode", "characters", "limit", "offset"],
  "text.trim": ["table", "column", "mode", "characters", "limit", "offset"],
  textTrim: ["table", "column", "mode", "characters", "limit", "offset"],
  "text.textTrim": ["table", "column", "mode", "characters", "limit", "offset"],
  case: ["table", "column", "mode", "limit", "offset"],
  "text.case": ["table", "column", "mode", "limit", "offset"],
  textCase: ["table", "column", "mode", "limit", "offset"],
  "text.textCase": ["table", "column", "mode", "limit", "offset"],
  substring: ["table", "column", "start", "length", "limit", "offset"],
  "text.substring": ["table", "column", "start", "length", "limit", "offset"],
  textSubstring: ["table", "column", "start", "length", "limit", "offset"],
  "text.textSubstring": ["table", "column", "start", "length", "limit", "offset"],
  substr: ["table", "column", "start", "length", "limit", "offset"],
  "text.substr": ["table", "column", "start", "length", "limit", "offset"],
  validate: ["table", "column", "pattern", "customPattern", "limit"],
  "text.validate": ["table", "column", "pattern", "customPattern", "limit"],
  textValidate: ["table", "column", "pattern", "customPattern", "limit"],
  "text.textValidate": ["table", "column", "pattern", "customPattern", "limit"],
  normalize: ["table", "column", "mode", "limit", "offset"],
  "text.normalize": ["table", "column", "mode", "limit", "offset"],
  textNormalize: ["table", "column", "mode", "limit", "offset"],
  "text.textNormalize": ["table", "column", "mode", "limit", "offset"],
  fuzzyMatch: ["table", "column", "search", "maxDistance"],
  "text.fuzzyMatch": ["table", "column", "search", "maxDistance"],
  fuzzy: ["table", "column", "search", "maxDistance"],
  "text.fuzzy": ["table", "column", "search", "maxDistance"],
  phoneticMatch: ["table", "column", "search", "algorithm"],
  "text.phoneticMatch": ["table", "column", "search", "algorithm"],
  phonetic: ["table", "column", "search", "algorithm"],
  "text.phonetic": ["table", "column", "search", "algorithm"],
  advancedSearch: ["table", "column", "searchTerm"],
  "text.advancedSearch": ["table", "column", "searchTerm"],
  "text.search": ["table", "column", "searchTerm"],
  hybridSearch: ["table", "query", "vectorColumn", "queryVector"],
  "text.hybridSearch": ["table", "query", "vectorColumn", "queryVector"],
  hybrid: ["table", "query", "vectorColumn", "queryVector"],
  "text.hybrid": ["table", "query", "vectorColumn", "queryVector"],
  ftsCreate: ["tableName", "sourceTable", "columns"],
  "text.ftsCreate": ["tableName", "sourceTable", "columns"],
  createFts: ["tableName", "sourceTable", "columns"],
  "text.createFts": ["tableName", "sourceTable", "columns"],
  createFtsTable: ["tableName", "sourceTable", "columns"],
  "text.createFtsTable": ["tableName", "sourceTable", "columns"],
  fts: ["tableName", "sourceTable", "columns"],
  "text.fts": ["tableName", "sourceTable", "columns"],
  ftsSearch: ["table", "query"],
  ftsRebuild: "table",
  ftsMatchInfo: ["table", "query"],
  ftsHeadline: ["table", "query", "column"],

  // Stats
  statsBasic: ["table", "column", "whereClause"],
  statsCount: ["table", "column", "distinct", "whereClause"],
  statsGroupBy: [
    "table",
    "valueColumn",
    "groupByColumn",
    "stat",
    "whereClause",
  ],
  statsHistogram: ["table", "column", "buckets", "whereClause"],
  statsPercentile: ["table", "column", "percentiles", "whereClause"],
  statsCorrelation: ["table", "column1", "column2", "whereClause"],
  statsRegression: ["table", "xColumn", "yColumn", "whereClause"],
  statsTopN: ["table", "column", "n", "orderDirection", "selectColumns"],
  statsDistinct: ["table", "column", "limit", "whereClause"],
  statsSummary: ["table", "columns", "whereClause"],
  statsFrequency: ["table", "column", "limit", "whereClause"],
  statsOutliers: ["table", "column", "whereClause"],
  statsHypothesis: [
    "table",
    "column",
    "testType",
    "expectedMean",
    "whereClause",
  ],
  hypothesis: [
    "table",
    "column",
    "testType",
    "expectedMean",
    "whereClause",
  ],
  statsDetectAnomalies: ["table", "threshold", "limit", "whereClause"],
  statsDetectBloat: "limit",
  statsDetectSchemaRisks: "limit",
  statsSample: ["table", "sampleSize", "whereClause"],
  sample: ["table", "sampleSize", "whereClause"],
  windowRowNumber: ["table", "orderBy", "partitionBy"],
  rowNumber: ["table", "orderBy", "partitionBy"],
  windowRank: ["table", "orderBy", "partitionBy"],
  rank: ["table", "orderBy", "partitionBy"],
  windowDenseRank: ["table", "orderBy", "partitionBy"],
  windowPercentRank: ["table", "orderBy", "partitionBy"],
  windowCumeDist: ["table", "orderBy", "partitionBy"],
  windowNtile: ["table", "buckets", "orderBy", "partitionBy"],
  ntile: ["table", "buckets", "orderBy", "partitionBy"],
  windowLagLead: ["table", "column", "orderBy", "direction", "offset", "defaultValue", "partitionBy"],
  lagLead: ["table", "column", "orderBy", "direction", "offset", "defaultValue", "partitionBy"],
  lag: ["table", "column", "orderBy", "direction", "offset", "defaultValue", "partitionBy"],
  lead: ["table", "column", "orderBy", "direction", "offset", "defaultValue", "partitionBy"],
  windowLag: ["table", "column", "orderBy", "direction", "offset", "defaultValue", "partitionBy"],
  windowLead: ["table", "column", "orderBy", "direction", "offset", "defaultValue", "partitionBy"],
  windowFirstValue: ["table", "column", "orderBy", "partitionBy"],
  windowLastValue: ["table", "column", "orderBy", "partitionBy"],
  windowNthValue: ["table", "column", "n", "orderBy", "partitionBy"],
  windowMovingAverage: ["table", "column", "orderBy", "windowSize", "partitionBy"],
  windowMovingAvg: ["table", "column", "orderBy", "windowSize", "partitionBy"],
  movingAverage: ["table", "column", "orderBy", "windowSize", "partitionBy"],
  movingAvg: ["table", "column", "orderBy", "windowSize", "partitionBy"],
  windowRunningTotal: ["table", "column", "orderBy", "partitionBy"],
  runningTotal: ["table", "column", "orderBy", "partitionBy"],

  // Vector
  "vector.createTable": ["tableName", "dimensions", "additionalColumns"],
  vectorCreateTable: ["tableName", "dimensions", "additionalColumns"],
  store: ["table", "idColumn", "vectorColumn", "id", "vector", "metadata"],
  "vector.store": ["table", "idColumn", "vectorColumn", "id", "vector", "metadata"],
  batchStore: ["table", "idColumn", "vectorColumn", "items"],
  "vector.batchStore": ["table", "idColumn", "vectorColumn", "items"],
  search: ["table", "vectorColumn", "queryVector", "limit", "conditions"],
  "vector.search": ["table", "vectorColumn", "queryVector", "limit", "conditions"],
  "vector.get": ["table", "idColumn", "vectorColumn", "id"],
  vectorGet: ["table", "idColumn", "vectorColumn", "id"],
  "vector.delete": ["table", "idColumn", "ids"],
  vectorDelete: ["table", "idColumn", "ids"],
  "vector.count": ["table", "dimensions"],
  "vector.dimensions": ["table", "vectorColumn"],
  "vector.stats": ["table", "vectorColumn", "sampleSize"],
  "vector.normalize": ["vector"],
  vectorNormalize: ["vector"],
  "vector.distance": ["vector1", "vector2", "metric"],
  vectorDistance: ["vector1", "vector2", "metric"],
  distance: ["vector1", "vector2", "metric"],

  // Geo
  "geo.distance": ["lat1", "lon1", "lat2", "lon2", "unit"],
  "geo.nearby": ["table", "latColumn", "lonColumn", "centerLat", "centerLon", "radius", "unit"],
  "geo.boundingBox": ["table", "latColumn", "lonColumn", "minLat", "maxLat", "minLon", "maxLon"],
  "geo.cluster": ["table", "latColumn", "lonColumn", "gridSize", "limit"],
  "geo.spatialiteCreateTable": [
    "tableName",
    "geometryColumn",
    "geometryType",
    "srid",
    "dimension",
    "additionalColumns",
  ],
  spatialiteCreateTable: [
    "tableName",
    "geometryColumn",
    "geometryType",
    "srid",
    "dimension",
    "additionalColumns",
  ],
  "geo.spatialiteLoad": "forceReload",
  spatialiteLoad: "forceReload",
  "geo.spatialiteQuery": ["query", "params", "limit"],
  spatialiteQuery: ["query", "params", "limit"],
  "geo.spatialiteIndex": ["tableName", "geometryColumn", "action"],
  spatialiteIndex: ["tableName", "geometryColumn", "action"],
  "geo.spatialiteAnalyze": ["analysisType", "sourceTable", "targetTable", "geometryColumn"],
  spatialiteAnalyze: ["analysisType", "sourceTable", "targetTable", "geometryColumn"],
  "geo.spatialiteTransform": ["operation", "geometry1", "distance"],
  spatialiteTransform: ["operation", "geometry1", "distance"],
  "geo.spatialiteImport": ["tableName", "format", "data", "additionalData"],
  spatialiteImport: ["tableName", "format", "data", "additionalData"],

  // Admin
  reindex: "target",
  wal: ["action", "checkpointMode", "schema"],
  analyze: "table",
  backup: "targetPath",
  restore: "sourcePath",
  verifyBackup: "backupPath",
  dbstat: ["table", "summarize", "limit"],
  indexStats: "table",
  pragmaOptimize: "mask",
  pragmaSettings: ["pragma", "value"],
  pragmaTableInfo: "table",
  pragmaCompileOptions: "filter",
  generateSeries: ["start", "stop", "step", "limit"],
  createView: ["viewName", "selectQuery", "replace", "ifNotExists", "temporary"],
  dropView: ["viewName", "ifExists"],
  listViews: ["pattern", "excludeSystemViews"],
  listVirtualTables: "pattern",
  vacuum: ["schema", "analyze"],
  createSeriesTable: ["tableName", "start", "stop", "step"],
  virtualTableInfo: "tableName",
  dropVirtualTable: ["tableName", "ifExists"],
  createRtreeTable: ["tableName", "dimensions", "idColumn"],
  createCsvTable: ["tableName", "filePath", "header", "delimiter"],
  analyzeCsvSchema: ["filePath", "header", "sampleRows", "delimiter"],
  attachDatabase: ["filepath", "alias"],
  detachDatabase: "alias",
  vacuumInto: "outputPath",
  dump: "outputPath",

  // Transactions
  begin: "mode",
  savepoint: "name",
  release: "name",
  rollbackTo: "name",
  execute: ["statements", "rollbackOnError"],
  exec: ["statements", "rollbackOnError"],
  "transactions.execute": ["statements", "rollbackOnError"],
  "transactions.exec": ["statements", "rollbackOnError"],

  // Introspection
  dependencyGraph: "table",
  deps: "table",
  topologicalSort: "direction",
  toposort: "direction",
  cascadeSimulator: "table",
  constraintAnalysis: "table",
  migrationRisks: "statements",
  storageAnalysis: "limit",
  indexAudit: "table",
  queryPlan: ["sql", "parameters"],
  schemaSnapshot: "sections",
  schemaDiff: ["baseline", "target"],

  // Migration
  migrationRecord: ["version", "sql", "description", "rollbackSql"],
  migrationApply: ["version", "sql", "description", "rollbackSql"],
  migrationRollback: ["id", "version", "dryRun"],
  migrationHistory: ["status", "limit", "offset"],

  // Performance
  explainQuery: ["query", "parameters"],
  queryCost: ["query", "parameters"],
  indexHitRate: "table",
  detectSchemaRisks: "limit",
  detectBloatRisk: "limit",
  detectQueryAnomalies: ["table", "column", "threshold", "limit", "conditions"],

  // Monitoring
  walSize: "database",
  memoryUsage: "database",
  databaseStats: "database",
};

// =============================================================================
// Tool Name → Method Name Conversion
// =============================================================================

/**
 * Map group name to the prefix used in tool names.
 * Some groups use different prefixes.
 */
export const GROUP_PREFIX_MAP: Record<string, string> = {
  // Most groups: use group name as prefix after "sqlite_"
  // Example: sqlite_json_extract → group=json, prefix="json_"
  // Exceptions handled here:
  stats: "stats_",
  vector: "vector_",
  geo: "geo_",
  admin: "", // Admin tools have varied prefixes — handled case-by-case
  transactions: "transaction_", // sqlite_transaction_* → begin, commit, etc.
  introspection: "", // Introspection tools have varied prefixes
  migration: "migration_", // sqlite_migration_* → migration*
  codemode: "execute_",
};

/**
 * Groups where the prefix should be kept in the method name
 * (because it's semantically part of the method identity)
 */
export const KEEP_PREFIX_GROUPS = new Set(["stats", "admin", "migration"]);
