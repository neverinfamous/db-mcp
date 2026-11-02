import { z } from "zod";
import { ErrorFieldsMixin } from "./error-mixin.js";
import { isRecord } from "../../../utils/type-guards.js";
import { parseTableReference, unquoteIdentifier } from "../../../utils/index.js";
import { resolveAliasesMoved } from "../types.js";

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim();
    if (trimmed === "" || /^0[xXbBoO]/i.test(trimmed)) return val;
    const num = Number(trimmed);
    if (isNaN(num)) return val;
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
};

const coerceBoolean = (val: unknown): unknown => {
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  return val;
};

const stripNullOptionalFields = (
  val: unknown,
  keys: readonly string[],
): unknown => {
  if (!isRecord(val)) return val;
  const copy: Record<string, unknown> = { ...val };
  for (const k of keys) {
    if (copy[k] === null) {
      copy[k] = undefined;
    }
  }
  return copy;
};



/**
 * sqlite_list_virtual_tables output
 */
export const ListVirtualTablesOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
    virtualTables: z
      .array(
        z.object({
          schema: z.string().optional().describe("Database schema (e.g., 'main', 'temp', or attached database name)"),
          name: z.string(),
          module: z.string(),
          sql: z.string(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_virtual_table_info output
 */
export const VirtualTableInfoOutputSchema = z
  .object({
    success: z.boolean(),
    name: z.string().optional(),
    module: z.string().optional(),
    moduleAvailable: z.boolean().optional(),
    columns: z
      .array(
        z.object({
          name: z.string(),
          type: z.string(),
        }),
      )
      .optional(),
    sql: z.string().optional(),
    note: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_drop_virtual_table output
 */
export const DropVirtualTableOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_create_csv_table output
 */
export const CreateCsvTableOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
    columns: z.array(z.string()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_analyze_csv_schema output
 */
export const AnalyzeCsvSchemaOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    hasHeader: z.boolean().optional(),
    rowCount: z.number().optional(),
    columns: z
      .array(
        z.object({
          name: z.string(),
          inferredType: z.string(),
          nullCount: z.number(),
          sampleValues: z.array(z.string()),
        }),
      )
      .optional(),
    wasmLimitation: z.boolean().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_create_rtree_table output
 */
export const CreateRtreeTableOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
    columns: z.array(z.string()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_create_series_table output
 */
export const CreateSeriesTableOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    rowCount: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// =============================================================================
// Input Schemas
// =============================================================================



const dbStatOptionalKeys = [
  "table",
  "tableName",
  "table_name",
  "tbl",
  "target",
  "name",
  "schema",
  "database",
  "db",
  "alias",
  "summarize",
  "summary",
  "aggregate",
  "group",
  "limit",
  "maxRows",
  "max_rows",
  "max",
  "maxResults",
  "max_results",
  "excludeSystemTables",
  "exclude_system_tables",
  "excludeSystem",
  "exclude_system",
  "includeSystemTables",
  "include_system_tables",
  "includeSystem",
  "include_system",
] as const;

export const DbStatSchema = z.preprocess(
  (val) => {
    const stripped = stripNullOptionalFields(val ?? {}, dbStatOptionalKeys);
    if (isRecord(stripped)) {
      if (stripped["table_name"] === undefined) {
        delete stripped["table_name"];
      }
      const tableKeys = [
        "table",
        "tableName",
        "table_name",
        "tbl",
        "target",
        "name",
      ];
      const hasValidTable = tableKeys.some(
        (k) => typeof stripped[k] === "string" && stripped[k].trim() !== "",
      );
      if (hasValidTable) {
        for (const k of ["tableName", "table_name", "tbl", "target", "name"]) {
          if (typeof stripped[k] === "string" && stripped[k].trim() === "") {
            Reflect.deleteProperty(stripped, k);
          }
        }
      }
      const hasValidSchema = ["schema", "database", "db", "alias"].some(
        (k) => typeof stripped[k] === "string" && stripped[k].trim() !== "",
      );
      if (hasValidSchema || (hasValidTable && stripped["schema"] === undefined)) {
        for (const k of ["database", "db", "alias"]) {
          if (typeof stripped[k] === "string" && stripped[k].trim() === "") {
            Reflect.deleteProperty(stripped, k);
          }
        }
      }
    }
    const resolved = resolveAliasesMoved(stripped, {
      tableName: "table",
      table_name: "table",
      tbl: "table",
      target: "table",
      name: "table",
      database: "schema",
      db: "schema",
      alias: "schema",
      excludeSystem: "excludeSystemTables",
      exclude_system_tables: "excludeSystemTables",
      exclude_system: "excludeSystemTables",
      summary: "summarize",
      aggregate: "summarize",
      group: "summarize",
      maxRows: "limit",
      max_rows: "limit",
      max: "limit",
      maxResults: "limit",
      max_results: "limit",
    });
    if (isRecord(resolved)) {
      if (resolved["excludeSystemTables"] === undefined) {
        const inc =
          resolved["includeSystemTables"] ??
          resolved["include_system_tables"] ??
          resolved["includeSystem"] ??
          resolved["include_system"];
        if (inc !== undefined) {
          const coerced = coerceBoolean(inc);
          resolved["excludeSystemTables"] =
            typeof coerced === "boolean" ? !coerced : inc;
        }
      }
      delete resolved["includeSystemTables"];
      delete resolved["include_system_tables"];
      delete resolved["includeSystem"];
      delete resolved["include_system"];
      delete resolved["summary"];
      delete resolved["aggregate"];
      delete resolved["group"];
      delete resolved["maxRows"];
      delete resolved["max_rows"];
      delete resolved["max"];
      delete resolved["maxResults"];
      delete resolved["max_results"];
    }
    return resolved;
  },
  z
    .object({
      table: z
        .string()
        .trim()
        .min(1, "Table name cannot be empty")
        .max(100, "Table name exceeds maximum allowed length of 100 characters")
        .optional()
        .describe("Optional table name to filter"),
      tableName: z
        .string()
        .trim()
        .min(1, "Table name cannot be empty")
        .max(100, "Table name exceeds maximum allowed length of 100 characters")
        .optional()
        .describe("Alias for table"),
      tbl: z
        .string()
        .trim()
        .min(1, "Table name cannot be empty")
        .max(100, "Table name exceeds maximum allowed length of 100 characters")
        .optional()
        .describe("Alias for table"),
      target: z
        .string()
        .trim()
        .min(1, "Table name cannot be empty")
        .max(100, "Table name exceeds maximum allowed length of 100 characters")
        .optional()
        .describe("Alias for table"),
      name: z
        .string()
        .trim()
        .min(1, "Table name cannot be empty")
        .max(100, "Table name exceeds maximum allowed length of 100 characters")
        .optional()
        .describe("Alias for table"),
      schema: z
        .string()
        .trim()
        .min(1, "Schema name cannot be empty")
        .max(100, "Schema name exceeds maximum allowed length of 100 characters")
        .optional()
        .describe(
          "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
        ),
      database: z
        .string()
        .trim()
        .min(1, "Schema name cannot be empty")
        .max(100, "Schema name exceeds maximum allowed length of 100 characters")
        .optional()
        .describe("Alias for schema"),
      db: z
        .string()
        .trim()
        .min(1, "Schema name cannot be empty")
        .max(100, "Schema name exceeds maximum allowed length of 100 characters")
        .optional()
        .describe("Alias for schema"),
      alias: z
        .string()
        .trim()
        .min(1, "Schema name cannot be empty")
        .max(100, "Schema name exceeds maximum allowed length of 100 characters")
        .optional()
        .describe("Alias for schema"),
      summarize: z.preprocess(
        coerceBoolean,
        z
          .boolean()
          .optional()
          .default(true)
          .describe(
            "If true, return aggregated per-table stats instead of raw page-level data",
          ),
      ),
      limit: z.preprocess(
        coerceNumber,
        z
          .number()
          .int()
          .min(1, "Limit must be at least 1")
          .max(10000, "Limit cannot exceed 10000")
          .optional()
          .default(100)
          .describe("Maximum number of tables/pages to return (default: 100)"),
      ),
      excludeSystemTables: z.preprocess(
        coerceBoolean,
        z
          .boolean()
          .optional()
          .default(true)
          .describe(
            "Exclude SpatiaLite system tables and indexes from results (default: true). Set to false to include all tables.",
          ),
      ),
      excludeSystem: z.preprocess(
        coerceBoolean,
        z
          .boolean()
          .optional()
          .describe("Alias for excludeSystemTables"),
      ),
    })
    .strict(),
);

export const VacuumIntoSchema = z.object({
  into: z.string().optional().describe("Optional file path to vacuum into"),
}).strict();

const listVtablePatternField = z
  .string()
  .max(1000, "Pattern is too long")
  .optional();

const listVtableSchemaField = z
  .string()
  .trim()
  .min(1, "Schema name cannot be empty")
  .max(100, "Schema name exceeds maximum allowed length of 100 characters")
  .optional();

export const ListVirtualTablesSchema = z.preprocess(
  (val) =>
    stripNullOptionalFields(
      resolveAliasesMoved(val, {
        filter: "pattern",
        like: "pattern",
        query: "pattern",
        search: "pattern",
        name: "pattern",
        tableName: "pattern",
        table_name: "pattern",
        table: "pattern",
        where: "pattern",
        whereClause: "pattern",
        where_clause: "pattern",
        database: "schema",
        db: "schema",
        alias: "schema",
      }),
      [
        "pattern",
        "filter",
        "like",
        "query",
        "search",
        "name",
        "tableName",
        "table_name",
        "table",
        "where",
        "whereClause",
        "where_clause",
        "schema",
        "database",
        "db",
        "alias",
      ],
    ),
  z
    .object({
      pattern: listVtablePatternField.describe(
        "Optional LIKE pattern to filter",
      ),
      filter: listVtablePatternField.describe("Alias for pattern"),
      like: listVtablePatternField.describe("Alias for pattern"),
      query: listVtablePatternField.describe("Alias for pattern"),
      search: listVtablePatternField.describe("Alias for pattern"),
      name: listVtablePatternField.describe("Alias for pattern"),
      tableName: listVtablePatternField.describe("Alias for pattern"),
      table: listVtablePatternField.describe("Alias for pattern"),
      where: listVtablePatternField.describe("Alias for pattern"),
      whereClause: listVtablePatternField.describe("Alias for pattern"),
      schema: listVtableSchemaField.describe(
        "Optional database schema name to filter by (e.g., 'main', 'temp', or attached database alias)",
      ),
      database: listVtableSchemaField.describe("Alias for schema"),
      db: listVtableSchemaField.describe("Alias for schema"),
      alias: listVtableSchemaField.describe("Alias for schema"),
    })
    .strict(),
);

const vtableNameField = z
  .string()
  .trim()
  .min(1, "Table name cannot be empty")
  .max(100, "Table name exceeds maximum allowed length of 100 characters");

const vtableTableAliasKeys = [
  "table_name",
  "table",
  "tbl",
  "name",
  "vtable",
  "virtualTable",
  "virtual_table",
  "target",
] as const;

const stripBlankVtableOptionalAliases = (
  val: unknown,
  tableAliasKeys: readonly string[] = vtableTableAliasKeys,
  primaryTableKey = "tableName",
): unknown => {
  if (!isRecord(val)) return val;
  const copy: Record<string, unknown> = { ...val };
  const allTableKeys = [primaryTableKey, ...tableAliasKeys];
  const hasValidTable = allTableKeys.some(
    (k) => typeof copy[k] === "string" && copy[k].trim() !== "",
  );
  if (hasValidTable) {
    for (const k of tableAliasKeys) {
      if (typeof copy[k] === "string" && copy[k].trim() === "") {
        Reflect.deleteProperty(copy, k);
      }
    }
  }
  const hasValidSchema = ["schema", "database", "db", "alias"].some(
    (k) => typeof copy[k] === "string" && copy[k].trim() !== "",
  );
  if (hasValidSchema || (hasValidTable && copy["schema"] === undefined)) {
    for (const k of ["database", "db", "alias"]) {
      if (typeof copy[k] === "string" && copy[k].trim() === "") {
        Reflect.deleteProperty(copy, k);
      }
    }
  }
  return copy;
};

export const VirtualTableInfoSchema = z.preprocess(
  (val) =>
    stripNullOptionalFields(
      resolveAliasesMoved(
        stripBlankVtableOptionalAliases(
          stripNullOptionalFields(val, [
            "tableName",
            ...vtableTableAliasKeys,
            "schema",
            "database",
            "db",
            "alias",
          ]),
        ),
        {
          table_name: "tableName",
          table: "tableName",
          tbl: "tableName",
          name: "tableName",
          vtable: "tableName",
          virtualTable: "tableName",
          virtual_table: "tableName",
          target: "tableName",
          database: "schema",
          db: "schema",
          alias: "schema",
        },
      ),
      [
        "tableName",
        ...vtableTableAliasKeys,
        "schema",
        "database",
        "db",
        "alias",
      ],
    ),
  z
    .object({
      tableName: vtableNameField.describe("Name of the virtual table"),
      table: vtableNameField.optional().describe("Alias for tableName"),
      tbl: vtableNameField.optional().describe("Alias for tableName"),
      name: vtableNameField.optional().describe("Alias for tableName"),
      vtable: vtableNameField.optional().describe("Alias for tableName"),
      virtualTable: vtableNameField.optional().describe("Alias for tableName"),
      target: vtableNameField.optional().describe("Alias for tableName"),
      schema: listVtableSchemaField.describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
      database: listVtableSchemaField.describe("Alias for schema"),
      db: listVtableSchemaField.describe("Alias for schema"),
      alias: listVtableSchemaField.describe("Alias for schema"),
    })
    .strict(),
);

export const DropVirtualTableSchema = z.preprocess(
  (val) =>
    stripNullOptionalFields(
      resolveAliasesMoved(
        stripBlankVtableOptionalAliases(
          stripNullOptionalFields(val, [
            "tableName",
            ...vtableTableAliasKeys,
            "schema",
            "database",
            "db",
            "alias",
            "ifExists",
            "if_exists",
            "ignoreMissing",
            "ignore_missing",
          ]),
        ),
        {
          table_name: "tableName",
          table: "tableName",
          tbl: "tableName",
          name: "tableName",
          vtable: "tableName",
          virtualTable: "tableName",
          virtual_table: "tableName",
          target: "tableName",
          database: "schema",
          db: "schema",
          alias: "schema",
          if_exists: "ifExists",
          ignoreMissing: "ifExists",
          ignore_missing: "ifExists",
        },
      ),
      [
        "tableName",
        ...vtableTableAliasKeys,
        "schema",
        "database",
        "db",
        "alias",
        "ifExists",
        "if_exists",
        "ignoreMissing",
        "ignore_missing",
      ],
    ),
  z
    .object({
      tableName: vtableNameField.describe("Name of the virtual table to drop"),
      table: vtableNameField.optional().describe("Alias for tableName"),
      tbl: vtableNameField.optional().describe("Alias for tableName"),
      name: vtableNameField.optional().describe("Alias for tableName"),
      vtable: vtableNameField.optional().describe("Alias for tableName"),
      virtualTable: vtableNameField.optional().describe("Alias for tableName"),
      target: vtableNameField.optional().describe("Alias for tableName"),
      schema: listVtableSchemaField.describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
      database: listVtableSchemaField.describe("Alias for schema"),
      db: listVtableSchemaField.describe("Alias for schema"),
      alias: listVtableSchemaField.describe("Alias for schema"),
      ifExists: z.preprocess(
        coerceBoolean,
        z
          .boolean()
          .optional()
          .default(false)
          .describe("If true, do not error if the virtual table does not exist"),
      ),
      ignoreMissing: z.preprocess(
        coerceBoolean,
        z.boolean().optional().describe("Alias for ifExists"),
      ),
    })
    .strict(),
);

const csvFilePathField = z
  .string()
  .trim()
  .min(1, "File path cannot be empty");

const csvDelimiterBase = z
  .string()
  .length(1, "Delimiter must be exactly one character")
  .regex(
    /^[\t\x20\x21\x23-\x26\x28-\x7E]$/,
    "Delimiter must be a printable ASCII character or tab (excluding single and double quotes)",
  );

const coerceDelimiter = (val: unknown): unknown => {
  if (typeof val === "string") {
    const unwrapped =
      val.length >= 3 &&
      ((val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'")) ||
        (val.startsWith("`") && val.endsWith("`")))
        ? val.slice(1, -1)
        : val;
    if (unwrapped === "\\t") return "\t";
    return unwrapped;
  }
  return val;
};

export const CreateCsvTableSchema = z.preprocess(
  (val) =>
    stripNullOptionalFields(
      resolveAliasesMoved(val, {
        table_name: "tableName",
        table: "tableName",
        tbl: "tableName",
        name: "tableName",
        vtable: "tableName",
        virtualTable: "tableName",
        virtual_table: "tableName",
        target: "tableName",
        database: "schema",
        db: "schema",
        alias: "schema",
        file_path: "filePath",
        filepath: "filePath",
        path: "filePath",
        file: "filePath",
        has_header: "header",
        hasHeader: "header",
        sep: "delimiter",
        separator: "delimiter",
      }),
      [
        "table_name",
        "table",
        "tbl",
        "name",
        "vtable",
        "virtualTable",
        "virtual_table",
        "target",
        "schema",
        "database",
        "db",
        "alias",
        "file_path",
        "filepath",
        "path",
        "file",
        "header",
        "hasHeader",
        "has_header",
        "delimiter",
        "sep",
        "separator",
      ],
    ),
  z
    .object({
      tableName: vtableNameField.describe("Name for the virtual table"),
      table: vtableNameField.optional().describe("Alias for tableName"),
      tbl: vtableNameField.optional().describe("Alias for tableName"),
      name: vtableNameField.optional().describe("Alias for tableName"),
      vtable: vtableNameField.optional().describe("Alias for tableName"),
      virtualTable: vtableNameField.optional().describe("Alias for tableName"),
      target: vtableNameField.optional().describe("Alias for tableName"),
      schema: listVtableSchemaField.describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
      database: listVtableSchemaField.describe("Alias for schema"),
      db: listVtableSchemaField.describe("Alias for schema"),
      alias: listVtableSchemaField.describe("Alias for schema"),
      filePath: csvFilePathField.describe("Path to the CSV file"),
      filepath: csvFilePathField.optional().describe("Alias for filePath"),
      path: csvFilePathField.optional().describe("Alias for filePath"),
      file: csvFilePathField.optional().describe("Alias for filePath"),
      header: z.preprocess(
        coerceBoolean,
        z.boolean().optional().default(true).describe("First row is header"),
      ),
      hasHeader: z.preprocess(
        coerceBoolean,
        z.boolean().optional().describe("Alias for header"),
      ),
      delimiter: z.preprocess(
        coerceDelimiter,
        csvDelimiterBase.optional().default(",").describe("Column delimiter"),
      ),
      sep: z.preprocess(
        coerceDelimiter,
        csvDelimiterBase.optional().describe("Alias for delimiter"),
      ),
      separator: z.preprocess(
        coerceDelimiter,
        csvDelimiterBase.optional().describe("Alias for delimiter"),
      ),
    })
    .strict(),
);

const csvSampleRowsBase = z
  .number()
  .int()
  .min(1, "sampleRows must be at least 1")
  .max(1000, "sampleRows cannot exceed 1000");

export const AnalyzeCsvSchemaSchema = z.preprocess(
  (val) =>
    stripNullOptionalFields(
      resolveAliasesMoved(val, {
        file_path: "filePath",
        filepath: "filePath",
        path: "filePath",
        file: "filePath",
        has_header: "header",
        hasHeader: "header",
        sample_rows: "sampleRows",
        sampleSize: "sampleRows",
        sample_size: "sampleRows",
        limit: "sampleRows",
        maxRows: "sampleRows",
        max_rows: "sampleRows",
        sep: "delimiter",
        separator: "delimiter",
      }),
      [
        "file_path",
        "filepath",
        "path",
        "file",
        "header",
        "hasHeader",
        "has_header",
        "sampleRows",
        "sample_rows",
        "sampleSize",
        "sample_size",
        "limit",
        "maxRows",
        "max_rows",
        "delimiter",
        "sep",
        "separator",
      ],
    ),
  z
    .object({
      filePath: csvFilePathField.describe("Path to the CSV file"),
      filepath: csvFilePathField.optional().describe("Alias for filePath"),
      path: csvFilePathField.optional().describe("Alias for filePath"),
      file: csvFilePathField.optional().describe("Alias for filePath"),
      header: z.preprocess(
        coerceBoolean,
        z.boolean().optional().default(true).describe("First row is header"),
      ),
      hasHeader: z.preprocess(
        coerceBoolean,
        z.boolean().optional().describe("Alias for header"),
      ),
      sampleRows: z.preprocess(
        coerceNumber,
        csvSampleRowsBase
          .optional()
          .default(100)
          .describe("Rows to sample (1-1000)"),
      ),
      sampleSize: z.preprocess(
        coerceNumber,
        csvSampleRowsBase.optional().describe("Alias for sampleRows"),
      ),
      limit: z.preprocess(
        coerceNumber,
        csvSampleRowsBase.optional().describe("Alias for sampleRows"),
      ),
      maxRows: z.preprocess(
        coerceNumber,
        csvSampleRowsBase.optional().describe("Alias for sampleRows"),
      ),
      delimiter: z.preprocess(
        coerceDelimiter,
        csvDelimiterBase.optional().default(",").describe("Column delimiter"),
      ),
      sep: z.preprocess(
        coerceDelimiter,
        csvDelimiterBase.optional().describe("Alias for delimiter"),
      ),
      separator: z.preprocess(
        coerceDelimiter,
        csvDelimiterBase.optional().describe("Alias for delimiter"),
      ),
    })
    .strict(),
);

const rtreeDimensionsBase = z
  .number()
  .int()
  .min(1, "Dimensions must be at least 1")
  .max(5, "Dimensions cannot exceed 5");

const vtableColumnField = z
  .string()
  .trim()
  .min(1, "Column name cannot be empty")
  .max(100, "Column name exceeds maximum allowed length of 100 characters");

const deriveTableFromDottedCol = (
  val: unknown,
  colKey: "idColumn" | "columnName",
): unknown => {
  if (!isRecord(val) || val["tableName"] !== undefined) return val;
  const rawCol = val[colKey];
  if (typeof rawCol !== "string") return val;
  const trimmed = rawCol.trim();
  const unquoted = unquoteIdentifier(trimmed);
  const candidate =
    parseTableReference(trimmed).schema !== undefined ? trimmed : unquoted;
  const parsed = parseTableReference(candidate);
  if (
    parsed.schema !== undefined &&
    parsed.schema.trim() !== "" &&
    parsed.table.trim() !== ""
  ) {
    const innerParsed = parseTableReference(parsed.table);
    if (
      innerParsed.schema !== undefined &&
      innerParsed.schema.trim() !== "" &&
      innerParsed.table.trim() !== ""
    ) {
      return {
        ...val,
        ...(val["schema"] === undefined
          ? { schema: parsed.schema.trim() }
          : {}),
        tableName: innerParsed.schema.trim(),
        [colKey]: innerParsed.table.trim(),
      };
    }
    return {
      ...val,
      tableName: parsed.schema.trim(),
      [colKey]: parsed.table.trim(),
    };
  }
  return val;
};

export const CreateRtreeTableSchema = z.preprocess(
  (val) =>
    deriveTableFromDottedCol(
      stripNullOptionalFields(
        resolveAliasesMoved(val, {
          table_name: "tableName",
          table: "tableName",
          tbl: "tableName",
          name: "tableName",
          vtable: "tableName",
          virtualTable: "tableName",
          virtual_table: "tableName",
          target: "tableName",
          database: "schema",
          db: "schema",
          alias: "schema",
          dims: "dimensions",
          dimension: "dimensions",
          dim: "dimensions",
          id_column: "idColumn",
          idCol: "idColumn",
          id_col: "idColumn",
          id: "idColumn",
          pk: "idColumn",
          primaryKey: "idColumn",
          primary_key: "idColumn",
          column: "idColumn",
          columnName: "idColumn",
          column_name: "idColumn",
          col: "idColumn",
          colName: "idColumn",
          col_name: "idColumn",
          field: "idColumn",
        }),
        [
          "table_name",
          "table",
          "tbl",
          "name",
          "vtable",
          "virtualTable",
          "virtual_table",
          "target",
          "schema",
          "database",
          "db",
          "alias",
          "dimensions",
          "dims",
          "dimension",
          "dim",
          "idColumn",
          "id_column",
          "idCol",
          "id_col",
          "id",
          "pk",
          "primaryKey",
          "primary_key",
          "column",
          "columnName",
          "column_name",
          "col",
          "colName",
          "col_name",
          "field",
        ],
      ),
      "idColumn",
    ),
  z
    .object({
      tableName: vtableNameField.describe("Name for the R-Tree table"),
      table: vtableNameField.optional().describe("Alias for tableName"),
      tbl: vtableNameField.optional().describe("Alias for tableName"),
      name: vtableNameField.optional().describe("Alias for tableName"),
      vtable: vtableNameField.optional().describe("Alias for tableName"),
      virtualTable: vtableNameField.optional().describe("Alias for tableName"),
      target: vtableNameField.optional().describe("Alias for tableName"),
      schema: listVtableSchemaField.describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
      database: listVtableSchemaField.describe("Alias for schema"),
      db: listVtableSchemaField.describe("Alias for schema"),
      alias: listVtableSchemaField.describe("Alias for schema"),
      dimensions: z.preprocess(
        coerceNumber,
        rtreeDimensionsBase
          .optional()
          .default(2)
          .describe("Number of dimensions (1-5)"),
      ),
      dims: z.preprocess(
        coerceNumber,
        rtreeDimensionsBase.optional().describe("Alias for dimensions"),
      ),
      dimension: z.preprocess(
        coerceNumber,
        rtreeDimensionsBase.optional().describe("Alias for dimensions"),
      ),
      dim: z.preprocess(
        coerceNumber,
        rtreeDimensionsBase.optional().describe("Alias for dimensions"),
      ),
      idColumn: vtableColumnField
        .optional()
        .default("id")
        .describe("ID column name"),
      idCol: vtableColumnField.optional().describe("Alias for idColumn"),
      id: vtableColumnField.optional().describe("Alias for idColumn"),
      pk: vtableColumnField.optional().describe("Alias for idColumn"),
      primaryKey: vtableColumnField.optional().describe("Alias for idColumn"),
      column: vtableColumnField.optional().describe("Alias for idColumn"),
      columnName: vtableColumnField.optional().describe("Alias for idColumn"),
      col: vtableColumnField.optional().describe("Alias for idColumn"),
      colName: vtableColumnField.optional().describe("Alias for idColumn"),
      field: vtableColumnField.optional().describe("Alias for idColumn"),
    })
    .strict(),
);

const seriesStepBase = z
  .number()
  .int()
  .refine((val) => val !== 0, { message: "Step cannot be zero" });

export const CreateSeriesTableSchema = z.preprocess(
  (val) =>
    deriveTableFromDottedCol(
      stripNullOptionalFields(
        resolveAliasesMoved(val, {
          table_name: "tableName",
          table: "tableName",
          tbl: "tableName",
          name: "tableName",
          vtable: "tableName",
          virtualTable: "tableName",
          virtual_table: "tableName",
          target: "tableName",
          database: "schema",
          db: "schema",
          alias: "schema",
          from: "start",
          to: "stop",
          end: "stop",
          increment: "step",
          by: "step",
          stepSize: "step",
          step_size: "step",
          column_name: "columnName",
          column: "columnName",
          col: "columnName",
          colName: "columnName",
          col_name: "columnName",
          field: "columnName",
          idColumn: "columnName",
          id_column: "columnName",
          idCol: "columnName",
          id_col: "columnName",
          id: "columnName",
          pk: "columnName",
          primaryKey: "columnName",
          primary_key: "columnName",
        }),
        [
          "table_name",
          "table",
          "tbl",
          "name",
          "vtable",
          "virtualTable",
          "virtual_table",
          "target",
          "schema",
          "database",
          "db",
          "alias",
          "from",
          "to",
          "end",
          "step",
          "increment",
          "by",
          "stepSize",
          "step_size",
          "columnName",
          "column_name",
          "column",
          "col",
          "colName",
          "col_name",
          "field",
          "idColumn",
          "id_column",
          "idCol",
          "id_col",
          "id",
          "pk",
          "primaryKey",
          "primary_key",
        ],
      ),
      "columnName",
    ),
  z
    .object({
      tableName: vtableNameField.describe("Name for the series table"),
      table: vtableNameField.optional().describe("Alias for tableName"),
      tbl: vtableNameField.optional().describe("Alias for tableName"),
      name: vtableNameField.optional().describe("Alias for tableName"),
      vtable: vtableNameField.optional().describe("Alias for tableName"),
      virtualTable: vtableNameField.optional().describe("Alias for tableName"),
      target: vtableNameField.optional().describe("Alias for tableName"),
      schema: listVtableSchemaField.describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
      database: listVtableSchemaField.describe("Alias for schema"),
      db: listVtableSchemaField.describe("Alias for schema"),
      alias: listVtableSchemaField.describe("Alias for schema"),
      start: z.preprocess(coerceNumber, z.number().int().describe("Start value")),
      from: z.preprocess(
        coerceNumber,
        z.number().int().optional().describe("Alias for start"),
      ),
      stop: z.preprocess(coerceNumber, z.number().int().describe("Stop value")),
      to: z.preprocess(
        coerceNumber,
        z.number().int().optional().describe("Alias for stop"),
      ),
      end: z.preprocess(
        coerceNumber,
        z.number().int().optional().describe("Alias for stop"),
      ),
      step: z.preprocess(
        coerceNumber,
        seriesStepBase.optional().default(1).describe("Step value"),
      ),
      increment: z.preprocess(
        coerceNumber,
        seriesStepBase.optional().describe("Alias for step"),
      ),
      by: z.preprocess(
        coerceNumber,
        seriesStepBase.optional().describe("Alias for step"),
      ),
      stepSize: z.preprocess(
        coerceNumber,
        seriesStepBase.optional().describe("Alias for step"),
      ),
      columnName: vtableColumnField
        .optional()
        .default("value")
        .describe("Column name"),
      column: vtableColumnField.optional().describe("Alias for columnName"),
      col: vtableColumnField.optional().describe("Alias for columnName"),
      colName: vtableColumnField.optional().describe("Alias for columnName"),
      field: vtableColumnField.optional().describe("Alias for columnName"),
      idColumn: vtableColumnField.optional().describe("Alias for columnName"),
      idCol: vtableColumnField.optional().describe("Alias for columnName"),
      id: vtableColumnField.optional().describe("Alias for columnName"),
      pk: vtableColumnField.optional().describe("Alias for columnName"),
      primaryKey: vtableColumnField.optional().describe("Alias for columnName"),
    })
    .strict(),
);

// =============================================================================
// Types
// =============================================================================

export type DbStatInput = z.infer<typeof DbStatSchema>;
export type VacuumIntoInput = z.infer<typeof VacuumIntoSchema>;
export type ListVirtualTablesInput = z.infer<typeof ListVirtualTablesSchema>;
export type VirtualTableInfoInput = z.infer<typeof VirtualTableInfoSchema>;
export type DropVirtualTableInput = z.infer<typeof DropVirtualTableSchema>;
export type CreateCsvTableInput = z.infer<typeof CreateCsvTableSchema>;
export type AnalyzeCsvSchemaInput = z.infer<typeof AnalyzeCsvSchemaSchema>;
export type CreateRtreeTableInput = z.infer<typeof CreateRtreeTableSchema>;
export type CreateSeriesTableInput = z.infer<typeof CreateSeriesTableSchema>;

const DbstatObjectSchema = z.object({
  name: z.string(),
  pageCount: z.number(),
  totalPayload: z.number(),
  totalUnused: z.number(),
  totalCells: z.number(),
  maxPayload: z.number(),
});

export const DbstatOutputSchema = z
  .object({
    success: z.boolean(),
    // Summarized mode
    summarized: z.boolean().optional(),
    objectCount: z.number().optional(),
    objects: z.array(DbstatObjectSchema).optional(),
    // Raw mode
    rowCount: z.number().optional(),
    stats: z.array(z.record(z.string(), z.unknown())).optional(),
    // Fallback mode
    pageCount: z.number().optional(),
    tableCount: z.number().optional(),
    table: z.string().optional(),
    estimatedPages: z.number().optional(),
    totalDatabasePages: z.number().optional(),
    // Shared
    message: z.string().optional(),
    note: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);
