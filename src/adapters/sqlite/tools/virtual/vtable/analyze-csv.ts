import * as fs from "node:fs";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnlyFs } from "../../../../../utils/annotations.js";
import {
  formatHandlerError,
  ExtensionNotAvailableError,
  ResourceNotFoundError,
  ValidationError,
  type ErrorResponse,
} from "../../../../../utils/errors/index.js";
import { runAllowingTempAnalysisInReadonly } from "../../../../../codemode/readonly-context.js";
import { isModuleAvailable, isCsvModuleAvailable } from "../analysis.js";
import {
  checkCsvAdminScope,
  validateCsvFilePathSecurity,
} from "./csv-path-security.js";
import {
  AnalyzeCsvSchemaCodeModeValidationSchema,
  AnalyzeCsvSchemaOutputSchema,
  AnalyzeCsvSchemaSchema,
  AnalyzeCsvSchemaValidationSchema,
  type AnalyzeCsvSchemaInput,
} from "../../../schemas/virtual.js";

interface CsvColumnStats {
  name: string;
  inferredType: string;
  nullCount: number;
  sampleValues: string[];
}

function classifyCsvValue(trimmed: string): "int" | "float" | "text" {
  if (/^[+-]?\d+$/.test(trimmed)) {
    try {
      const bigVal = BigInt(trimmed);
      if (
        bigVal >= -9223372036854775808n &&
        bigVal <= 9223372036854775807n
      ) {
        return "int";
      }
    } catch {
      // Exceeds 64-bit signed integer; keep as TEXT
    }
    return "text";
  }
  if (
    /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed) &&
    Number.isFinite(Number(trimmed))
  ) {
    return "float";
  }
  return "text";
}

function inferCsvColumnStats(
  columnNames: string[],
  sampleRows: Record<string, unknown>[],
): CsvColumnStats[] {
  return columnNames.map((name) => {
    let nullCount = 0;
    let intCount = 0;
    let floatCount = 0;
    const samples: string[] = [];
    const lookupKey =
      name === "__proto__" &&
      Object.hasOwn(sampleRows[0] ?? {}, "__mcp_proto_col__")
        ? "__mcp_proto_col__"
        : name;

    for (const row of sampleRows) {
      const val = Object.hasOwn(row, lookupKey) ? row[lookupKey] : null;
      const strVal =
        val === null || val === undefined
          ? ""
          : typeof val === "string"
            ? val
            : JSON.stringify(val);

      if (val === null || val === undefined || strVal === "") {
        nullCount++;
        continue;
      }
      if (samples.length < 3) samples.push(strVal);
      const kind = classifyCsvValue(strVal.trim());
      if (kind === "int") intCount++;
      else if (kind === "float") floatCount++;
    }

    const total = sampleRows.length - nullCount;
    let inferredType = "TEXT";
    if (total > 0) {
      if (intCount === total) inferredType = "INTEGER";
      else if (floatCount === total || intCount + floatCount === total) {
        inferredType = "REAL";
      }
    }

    return { name, inferredType, nullCount, sampleValues: samples };
  });
}

async function runAnalyzeCsvRead(
  adapter: SqliteAdapter,
  sql: string,
): Promise<{ rows?: Record<string, unknown>[] }> {
  return (
    (await adapter.executeReadQuery(sql)) ??
    (await adapter.executeWriteQuery(sql))
  );
}

async function setupTempCsvAnalysisTable(
  adapter: SqliteAdapter,
  input: AnalyzeCsvSchemaInput,
  tempName: string,
): Promise<void> {
  const options = [
    `filename="${input.filePath.replace(/"/g, '""')}"`,
    input.header ? "header=yes" : "header=no",
  ];
  if (input.delimiter !== ",") {
    options.push(`delimiter="${input.delimiter.replace(/"/g, '""')}"`);
  }

  try {
    await runAllowingTempAnalysisInReadonly(() =>
      adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE temp."${tempName}" USING csv(${options.join(", ")})`,
      ),
    );
  } catch (error: unknown) {
    if (
      error instanceof Error &&
      error.message.includes("vtable constructor failed")
    ) {
      throw new ValidationError(
        "Virtual table construction failed. The CSV file is likely completely empty, has duplicate column headers, or is severely malformed.",
        "VTABLE_CREATION_FAILED",
        {
          cause: error,
          suggestion:
            "Verify the CSV file is non-empty, has unique column headers (or set header: false), and uses valid CSV formatting.",
        },
      );
    }
    throw error;
  }
}

function wrapCsvParseError(error: unknown): never {
  if (
    error instanceof Error &&
    (error.message.includes("SQL logic error") ||
      error.message.includes("CSV error") ||
      error.message.includes("invalid UTF8"))
  ) {
    throw new ValidationError(
      "Failed to parse CSV file: the file may be malformed or use an inconsistent number of columns.",
      "CSV_PARSE_FAILED",
      {
        cause: error,
        suggestion:
          "Ensure all rows match the header column count, quotes are balanced, and the delimiter matches the file.",
      },
    );
  }
  throw error;
}

async function queryTempCsvStats(
  adapter: SqliteAdapter,
  input: AnalyzeCsvSchemaInput,
  tempName: string,
  fileSize: number,
): Promise<{ columns: CsvColumnStats[]; rowCount?: number }> {
  const colResult = await runAnalyzeCsvRead(
    adapter,
    `PRAGMA temp.table_info("${tempName}")`,
  );
  const columnNames = (colResult.rows ?? []).map((row) => {
    const name = row["name"];
    const cid = row["cid"];
    if (typeof name === "string") return name;
    return `col${typeof cid === "number" ? cid : 0}`;
  });

  const sampleSelectSql = columnNames.includes("__proto__")
    ? `SELECT *, "__proto__" AS "__mcp_proto_col__" FROM temp."${tempName}" LIMIT ${input.sampleRows}`
    : `SELECT * FROM temp."${tempName}" LIMIT ${input.sampleRows}`;

  let sampleResult: { rows?: Record<string, unknown>[] };
  try {
    sampleResult = await runAnalyzeCsvRead(adapter, sampleSelectSql);
  } catch (error: unknown) {
    wrapCsvParseError(error);
  }

  const columns = inferCsvColumnStats(columnNames, sampleResult.rows ?? []);
  const MAX_SIZE_FOR_COUNT = 50 * 1024 * 1024; // 50MB
  let rowCount: number | undefined;

  if (fileSize <= MAX_SIZE_FOR_COUNT) {
    let countResult: { rows?: Record<string, unknown>[] };
    try {
      countResult = await runAnalyzeCsvRead(
        adapter,
        `SELECT COUNT(*) as cnt FROM temp."${tempName}"`,
      );
    } catch (error: unknown) {
      wrapCsvParseError(error);
    }
    rowCount =
      typeof countResult.rows?.[0]?.["cnt"] === "number"
        ? countResult.rows[0]["cnt"]
        : 0;
  }

  return rowCount !== undefined ? { columns, rowCount } : { columns };
}

async function handleAnalyzeCsvSchema(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  const scopeError = checkCsvAdminScope(
    "Admin scope is required for CSV analysis (modifies schema and reads filesystem)",
  );
  if (scopeError !== undefined) {
    return scopeError;
  }

  let tempName: string | undefined;
  try {
    // [INVARIANT] Gate Code Mode container/quote/snake_case/coercion heuristics
    // behind context.isCodeMode === true so direct MCP calls validate literally.
    const input = isCodeMode
      ? AnalyzeCsvSchemaCodeModeValidationSchema.parse(params)
      : AnalyzeCsvSchemaValidationSchema.parse(params);

    validateCsvFilePathSecurity(adapter, input.filePath);

    const { available: csvAvailable } = await isCsvModuleAvailable(adapter);
    if (!csvAvailable) {
      const isWasm = !(await isModuleAvailable(adapter, "rtree"));
      throw new ExtensionNotAvailableError("csv", {
        suggestion: isWasm
          ? "CSV extension not available in WASM mode. Use native SQLite with the csv extension."
          : "CSV extension not available. Load the csv/xsv extension using --csv flag or set CSV_EXTENSION_PATH.",
        details: { wasmLimitation: isWasm },
      });
    }

    // [INVARIANT] Single-shot pre-flight stat keeps sync `fs.statSync` so
    // `vtable.test.ts` `node:fs` mocks remain compatible without `fs.promises.stat`.
    const fileStats = fs.statSync(input.filePath, { throwIfNoEntry: false });
    if (!fileStats?.isFile()) {
      throw new ResourceNotFoundError(
        `File not found or is a directory: ${input.filePath}`,
        "FILE_NOT_FOUND",
        {
          resourceType: "file",
          resourceName: input.filePath,
          suggestion:
            "Verify the absolute path exists, is a file, and is readable.",
        },
      );
    }

    tempName = `_csv_analyze_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    await setupTempCsvAnalysisTable(adapter, input, tempName);
    const { columns, rowCount } = await queryTempCsvStats(
      adapter,
      input,
      tempName,
      fileStats.size,
    );

    return {
      success: true,
      hasHeader: input.header,
      ...(rowCount !== undefined ? { rowCount } : {}),
      columns,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  } finally {
    if (tempName) {
      try {
        await runAllowingTempAnalysisInReadonly(() =>
          adapter.executeWriteQuery(
            `DROP TABLE IF EXISTS temp."${tempName}"`,
          ),
        );
      } catch {
        /* ignore */
      }
    }
  }
}

export function createAnalyzeCsvSchemaTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_analyze_csv_schema",
    description:
      "Analyze a CSV file structure and infer column types. Uses a temporary virtual table.",
    group: "admin",
    inputSchema: AnalyzeCsvSchemaSchema,
    outputSchema: AnalyzeCsvSchemaOutputSchema,
    requiredScopes: ["admin"],
    annotations: readOnlyFs("Analyze CSV Schema"),
    handler: (params: unknown, context: RequestContext) =>
      handleAnalyzeCsvSchema(adapter, params, context),
  };
}
