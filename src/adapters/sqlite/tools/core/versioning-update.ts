import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
  ConfigurationError,
} from "../../../../utils/errors/index.js";
import { resolveConvenienceTableTarget } from "./convenience-schemas.js";
import { isSpatialiteSystemTable } from "../schema/system-filters.js";
import {
  quoteTableColumn,
  resolveConvenienceColumn,
} from "./convenience.js";
import { normalizeBindValue as normalizeValue } from "./bind-values.js";
import type { z } from "zod";
import {
  ConditionalUpdateCodeModeValidationSchema,
  ConditionalUpdateSchema,
  ConditionalUpdateValidationSchema,
  ConditionalUpdateOutputSchema,
  type ConditionalUpdateDirectPostPreprocessSchema,
  type ConditionalUpdateInput,
} from "../../schemas/core.js";
import {
  preprocessVersioningParams,
  resolveVersioningTableTargetInput,
  validateVersioningColumnMetadata,
  resolveVersioningRowTargetAndWhere,
} from "./versioning-helpers.js";
import { diagnoseConditionalUpdateZeroRows } from "./versioning-target-helpers.js";

type ConditionalUpdateParsedInput =
  | ConditionalUpdateInput
  | z.infer<typeof ConditionalUpdateDirectPostPreprocessSchema>;

async function validateStandardTableForUpdate(
  adapter: SqliteAdapter,
  table: string,
  schema: string,
  inputTable: string,
): Promise<ReturnType<typeof formatHandlerError> | null> {
  if (/^sqlite_/i.test(table) || isSpatialiteSystemTable(table)) {
    return formatHandlerError(
      new ConfigurationError(
        `Cannot conditionally update a system table ('${inputTable}'). Versioning is only supported on standard tables.`,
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
        `Cannot conditionally update a ${tableType} ('${inputTable}'). Versioning is only supported on standard tables.`,
      ),
    );
  }
  return null;
}

async function resolveUniqueQuotedUpdateColumns(
  adapter: SqliteAdapter,
  columns: string[],
  rawColumns: string[],
  inputTable: string,
  target: { safeTable: string; schema: string; table: string },
  safeVersionCol: string,
  isCodeMode: boolean,
): Promise<
  | { ok: true; quotedColumns: string[] }
  | { ok: false; errorResponse: ReturnType<typeof formatHandlerError> }
> {
  const rawQuotedColumns = rawColumns.map((c) =>
    quoteTableColumn(c, target.table, target.schema),
  );
  if (
    rawQuotedColumns.some(
      (qc) => qc.toLowerCase() === safeVersionCol.toLowerCase(),
    )
  ) {
    return {
      ok: false,
      errorResponse: formatHandlerError(
        new ValidationError(
          "Cannot manually update _version column. It is managed automatically by OCC triggers.",
        ),
      ),
    };
  }

  const quotedColumns = await columns.reduce<Promise<string[]>>(
    async (chain, c) => {
      const acc = await chain;
      const resolvedCol = await resolveConvenienceColumn(
        adapter,
        inputTable,
        target,
        c,
        isCodeMode,
      );
      acc.push(resolvedCol.sqlExpr);
      return acc;
    },
    Promise.resolve([]),
  );

  const seenColumns = new Set<string>();
  for (const qc of quotedColumns) {
    const lower = qc.toLowerCase();
    if (seenColumns.has(lower)) {
      return {
        ok: false,
        errorResponse: formatHandlerError(
          new ValidationError(`Duplicate column ${qc} in update data.`),
        ),
      };
    }
    seenColumns.add(lower);
  }
  return { ok: true, quotedColumns };
}

async function prepareConditionalUpdateSpec(
  adapter: SqliteAdapter,
  input: ConditionalUpdateParsedInput,
  target: { safeTable: string; schema: string; table: string },
  isCodeMode: boolean,
): Promise<
  | {
      ok: true;
      pragmaRows: Record<string, unknown>[];
      safeVersionCol: string;
      definedEntries: [string, unknown][];
      quotedColumns: string[];
    }
  | { ok: false; errorResponse: ReturnType<typeof formatHandlerError> }
> {
  const { schema, table } = target;
  const rawColumns = Object.keys(input.data);
  if (rawColumns.some((k) => k.toLowerCase() === "_version")) {
    return {
      ok: false,
      errorResponse: formatHandlerError(
        new ValidationError(
          "Cannot manually update _version column. It is managed automatically by OCC triggers.",
        ),
      ),
    };
  }

  const definedEntries = Object.entries(input.data).filter(
    ([, v]) => v !== undefined,
  );
  if (definedEntries.length === 0) {
    return {
      ok: false,
      errorResponse: formatHandlerError(
        new ValidationError("Update data cannot be empty"),
      ),
    };
  }
  const hasWhereClause =
    input.whereClause !== undefined && input.whereClause.trim().length > 0;
  const hasConditions =
    input.conditions !== undefined && input.conditions.length > 0;
  if (!hasConditions && !hasWhereClause && input.rowId === undefined) {
    return {
      ok: false,
      errorResponse: formatHandlerError(
        new ValidationError("Conditions are required to identify the row"),
      ),
    };
  }

  const metaRes = await validateVersioningColumnMetadata(
    adapter,
    input.table,
    table,
    schema,
  );
  if (!metaRes.ok) return metaRes;

  const colRes = await resolveUniqueQuotedUpdateColumns(
    adapter,
    definedEntries.map(([k]) => k),
    rawColumns,
    input.table,
    target,
    metaRes.safeVersionCol,
    isCodeMode,
  );
  if (!colRes.ok) return colRes;

  return {
    ok: true,
    pragmaRows: metaRes.pragmaRows,
    safeVersionCol: metaRes.safeVersionCol,
    definedEntries,
    quotedColumns: colRes.quotedColumns,
  };
}

async function executeValidatedConditionalUpdate(
  adapter: SqliteAdapter,
  input: ConditionalUpdateParsedInput,
  target: { safeTable: string; schema: string; table: string },
  isCodeMode: boolean,
): Promise<unknown> {
  const spec = await prepareConditionalUpdateSpec(adapter, input, target, isCodeMode);
  if (!spec.ok) return spec.errorResponse;

  const { pragmaRows, safeVersionCol, definedEntries, quotedColumns } = spec;
  const whereRes = await resolveVersioningRowTargetAndWhere(
    adapter,
    input,
    target,
    pragmaRows,
    "conditionally update",
    isCodeMode,
  );
  if (!whereRes.ok) return whereRes.errorResponse;
  const { whereSql, whereParams: normalizedWhereParams } = whereRes;

  const setClauses =
    quotedColumns.map((qc) => `${qc} = ?`).join(", ") +
    `, ${safeVersionCol} = ?`;
  const queryParams: unknown[] = [
    ...definedEntries.map(([, v]) => normalizeValue(v)),
    input.expectedVersion + 1,
    ...normalizedWhereParams,
    input.expectedVersion,
    ...normalizedWhereParams,
    input.expectedVersion,
  ];

  const updateSql = `UPDATE ${target.safeTable} SET ${setClauses} WHERE (${whereSql}) AND ${safeVersionCol} = ? AND typeof(${safeVersionCol}) = 'integer' AND ${safeVersionCol} <= 9007199254740991 AND ${safeVersionCol} >= -9007199254740991 AND NOT EXISTS (SELECT 1 FROM ${target.safeTable} WHERE (${whereSql}) AND (${safeVersionCol} IS NULL OR ${safeVersionCol} != ? OR typeof(${safeVersionCol}) != 'integer' OR ${safeVersionCol} > 9007199254740991 OR ${safeVersionCol} < -9007199254740991)) RETURNING *`;
  const result = await adapter.executeWriteQuery(updateSql, queryParams);

  if (result.rowsAffected === 0) {
    return diagnoseConditionalUpdateZeroRows(
      adapter,
      input,
      target.safeTable,
      safeVersionCol,
      whereSql,
      normalizedWhereParams,
    );
  }

  const updatedRows = result.rows ?? [];
  const firstRow = updatedRows[0];
  const versionKey = firstRow
    ? Object.keys(firstRow).find((k) => k.toLowerCase() === "_version")
    : undefined;
  const currentVersion =
    versionKey !== undefined && firstRow
      ? Number(firstRow[versionKey])
      : undefined;

  return {
    success: true,
    rowsAffected: result.rowsAffected,
    currentVersion,
    newVersion: currentVersion,
    rows: updatedRows,
  };
}

async function handleConditionalUpdate(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input: ConditionalUpdateParsedInput;
  try {
    // [INVARIANT] Gate Code Mode container/swapped-schema/omitted-table/JSON-whereClause/inline-version
    // heuristics behind context.isCodeMode === true so Direct MCP validates literally.
    const candidateParams = isCodeMode
      ? await preprocessVersioningParams(adapter, params, true, true)
      : params;
    input = isCodeMode
      ? ConditionalUpdateCodeModeValidationSchema.parse(candidateParams)
      : ConditionalUpdateValidationSchema.parse(candidateParams);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  try {
    const targetRes = await resolveVersioningTableTargetInput(
      adapter,
      params,
      input,
      (combinedTable, rowIdStr) =>
        ConditionalUpdateCodeModeValidationSchema.parse({
          table: combinedTable,
          data: input.data,
          conditions: rowIdStr,
          expectedVersion: input.expectedVersion,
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
    const typeErr = await validateStandardTableForUpdate(
      adapter,
      target.table,
      target.schema,
      input.table,
    );
    if (typeErr !== null) return typeErr;

    return await executeValidatedConditionalUpdate(
      adapter,
      input,
      target,
      isCodeMode,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Conditionally update a row if the version matches.
 */
export function createConditionalUpdateTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_conditional_update",
    description:
      "Update a row only if its _version matches expectedVersion. Prevents lost updates in multi-agent environments.",
    group: "core",
    inputSchema: ConditionalUpdateSchema,
    outputSchema: ConditionalUpdateOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Conditional Update"),
    handler: (params: unknown, context: RequestContext) =>
      handleConditionalUpdate(adapter, params, context),
  };
}
