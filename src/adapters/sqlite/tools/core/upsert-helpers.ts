import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import { UpsertSchema } from "../../schemas/core.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import {
  getDatabaseSchemas,
  isSpatialiteSystemTable,
} from "../schema/system-filters.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  getTableColumnMap,
  quoteWriteColumn,
} from "./bind-values.js";

export interface UpsertNormalizedInput {
  table: string;
  schema?: string | undefined;
  data: Record<string, unknown>;
  conflictColumns: string[];
  updateColumns?: string | string[] | undefined;
  expectedVersion?: number | undefined;
  returning?: boolean | string[] | undefined;
}

export interface UpsertResolvedContext {
  input: UpsertNormalizedInput;
  safeTable: string;
  schema: string;
  table: string;
  existingCols: Map<string, string>;
  safeColumns: string[];
  columnsLowerMap: Map<string, string>;
  safeColumnByLower: Map<string, string>;
  explicitUpdateCols: string[] | undefined;
  conflictColsSafe: string[];
  conflictColsLower: Set<string>;
  colsToUpdateLower: string[];
  isDoNothing: boolean;
}

export async function parseAndResolveUpsertContext(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<
  | { ok: true; ctx: UpsertResolvedContext }
  | { ok: false; errorResponse: Record<string, unknown> }
> {
  let input: UpsertNormalizedInput;
  let rawDataKeys: string[];
  try {
    let aliasedParams = resolveAliases(params, {
      tableName: "table",
      table_name: "table",
      name: "table",
      tbl: "table",
      database: "schema",
      db: "schema",
      alias: "schema",
      values: "data",
      row: "data",
      record: "data",
      item: "data",
      conflictColumn: "conflictColumns",
      onConflict: "conflictColumns",
      updateColumn: "updateColumns",
      version: "expectedVersion",
    });
    if (
      typeof aliasedParams === "object" &&
      aliasedParams !== null &&
      !Array.isArray(aliasedParams)
    ) {
      const rec = aliasedParams as Record<string, unknown>;
      if (
        typeof rec["table"] === "string" &&
        typeof rec["schema"] === "string"
      ) {
        const rawSchema = unquoteIdentifier(rec["schema"].trim()).trim();
        const rawTable = unquoteIdentifier(rec["table"].trim()).trim();
        if (
          rawSchema !== "" &&
          rawTable !== "" &&
          parseTableReference(rec["table"].trim()).schema === undefined
        ) {
          const schemas = await getDatabaseSchemas(adapter).catch(() => [
            "main",
            "temp",
          ]);
          const isSchemaValid = schemas.some(
            (s) => s.toLowerCase() === rawSchema.toLowerCase(),
          );
          const tableAsSchema = !isSchemaValid
            ? schemas.find((s) => s.toLowerCase() === rawTable.toLowerCase())
            : undefined;
          if (tableAsSchema !== undefined) {
            aliasedParams = {
              ...rec,
              table: rec["schema"],
              schema: tableAsSchema,
            };
          }
        }
      }
    }
    const parsed = UpsertSchema.parse(aliasedParams);
    const rawData = parsed.data ?? parsed.values ?? {};
    rawDataKeys = Object.keys(rawData);
    const definedData: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawData)) {
      if (v !== undefined) {
        Object.defineProperty(definedData, k, {
          value: v,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
    }
    if (Object.keys(definedData).length === 0) {
      throw new ValidationError("data (or values alias) is required");
    }
    input = {
      ...parsed,
      data: definedData,
      conflictColumns:
        parsed.conflictColumns !== undefined
          ? Array.isArray(parsed.conflictColumns)
            ? parsed.conflictColumns
            : [parsed.conflictColumns]
          : [],
    };
  } catch (error: unknown) {
    return {
      ok: false,
      errorResponse: { ...formatHandlerError(error), rowsAffected: 0 },
    };
  }

  const validationError = await validateConvenienceTableExists(
    adapter,
    input.table,
  );
  if (validationError && validationError.code !== "TABLE_NOT_FOUND") {
    return { ok: false, errorResponse: { ...validationError, rowsAffected: 0 } };
  }

  try {
    const parsedRef = parseTableReference(input.table);
    const candidateTable =
      parsedRef.schema === ""
        ? unquoteIdentifier(input.table)
        : unquoteIdentifier(parsedRef.table);
    const innerCandidate = unquoteIdentifier(
      parseTableReference(candidateTable).table,
    );
    if (
      [candidateTable, innerCandidate].some(
        (c) =>
          isSpatialiteSystemTable(c) || c.toLowerCase().startsWith("sqlite_"),
      )
    ) {
      return {
        ok: false,
        errorResponse: {
          ...formatHandlerError(
            new ValidationError(
              `Cannot modify system table '${input.table}'`,
              "SYSTEM_TABLE_PROTECTED",
            ),
          ),
          rowsAffected: 0,
        },
      };
    }
  } catch {
    // Fall through to validationError or resolveConvenienceTableTarget
  }

  if (validationError) {
    return { ok: false, errorResponse: { ...validationError, rowsAffected: 0 } };
  }

  let target: { safeTable: string; schema: string; table: string };
  try {
    target = await resolveConvenienceTableTarget(adapter, input.table);
  } catch (error: unknown) {
    return {
      ok: false,
      errorResponse: { ...formatHandlerError(error), rowsAffected: 0 },
    };
  }
  const { safeTable, schema, table } = target;
  if (
    isSpatialiteSystemTable(table) ||
    table.toLowerCase().startsWith("sqlite_")
  ) {
    return {
      ok: false,
      errorResponse: {
        ...formatHandlerError(
          new ValidationError(
            `Cannot modify system table '${input.table}'`,
            "SYSTEM_TABLE_PROTECTED",
          ),
        ),
        rowsAffected: 0,
      },
    };
  }
  const existingCols = await getTableColumnMap(adapter, table, schema);

  if (
    rawDataKeys.length === 1 &&
    existingCols.size > 0 &&
    /^(?:data|values|row|record|item)$/i.test(rawDataKeys[0] ?? "") &&
    !existingCols.has((rawDataKeys[0] ?? "").toLowerCase())
  ) {
    const innerVal = input.data[rawDataKeys[0] ?? ""];
    const unpackedInner: unknown =
      innerVal instanceof Map ||
      Object.prototype.toString.call(innerVal) === "[object Map]"
        ? Object.fromEntries(innerVal as Iterable<[unknown, unknown]>)
        : innerVal;
    if (
      typeof unpackedInner === "object" &&
      unpackedInner !== null &&
      !Array.isArray(unpackedInner) &&
      !Buffer.isBuffer(unpackedInner) &&
      !ArrayBuffer.isView(unpackedInner) &&
      !(unpackedInner instanceof ArrayBuffer) &&
      !(unpackedInner instanceof Date)
    ) {
      const innerEntries = Object.entries(
        unpackedInner as Record<string, unknown>,
      );
      if (innerEntries.length > 0) {
        rawDataKeys = innerEntries.map(([k]) => k);
        const unwrappedData: Record<string, unknown> = {};
        for (const [k, v] of innerEntries) {
          if (v !== undefined) {
            Object.defineProperty(unwrappedData, k, {
              value: v,
              enumerable: true,
              configurable: true,
              writable: true,
            });
          }
        }
        if (Object.keys(unwrappedData).length === 0) {
          return {
            ok: false,
            errorResponse: {
              ...formatHandlerError(
                new ValidationError("data (or values alias) is required"),
              ),
              rowsAffected: 0,
            },
          };
        }
        input = { ...input, data: unwrappedData };
      }
    }
  }

  const rawColumns = Object.keys(input.data);
  const safeColumns: string[] = [];
  const columnsLowerMap = new Map<string, string>();
  const safeColumnByLower = new Map<string, string>();

  try {
    for (const k of rawDataKeys) {
      const safeCol = quoteWriteColumn(k, table, schema, existingCols);
      const unquotedLower = unquoteIdentifier(safeCol).toLowerCase();
      if (unquotedLower === "_version") {
        throw new ValidationError(
          "Cannot manually update _version column. It is managed automatically by OCC triggers.",
        );
      }
    }
    for (const k of rawColumns) {
      const safeCol = quoteWriteColumn(k, table, schema, existingCols);
      const unquotedLower = unquoteIdentifier(safeCol).toLowerCase();
      if (columnsLowerMap.has(unquotedLower)) {
        throw new ValidationError(
          `Duplicate column '${k}' in data (conflicts with '${columnsLowerMap.get(unquotedLower) ?? k}')`,
        );
      }
      columnsLowerMap.set(unquotedLower, k);
      safeColumnByLower.set(unquotedLower, safeCol);
      safeColumns.push(safeCol);
    }
  } catch (error: unknown) {
    return {
      ok: false,
      errorResponse: { ...formatHandlerError(error), rowsAffected: 0 },
    };
  }

  const explicitUpdateCols =
    input.updateColumns !== undefined
      ? Array.isArray(input.updateColumns)
        ? input.updateColumns
        : [input.updateColumns]
      : undefined;

  const conflictColsSafe: string[] = [];
  const conflictColsLower = new Set<string>();
  let colsToUpdateLower: string[] = [];

  try {
    for (const c of input.conflictColumns) {
      const safeConflictCol = quoteWriteColumn(c, table, schema, existingCols);
      const lower = unquoteIdentifier(safeConflictCol).toLowerCase();
      if (!conflictColsLower.has(lower)) {
        conflictColsLower.add(lower);
        conflictColsSafe.push(safeConflictCol);
      }
    }

    if (explicitUpdateCols !== undefined) {
      for (const c of explicitUpdateCols) {
        const safeUpdCol = quoteWriteColumn(c, table, schema, existingCols);
        const lower = unquoteIdentifier(safeUpdCol).toLowerCase();
        if (lower === "_version") {
          throw new ValidationError(
            "Cannot manually update _version column. It is managed automatically by OCC triggers.",
          );
        }
        if (!colsToUpdateLower.includes(lower)) {
          colsToUpdateLower.push(lower);
        }
      }
    } else {
      colsToUpdateLower = Array.from(columnsLowerMap.keys()).filter(
        (lower) => !conflictColsLower.has(lower),
      );
    }
  } catch (error: unknown) {
    return {
      ok: false,
      errorResponse: { ...formatHandlerError(error), rowsAffected: 0 },
    };
  }

  const isDoNothing =
    input.conflictColumns.length > 0 && colsToUpdateLower.length === 0;

  return {
    ok: true,
    ctx: {
      input,
      safeTable,
      schema,
      table,
      existingCols,
      safeColumns,
      columnsLowerMap,
      safeColumnByLower,
      explicitUpdateCols,
      conflictColsSafe,
      conflictColsLower,
      colsToUpdateLower,
      isDoNothing,
    },
  };
}
