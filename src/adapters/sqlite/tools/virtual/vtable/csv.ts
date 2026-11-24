import * as fs from "node:fs";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { adminFs } from "../../../../../utils/annotations.js";
import {
  formatHandlerError,
  ExtensionNotAvailableError,
  ResourceNotFoundError,
  type ErrorResponse,
} from "../../../../../utils/errors/index.js";
import { isModuleAvailable, isCsvModuleAvailable } from "../analysis.js";
import {
  checkCsvAdminScope,
  validateCsvFilePathSecurity,
} from "./csv-path-security.js";
import {
  CreateCsvTableCodeModeValidationSchema,
  CreateCsvTableOutputSchema,
  CreateCsvTableSchema,
  CreateCsvTableValidationSchema,
} from "../../../schemas/virtual.js";
import {
  parseCsvTableInputs,
  fetchCsvAttachedDbNames,
  resolveCsvTargetSchemaAndTable,
  createAndVerifyCsvTable,
} from "./csv-helpers.js";

async function handleCreateCsvTable(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  const scopeError = checkCsvAdminScope(
    "Admin scope is required for creating CSV tables (modifies schema and reads filesystem)",
  );
  if (scopeError !== undefined) {
    return scopeError;
  }

  try {
    // [INVARIANT] Gate Code Mode container/quote/snake_case/coercion/swapping/
    // outer-quoted splitting heuristics behind context.isCodeMode === true.
    const input = isCodeMode
      ? CreateCsvTableCodeModeValidationSchema.parse(params)
      : CreateCsvTableValidationSchema.parse(params);

    const parsedInputs = parseCsvTableInputs(
      input.tableName,
      input.schema,
      isCodeMode,
    );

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

    if (!fs.existsSync(input.filePath) || !fs.statSync(input.filePath).isFile()) {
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

    const dbNames = await fetchCsvAttachedDbNames(adapter);
    const target = resolveCsvTargetSchemaAndTable(
      input,
      parsedInputs,
      dbNames,
      isCodeMode,
    );
    const { sql, columns } = await createAndVerifyCsvTable(
      adapter,
      target,
      input,
    );

    return {
      success: true,
      message: `Created CSV virtual table '${target.displayTable}'`,
      sql,
      columns,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createCsvTableTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_create_csv_table",
    description:
      "Create a virtual table from a CSV file. Requires the csv extension.",
    group: "admin",
    inputSchema: CreateCsvTableSchema,
    outputSchema: CreateCsvTableOutputSchema,
    requiredScopes: ["admin"],
    annotations: adminFs("Create CSV Table"),
    handler: (params: unknown, context: RequestContext) =>
      handleCreateCsvTable(adapter, params, context),
  };
}
