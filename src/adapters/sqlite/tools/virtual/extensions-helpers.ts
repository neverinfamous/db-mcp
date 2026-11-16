import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  InvalidIdentifierError,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
  parseTableReference,
} from "../../../../utils/index.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";

export function splitFirstUnquotedDot(ref: string): string | undefined {
  let inQuote: string | null = null;
  for (let i = 0; i < ref.length; i++) {
    const ch = ref[i];
    if (inQuote !== null) {
      if (ch === inQuote) {
        if (i + 1 < ref.length && ref[i + 1] === inQuote) {
          i++;
        } else {
          inQuote = null;
        }
      } else if (inQuote === "[" && ch === "]") {
        inQuote = null;
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
    } else if (ch === ".") {
      return ref.slice(i + 1).trim();
    }
  }
  return undefined;
}

export function validateSingleColumnIdentifier(
  rawInput: string,
  tableCtx?: { actualTableName: string; effectiveSchema: string },
): {
  rawColumnName: string;
  safeColumnName: string;
} {
  const trimmed = rawInput.trim();
  if (
    trimmed === "" ||
    trimmed === "." ||
    trimmed.endsWith(".") ||
    /^(""|''|``|\[\])\s*\./.test(trimmed) ||
    /\.\s*(""|''|``|\[\])$/.test(trimmed)
  ) {
    throw new InvalidIdentifierError(rawInput, "Column name must be a non-empty string");
  }
  let rawColumnName = unquoteIdentifier(trimmed);
  if (tableCtx !== undefined) {
    const tableLower = tableCtx.actualTableName.toLowerCase();
    const schemaLower = tableCtx.effectiveSchema.toLowerCase();
    const tablePrefix = `${tableLower}.`;
    const schemaTablePrefix = `${schemaLower}.${tableLower}.`;
    const colParsed = parseTableReference(trimmed);
    if (colParsed.schema !== undefined && colParsed.schema !== "") {
      const rawPrefix = colParsed.schema.trim();
      const unquotedPrefix = unquoteIdentifier(rawPrefix);
      const rawRest = splitFirstUnquotedDot(trimmed) ?? colParsed.table;
      if (unquotedPrefix.toLowerCase() === tableLower && parseTableReference(rawRest).schema === undefined) {
        rawColumnName = unquoteIdentifier(rawRest.trim());
      } else if (unquotedPrefix.toLowerCase() === schemaLower) {
        const innerParsed = parseTableReference(rawRest);
        if (
          innerParsed.schema !== undefined &&
          unquoteIdentifier(innerParsed.schema.trim()).toLowerCase() === tableLower &&
          innerParsed.table.trim() !== ""
        ) {
          rawColumnName = unquoteIdentifier(innerParsed.table.trim());
        } else {
          const innerUnquoted = unquoteIdentifier(rawRest.trim());
          if (innerUnquoted.toLowerCase().startsWith(tablePrefix) && innerUnquoted.length > tablePrefix.length) {
            rawColumnName = unquoteIdentifier(innerUnquoted.slice(tablePrefix.length).trim());
          }
        }
      } else if (
        trimmed.startsWith('"') ||
        trimmed.startsWith("'") ||
        trimmed.startsWith("`") ||
        trimmed.startsWith("[")
      ) {
        throw new ValidationError(
          `Column qualifier in '${rawInput}' does not match table '${tableCtx.actualTableName}'`,
          "VALIDATION_ERROR",
        );
      }
    } else if (rawColumnName.toLowerCase().startsWith(schemaTablePrefix) && rawColumnName.length > schemaTablePrefix.length) {
      rawColumnName = unquoteIdentifier(rawColumnName.slice(schemaTablePrefix.length).trim());
    } else if (rawColumnName.toLowerCase().startsWith(tablePrefix) && rawColumnName.length > tablePrefix.length) {
      rawColumnName = unquoteIdentifier(rawColumnName.slice(tablePrefix.length).trim());
    }
  }
  if (rawColumnName.trim() === "") {
    throw new InvalidIdentifierError(rawInput, "Column name must be a non-empty string");
  }
  const safeColumnName = quoteSingleIdentifier(rawColumnName);
  return { rawColumnName, safeColumnName };
}

export const RTREE_ID_COL_KEYS = [
  "idColumn", "id_column", "idCol", "id_col", "id", "pk", "primaryKey", "primary_key",
  "column", "columnName", "column_name", "col", "colName", "col_name", "field",
] as const;

function isOuterQuoted(str: string): boolean {
  return (
    (str.startsWith('"') && str.endsWith('"')) ||
    (str.startsWith("'") && str.endsWith("'")) ||
    (str.startsWith("`") && str.endsWith("`")) ||
    (str.startsWith("[") && str.endsWith("]"))
  );
}

async function fetchAttachedDbNames(adapter: SqliteAdapter): Promise<string[]> {
  const extractNames = (res: { rows?: Record<string, unknown>[] } | undefined): string[] =>
    res?.rows
      ? res.rows.map((row: Record<string, unknown>) => (typeof row["name"] === "string" ? row["name"] : "")).filter(Boolean)
      : [];
  const readDbs = await adapter.executeReadQuery("PRAGMA database_list");
  const rawReadDbNames = extractNames(readDbs);
  let writeDbNames: string[] = [];
  try {
    const writeDbs = await adapter.executeWriteQuery("PRAGMA database_list");
    writeDbNames = extractNames(writeDbs);
  } catch {
    // Fallback if executeWriteQuery is not mocked for PRAGMA database_list
  }
  return Array.from(new Set(["main", "temp", ...rawReadDbNames, ...writeDbNames]));
}

export const SERIES_COL_KEYS = [
  "columnName", "column_name", "column", "col", "colName", "col_name", "field",
  "idColumn", "id_column", "idCol", "id_col", "id", "pk", "primaryKey", "primary_key",
] as const;

function resolveShiftedTableTarget(
  rawCandidate: string,
  targetDb: string,
  dbNames: readonly string[],
  rawErrorInput: string,
): string {
  const trimmed = rawCandidate.trim();
  const unquoted = unquoteIdentifier(trimmed);
  if (unquoted.trim() === "") {
    throw new InvalidIdentifierError(rawErrorInput, "Table name must be a non-empty string");
  }
  const directParsed = parseTableReference(trimmed);
  const effectiveParsed =
    directParsed.schema !== undefined
      ? directParsed
      : isOuterQuoted(trimmed) && unquoted.includes(".")
        ? parseTableReference(unquoted)
        : directParsed;
  const parsedSchema =
    effectiveParsed.schema !== undefined
      ? unquoteIdentifier(effectiveParsed.schema.trim())
      : undefined;
  let resolved = unquoted;
  if (
    parsedSchema !== undefined &&
    parsedSchema !== "" &&
    parsedSchema.toLowerCase() !== targetDb.toLowerCase() &&
    dbNames.some((n) => n.toLowerCase() === parsedSchema.toLowerCase())
  ) {
    throw new ValidationError(
      `Conflicting schema definitions: '${targetDb}' vs '${parsedSchema}'`,
      "VALIDATION_ERROR",
    );
  }
  if (parsedSchema?.toLowerCase() === targetDb.toLowerCase()) {
    const unquotedTbl = unquoteIdentifier(effectiveParsed.table.trim());
    if (unquotedTbl.trim() === "") {
      throw new InvalidIdentifierError(rawErrorInput, "Table name must be a non-empty string");
    }
    resolved = unquotedTbl;
  }
  quoteSingleIdentifier(resolved);
  return resolved;
}

export async function resolveTargetTableName(
  adapter: SqliteAdapter,
  input: {
    tableName: string;
    schema?: string | undefined;
    idColumn?: string | undefined;
    columnName?: string | undefined;
  },
  options?: { rawParams?: unknown; isRtree?: boolean; isCodeMode?: boolean },
): Promise<{
  safeTableName: string;
  qualifiedTableName: string;
  displayTable: string;
  actualTableName: string;
  effectiveSchema: string;
  shiftedIdColumn?: string;
  shiftedColumnName?: string;
}> {
  const rawName = input.tableName.trim();
  if (rawName === "" || rawName === "." || rawName.endsWith(".")) {
    throw new InvalidIdentifierError(input.tableName, "Identifier must be a non-empty string");
  }

  const parsedRaw = parseTableReference(rawName);
  const parsed = {
    schema: parsedRaw.schema !== undefined ? unquoteIdentifier(parsedRaw.schema.trim()) : undefined,
    table: unquoteIdentifier(parsedRaw.table.trim()),
  };
  if (parsed.schema !== undefined) {
    if (/^(""|''|``|\[\])\s*\./.test(rawName) || (parsedRaw.schema !== "" && parsed.schema.trim() === "")) {
      throw new InvalidIdentifierError(input.tableName, "Schema name must be a non-empty string");
    }
    if (/\.\s*(""|''|``|\[\])$/.test(rawName) || parsed.table.trim() === "") {
      throw new InvalidIdentifierError(input.tableName, "Table name must be a non-empty string");
    }
    quoteSingleIdentifier(parsed.table);
    if (parsed.schema !== "") quoteSingleIdentifier(parsed.schema);
  }

  const rawUnquotedTable = unquoteIdentifier(rawName);
  if (rawUnquotedTable.trim() === "") {
    throw new InvalidIdentifierError(input.tableName, "Identifier must be a non-empty string");
  }
  quoteSingleIdentifier(rawUnquotedTable);
  quoteIdentifier(rawName);

  const isTargetQuoted = isOuterQuoted(rawName);
  const hasQuotedQualifiedFallback = isTargetQuoted && parsedRaw.schema === undefined && rawUnquotedTable.includes(".");
  const parsedUnquotedRaw = hasQuotedQualifiedFallback ? parseTableReference(rawUnquotedTable) : undefined;
  const parsedUnquoted =
    parsedUnquotedRaw?.schema !== undefined
      ? { schema: unquoteIdentifier(parsedUnquotedRaw.schema.trim()), table: unquoteIdentifier(parsedUnquotedRaw.table.trim()) }
      : undefined;

  let requestedSchema: string | undefined;
  let isQuotedSchema = false;
  if (input.schema !== undefined) {
    const rawSchema = input.schema.trim();
    isQuotedSchema = isOuterQuoted(rawSchema);
    if (!isQuotedSchema && (rawSchema.startsWith(".") || rawSchema.endsWith("."))) {
      throw new InvalidIdentifierError(input.schema, "Schema name cannot start or end with a dot");
    }
    requestedSchema = unquoteIdentifier(rawSchema).trim();
    if (requestedSchema === "") {
      throw new InvalidIdentifierError(input.schema, "Schema name must be a non-empty string");
    }
    quoteSingleIdentifier(requestedSchema);
  }

  const dbNames = await fetchAttachedDbNames(adapter);
  const rawParamsObj = isRecord(options?.rawParams) ? options.rawParams : undefined;
  const rawParamKeys = rawParamsObj !== undefined ? Object.keys(rawParamsObj) : [];
  const hasExplicitIdColParam =
    options?.isRtree === true &&
    rawParamsObj !== undefined &&
    RTREE_ID_COL_KEYS.some((k) => k in rawParamsObj && rawParamsObj[k] !== undefined && rawParamsObj[k] !== null);
  const hasExplicitSeriesColParam =
    options?.isRtree !== true &&
    rawParamsObj !== undefined &&
    SERIES_COL_KEYS.some((k) => k in rawParamsObj && rawParamsObj[k] !== undefined && rawParamsObj[k] !== null);
  const firstIdColKeyIdx = rawParamKeys.findIndex(
    (k) =>
      (RTREE_ID_COL_KEYS as readonly string[]).includes(k) &&
      rawParamsObj?.[k] !== undefined &&
      rawParamsObj[k] !== null,
  );
  const firstSchemaKeyIdx = rawParamKeys.findIndex(
    (k) =>
      ["schema", "database", "db", "alias"].includes(k) &&
      rawParamsObj?.[k] !== undefined &&
      rawParamsObj[k] !== null,
  );
  const idColBeforeSchema =
    firstIdColKeyIdx !== -1 &&
    firstSchemaKeyIdx !== -1 &&
    firstIdColKeyIdx < firstSchemaKeyIdx;

  let targetSchema: string | undefined;
  let actualTableName: string;
  let displayTable = input.tableName;
  let shiftedIdColumn: string | undefined;
  let shiftedColumnName: string | undefined;
  // [INVARIANT] Only apply positional/swapped (tableName, schema) and attached-DB column-slot heuristics
  // in Code Mode so direct MCP calls validate literal parameter bindings deterministically.
  const isCodeMode = options?.isCodeMode === true;

  if (requestedSchema !== undefined) {
    const currentSchema = requestedSchema;
    const matchedDb = dbNames.find((n) => n.toLowerCase() === currentSchema.toLowerCase());
    if (!matchedDb) {
      const swappedDb =
        isCodeMode && parsed.schema === undefined
          ? dbNames.find((n) => n.toLowerCase() === rawUnquotedTable.toLowerCase())
          : undefined;
      if (swappedDb !== undefined) {
        targetSchema = swappedDb;
        if (
          hasExplicitIdColParam &&
          idColBeforeSchema &&
          typeof input.idColumn === "string" &&
          input.idColumn.trim() !== ""
        ) {
          actualTableName = resolveShiftedTableTarget(
            input.idColumn,
            swappedDb,
            dbNames,
            input.idColumn,
          );
          shiftedIdColumn = currentSchema;
          displayTable = `${swappedDb}.${actualTableName}`;
        } else {
          actualTableName = resolveShiftedTableTarget(
            currentSchema,
            swappedDb,
            dbNames,
            input.schema ?? currentSchema,
          );
          displayTable = `${swappedDb}.${actualTableName}`;
        }
      } else {
        const colCandidateRaw =
          options?.isRtree === true
            ? hasExplicitIdColParam
              ? input.idColumn
              : undefined
            : hasExplicitSeriesColParam
              ? input.columnName
              : undefined;
        const colCandidateUnquoted =
          typeof colCandidateRaw === "string" ? unquoteIdentifier(colCandidateRaw.trim()).trim() : "";
        const colSwappedDb =
          isCodeMode && parsed.schema === undefined && colCandidateUnquoted !== ""
            ? dbNames.find((n) => n.toLowerCase() === colCandidateUnquoted.toLowerCase())
            : undefined;
        if (colSwappedDb !== undefined) {
          targetSchema = colSwappedDb;
          actualTableName = rawUnquotedTable;
          quoteSingleIdentifier(actualTableName);
          if (options?.isRtree === true) {
            shiftedIdColumn = currentSchema;
          } else {
            shiftedColumnName = currentSchema;
          }
          displayTable = `${colSwappedDb}.${actualTableName}`;
        } else {
          if (!isQuotedSchema && currentSchema.includes(".")) {
            throw new InvalidIdentifierError(input.schema ?? currentSchema, "Schema name cannot contain unquoted dots");
          }
          throw new ResourceNotFoundError(`Database schema '${currentSchema}' not found`, "DATABASE_NOT_FOUND", {
            resourceType: "database",
            resourceName: currentSchema,
          });
        }
      }
    } else {
      targetSchema = matchedDb;
      if (parsed.schema !== undefined && parsed.schema !== "") {
        if (parsed.schema.toLowerCase() === currentSchema.toLowerCase()) {
          actualTableName = parsed.table;
          displayTable = `${currentSchema}.${parsed.table}`;
        } else if (dbNames.some((n) => n.toLowerCase() === parsed.schema?.toLowerCase())) {
          throw new ValidationError(`Conflicting schema definitions: '${currentSchema}' vs '${parsed.schema}'`, "VALIDATION_ERROR");
        } else {
          actualTableName = rawUnquotedTable;
          displayTable = `${currentSchema}.${input.tableName}`;
        }
      } else if (parsedUnquoted !== undefined && parsedUnquoted.schema !== "" && parsedUnquoted.table.trim() !== "") {
        if (parsedUnquoted.schema.toLowerCase() === currentSchema.toLowerCase()) {
          actualTableName = parsedUnquoted.table;
          displayTable = `${currentSchema}.${parsedUnquoted.table}`;
        } else if (dbNames.some((n) => n.toLowerCase() === parsedUnquoted.schema.toLowerCase())) {
          throw new ValidationError(
            `Conflicting schema definitions: '${currentSchema}' vs '${parsedUnquoted.schema}'`,
            "VALIDATION_ERROR",
          );
        } else {
          actualTableName = rawUnquotedTable;
          displayTable = `${currentSchema}.${input.tableName}`;
        }
      } else {
        actualTableName = rawUnquotedTable;
        displayTable = `${currentSchema}.${input.tableName}`;
      }
      quoteSingleIdentifier(actualTableName);
    }
  } else if (parsed.schema !== undefined) {
    const matchedDb = parsed.schema !== "" ? dbNames.find((n) => n.toLowerCase() === parsed.schema?.toLowerCase()) : undefined;
    if (matchedDb !== undefined) {
      targetSchema = matchedDb;
      actualTableName = parsed.table;
      quoteSingleIdentifier(actualTableName);
    } else {
      targetSchema = undefined;
      actualTableName = rawUnquotedTable;
      quoteSingleIdentifier(actualTableName);
    }
  } else if (parsedUnquoted !== undefined && parsedUnquoted.schema !== "" && parsedUnquoted.table.trim() !== "") {
    const matchedDb = dbNames.find((n) => n.toLowerCase() === parsedUnquoted.schema.toLowerCase());
    if (matchedDb !== undefined) {
      targetSchema = matchedDb;
      actualTableName = parsedUnquoted.table;
      displayTable = `${matchedDb}.${parsedUnquoted.table}`;
      quoteSingleIdentifier(actualTableName);
    } else {
      targetSchema = undefined;
      actualTableName = parsed.table;
      quoteSingleIdentifier(actualTableName);
    }
  } else {
    const matchedAttachedDb =
      isCodeMode &&
      hasExplicitIdColParam &&
      typeof input.idColumn === "string" &&
      input.idColumn.trim() !== "" &&
      !["main", "temp"].includes(rawUnquotedTable.toLowerCase())
        ? dbNames.find((n) => n.toLowerCase() === rawUnquotedTable.toLowerCase())
        : undefined;
    if (matchedAttachedDb !== undefined && typeof input.idColumn === "string") {
      actualTableName = resolveShiftedTableTarget(
        input.idColumn,
        matchedAttachedDb,
        dbNames,
        input.idColumn,
      );
      targetSchema = matchedAttachedDb;
      shiftedIdColumn = "id";
      displayTable = `${matchedAttachedDb}.${actualTableName}`;
    } else {
      const colCandidateRaw =
        options?.isRtree === true
          ? hasExplicitIdColParam
            ? input.idColumn
            : undefined
          : hasExplicitSeriesColParam
            ? input.columnName
            : undefined;
      const colCandidateUnquoted =
        typeof colCandidateRaw === "string" ? unquoteIdentifier(colCandidateRaw.trim()).trim() : "";
      const matchedColAttachedDb =
        isCodeMode &&
        colCandidateUnquoted !== "" &&
        !["main", "temp"].includes(colCandidateUnquoted.toLowerCase())
          ? dbNames.find((n) => n.toLowerCase() === colCandidateUnquoted.toLowerCase())
          : undefined;
      if (matchedColAttachedDb !== undefined) {
        targetSchema = matchedColAttachedDb;
        actualTableName = parsed.table;
        quoteSingleIdentifier(actualTableName);
        if (options?.isRtree === true) {
          shiftedIdColumn = "id";
        } else {
          shiftedColumnName = "value";
        }
        displayTable = `${matchedColAttachedDb}.${actualTableName}`;
      } else {
        targetSchema = undefined;
        actualTableName = parsed.table;
        quoteSingleIdentifier(actualTableName);
      }
    }
  }

  const effectiveSchema = targetSchema ?? "main";
  const safeTableName = targetSchema
    ? `${quoteSingleIdentifier(targetSchema)}.${quoteSingleIdentifier(actualTableName)}`
    : quoteSingleIdentifier(actualTableName);
  const qualifiedTableName = `${quoteSingleIdentifier(effectiveSchema)}.${quoteSingleIdentifier(actualTableName)}`;

  return {
    safeTableName,
    qualifiedTableName,
    displayTable,
    actualTableName,
    effectiveSchema,
    ...(shiftedIdColumn !== undefined ? { shiftedIdColumn } : {}),
    ...(shiftedColumnName !== undefined ? { shiftedColumnName } : {}),
  };
}
