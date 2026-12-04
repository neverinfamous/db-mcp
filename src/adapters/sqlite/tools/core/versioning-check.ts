import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ConfigurationError,
} from "../../../../utils/errors/index.js";
import { resolveConvenienceTableTarget } from "./convenience-schemas.js";
import { isSpatialiteSystemTable } from "../schema/system-filters.js";
import type { z } from "zod";
import {
  CheckVersionCodeModeValidationSchema,
  CheckVersionSchema,
  CheckVersionValidationSchema,
  CheckVersionOutputSchema,
  type CheckVersionDirectPostPreprocessSchema,
  type CheckVersionInput,
} from "../../schemas/core.js";
import {
  preprocessVersioningParams,
  resolveVersioningTableTargetInput,
  validateVersioningColumnMetadata,
  resolveVersioningRowTargetAndWhere,
} from "./versioning-helpers.js";

type CheckVersionParsedInput =
  | CheckVersionInput
  | z.infer<typeof CheckVersionDirectPostPreprocessSchema>;

async function validateStandardTableForCheck(
  adapter: SqliteAdapter,
  table: string,
  schema: string,
  inputTable: string,
): Promise<ReturnType<typeof formatHandlerError> | null> {
  if (/^sqlite_/i.test(table) || isSpatialiteSystemTable(table)) {
    return formatHandlerError(
      new ConfigurationError(
        `Cannot check version on a system table ('${inputTable}'). Versioning is only supported on standard tables.`,
      ),
    );
  }
  const tableCheck = await adapter.executeReadQuery(
    "SELECT type FROM pragma_table_list(?) WHERE LOWER(schema) = LOWER(?) LIMIT 1",
    [table, schema],
  );
  const tableType = tableCheck.rows?.[0]?.["type"];
  if (
    tableType === "view" ||
    tableType === "virtual" ||
    tableType === "shadow"
  ) {
    return formatHandlerError(
      new ConfigurationError(
        `Cannot check version on a ${tableType} ('${inputTable}'). Versioning is only supported on standard tables.`,
      ),
    );
  }
  return null;
}

function formatMissingRowResourceName(input: CheckVersionParsedInput): string {
  if (input.rowId !== undefined) return String(input.rowId);
  if (input.conditions && input.conditions.length > 0) {
    return input.conditions
      .map((c) => `${c.column}${c.operator}${String(c.value)}`)
      .join(" AND ");
  }
  return input.whereClause ?? "unknown";
}

async function executeCheckVersionLookup(
  adapter: SqliteAdapter,
  input: CheckVersionParsedInput,
  target: { safeTable: string; schema: string; table: string },
  isCodeMode: boolean,
): Promise<unknown> {
  const typeErr = await validateStandardTableForCheck(
    adapter,
    target.table,
    target.schema,
    input.table,
  );
  if (typeErr !== null) return typeErr;

  const metaRes = await validateVersioningColumnMetadata(
    adapter,
    input.table,
    target.table,
    target.schema,
  );
  if (!metaRes.ok) return metaRes.errorResponse;

  const whereRes = await resolveVersioningRowTargetAndWhere(
    adapter,
    input,
    target,
    metaRes.pragmaRows,
    "check version on",
    isCodeMode,
  );
  if (!whereRes.ok) return whereRes.errorResponse;

  const sql = `SELECT * FROM ${target.safeTable} WHERE ${whereRes.whereSql} LIMIT 1`;
  const result = await adapter.executeReadQuery(sql, whereRes.whereParams);
  const row = result.rows?.[0];
  if (!row) {
    return formatHandlerError(
      new ResourceNotFoundError(
        `Row not found in table '${input.table}' matching the provided conditions`,
        "RESOURCE_NOT_FOUND",
        {
          resourceType: "row",
          resourceName: formatMissingRowResourceName(input),
        },
      ),
    );
  }

  const versionKey = Object.keys(row).find(
    (k) => k.toLowerCase() === "_version",
  );
  if (
    versionKey !== undefined &&
    typeof row[versionKey] === "number" &&
    Number.isSafeInteger(row[versionKey])
  ) {
    return { success: true, version: row[versionKey], row };
  }
  return formatHandlerError(
    new ConfigurationError(
      `Table '${input.table}' has a corrupted _version column (expected integer number).`,
    ),
  );
}

async function handleCheckVersion(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input: CheckVersionParsedInput;
  try {
    // [INVARIANT] Gate Code Mode container/swapped-schema/omitted-table/JSON-whereClause
    // heuristics behind context.isCodeMode === true so Direct MCP validates literally.
    const candidateParams = isCodeMode
      ? await preprocessVersioningParams(adapter, params, true, true)
      : params;
    input = isCodeMode
      ? CheckVersionCodeModeValidationSchema.parse(candidateParams)
      : CheckVersionValidationSchema.parse(candidateParams);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  try {
    const targetRes = await resolveVersioningTableTargetInput(
      adapter,
      params,
      input,
      (combinedTable, rowIdStr) =>
        CheckVersionCodeModeValidationSchema.parse({
          table: combinedTable,
          conditions: rowIdStr,
        }),
      isCodeMode,
    );
    input = targetRes.input;
    if (targetRes.validationError) return targetRes.validationError;

    const target = await resolveConvenienceTableTarget(
      adapter,
      input.table,
      isCodeMode,
    );
    return await executeCheckVersionLookup(adapter, input, target, isCodeMode);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Check current version of a row.
 */
export function createCheckVersionTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_check_version",
    description:
      "Read the current _version of a specific row for optimistic concurrency control.",
    group: "core",
    inputSchema: CheckVersionSchema,
    outputSchema: CheckVersionOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Check Version"),
    handler: (params: unknown, context: RequestContext) =>
      handleCheckVersion(adapter, params, context),
  };
}
