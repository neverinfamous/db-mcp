/**
 * Hybrid Search Parameter & Table Resolution
 *
 * Parses hybrid search parameters, disambiguates attached-DB and positional
 * table/vectorColumn/query/ftsTable arguments, and validates weights.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  HybridSearchCodeModeValidationSchema,
  type HybridSearchInput,
} from "../../schemas/text.js";
import { hasCodeModeDirtySearchValue } from "../../schemas/text/search-advanced-hybrid-codemode-helpers.js";
import { resolveTextSchemaTarget } from "./helpers-schema-target.js";
import { getSchemaTableHint } from "./search-query.js";
import {
  buildAttachedCandidateTable,
  formatRegexTable,
  getTableColumnSet,
  resolveBareColumnName,
  unwrapTextTupleOrMapParams,
  VALID_HYBRID_METRICS,
  validateColumnExists,
  validateTableExists,
} from "./helpers.js";
import { verifyFts5Table } from "./fts-utils.js";
import {
  finalizeHybridSearchContext,
  resolveDirectHybridSearchContext,
} from "./hybrid-search-direct.js";

export interface ResolvedHybridSearchContext {
  input: HybridSearchInput;
  rawVectorCol: string | undefined;
  rawQuery: string;
  rawFtsTable: string | undefined;
  hasVector: boolean;
  hasQuery: boolean;
  ftsWeight: number;
  vectorWeight: number;
  tableCheck: { schema: string; table: string };
  table: string;
  validColumns: Set<string>;
  whereSql: string;
  whereParams: unknown[];
  vectorColumn: string | undefined;
  bareVecCol: string | undefined;
}

export async function resolveHybridSearchContext(
  adapter: SqliteAdapter,
  rawParams: unknown,
  isCodeMode = false,
): Promise<ResolvedHybridSearchContext> {
  if (!isCodeMode) {
    return resolveDirectHybridSearchContext(adapter, rawParams);
  }
  const wasPositionalVectorCol =
    typeof rawParams === "object" &&
    rawParams !== null &&
    Reflect.get(rawParams, "_positionalVectorColumn") === true;
  const params = hasCodeModeDirtySearchValue(rawParams, true)
    ? rawParams
    : unwrapTextTupleOrMapParams(rawParams, "hybridSearch");
  const isPositionalVectorCol =
    wasPositionalVectorCol ||
    (typeof params === "object" &&
      params !== null &&
      Reflect.get(params, "_positionalVectorColumn") === true);
  const input = HybridSearchCodeModeValidationSchema.parse(params);
  if (!VALID_HYBRID_METRICS.includes(input.metric as (typeof VALID_HYBRID_METRICS)[number])) {
    throw new ValidationError(
      `Invalid metric '${input.metric}'. Must be one of: ${VALID_HYBRID_METRICS.join(", ")}`,
    );
  }

  // Support both (table, vectorColumn, query, queryVector) and (table, query, vectorColumn, queryVector)
  let rawVectorCol = input.vectorColumn;
  let rawQuery = input.query.replaceAll("\x00", "");
  let rawFtsTable = input.ftsTable;
  const hasVector = input.queryVector !== undefined && input.queryVector.length > 0;

  let mergedSchemaTableFromVecCol = false;
  const resolveTableFallback = async (): Promise<{
    schema: string;
    table: string;
  }> => {
    try {
      return await validateTableExists(adapter, input.table);
    } catch (err: unknown) {
      let parsedTbl = parseTableReference(input.table);
      if (parsedTbl.schema === undefined && unquoteIdentifier(input.table.trim()) !== input.table.trim()) {
        const innerTbl = parseTableReference(unquoteIdentifier(input.table.trim()));
        if (innerTbl.schema !== undefined && innerTbl.schema !== "") parsedTbl = innerTbl;
      }
      if (parsedTbl.schema !== undefined && parsedTbl.schema !== "") {
        const dbList = await adapter.executeReadQuery(
          "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
          [parsedTbl.table],
        );
        if ((dbList.rows ?? []).length > 0) {
          const swappedTable = buildAttachedCandidateTable(parsedTbl.table, parsedTbl.schema);
          const swappedCheck = await validateTableExists(adapter, swappedTable);
          input.table = swappedTable;
          return swappedCheck;
        }
        if (input.schema !== undefined) {
          throw err;
        }
        try {
          const innerParsed = parsedTbl.table.includes(".")
            ? parseTableReference(parsedTbl.table)
            : undefined;
          const cleanVecColSchema = rawVectorCol !== undefined ? unquoteIdentifier(rawVectorCol.trim()) : "";
          const dbListVecCol =
            innerParsed === undefined && cleanVecColSchema !== ""
              ? await adapter.executeReadQuery(
                  "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
                  [cleanVecColSchema],
                )
              : { rows: [] };
          const isVecColAttachedSchema = (dbListVecCol.rows ?? []).length > 0;
          const candidateTableRef =
            innerParsed?.schema !== undefined && innerParsed.schema !== ""
              ? buildAttachedCandidateTable(parsedTbl.schema, innerParsed.schema)
              : isVecColAttachedSchema
                ? buildAttachedCandidateTable(cleanVecColSchema, parsedTbl.schema)
                : parsedTbl.schema;
          const candidateColName =
            innerParsed?.schema !== undefined && innerParsed.schema !== ""
              ? innerParsed.table
              : parsedTbl.table;
          const candidateTblCheck = await validateTableExists(adapter, candidateTableRef);
          const candidateCols = await getTableColumnSet(adapter, candidateTblCheck);
          if (candidateCols.has(candidateColName.toLowerCase())) {
            input.table = candidateTableRef;
            if (!isVecColAttachedSchema && rawVectorCol !== undefined && rawQuery.trim() === "") {
              rawQuery = rawVectorCol.replaceAll("\x00", "");
            }
            rawVectorCol = candidateColName;
            return candidateTblCheck;
          }
          throw err;
        } catch {
          throw err;
        }
      }
      if (input.schema !== undefined) {
        throw err;
      }
      if (rawVectorCol !== undefined) {
        let resolvedCheck: { schema: string; table: string } | undefined;
        if (rawVectorCol.includes(".")) {
          const parsedCol = parseTableReference(rawVectorCol);
          if (parsedCol.schema !== undefined && parsedCol.table !== "") {
            try {
              const candidateTable = buildAttachedCandidateTable(input.table, parsedCol.schema);
              resolvedCheck = await validateTableExists(adapter, candidateTable);
              input.table = candidateTable;
              rawVectorCol = parsedCol.table;
            } catch {
              // Fall through to schema + table candidate check
            }
          }
        }
        if (resolvedCheck === undefined) {
          for (const candidateTable of [
            buildAttachedCandidateTable(input.table, rawVectorCol),
            buildAttachedCandidateTable(rawVectorCol, input.table),
          ]) {
            try {
              resolvedCheck = await validateTableExists(adapter, candidateTable);
              input.table =
                resolvedCheck.schema !== ""
                  ? buildAttachedCandidateTable(resolvedCheck.schema, resolvedCheck.table)
                  : candidateTable;
              mergedSchemaTableFromVecCol = true;
              break;
            } catch {
              // Try next candidate
            }
          }
        }
        if (resolvedCheck !== undefined) {
          return resolvedCheck;
        }
        throw err;
      }
      if (rawQuery !== "") {
        let resolvedCheck: { schema: string; table: string } | undefined;
        for (const candidateTable of [
          buildAttachedCandidateTable(input.table, rawQuery),
          buildAttachedCandidateTable(rawQuery, input.table),
        ]) {
          try {
            resolvedCheck = await validateTableExists(adapter, candidateTable);
            input.table =
              resolvedCheck.schema !== ""
                ? buildAttachedCandidateTable(resolvedCheck.schema, resolvedCheck.table)
                : candidateTable;
            rawQuery = "";
            break;
          } catch {
            // Try next candidate
          }
        }
        if (resolvedCheck !== undefined) {
          return resolvedCheck;
        }
        throw err;
      }
      throw err;
    }
  };
  let tableCheck = await resolveTextSchemaTarget(
    adapter,
    input.schema,
    resolveTableFallback,
    getSchemaTableHint(input.table, input.schema),
  );

  let table = formatRegexTable(input.table, tableCheck);
  let validColumns = await getTableColumnSet(adapter, tableCheck);

  if (
    input.schema === undefined &&
    !mergedSchemaTableFromVecCol &&
    rawVectorCol !== undefined &&
    parseTableReference(input.table).schema === undefined &&
    !validColumns.has(resolveBareColumnName(rawVectorCol, tableCheck.table, validColumns, tableCheck.schema).toLowerCase())
  ) {
    const cleanVecSchema = unquoteIdentifier(rawVectorCol.trim());
    if (cleanVecSchema.toLowerCase() === tableCheck.schema.toLowerCase()) {
      input.table = buildAttachedCandidateTable(tableCheck.schema, tableCheck.table);
      table = formatRegexTable(input.table, tableCheck);
      mergedSchemaTableFromVecCol = true;
    } else if (cleanVecSchema !== "") {
      try {
        const dbListVec = await adapter.executeReadQuery(
          "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
          [cleanVecSchema],
        );
        if ((dbListVec.rows ?? []).length > 0) {
          const candidateTbl = buildAttachedCandidateTable(cleanVecSchema, tableCheck.table);
          const resolvedTbl = await validateTableExists(adapter, candidateTbl);
          tableCheck = resolvedTbl;
          input.table = candidateTbl;
          table = formatRegexTable(input.table, tableCheck);
          validColumns = await getTableColumnSet(adapter, tableCheck);
          mergedSchemaTableFromVecCol = true;
        }
      } catch {
        // Keep original tableCheck
      }
    }
  }

  if (mergedSchemaTableFromVecCol) {
    const isQueryValidCol =
      rawQuery.trim() !== "" &&
      validColumns.has(resolveBareColumnName(rawQuery, tableCheck.table, validColumns, tableCheck.schema).toLowerCase());
    if (rawFtsTable !== undefined) {
      if (isQueryValidCol) {
        rawVectorCol = rawQuery;
        rawQuery = rawFtsTable.replaceAll("\x00", "");
        rawFtsTable = undefined;
      } else {
        rawVectorCol = undefined;
      }
    } else if (hasVector && isQueryValidCol) {
      rawVectorCol = rawQuery;
      rawQuery = "";
    } else {
      rawVectorCol = undefined;
    }
  }

  if (isPositionalVectorCol && rawVectorCol !== undefined) {
    const candidateCol = resolveBareColumnName(rawVectorCol, tableCheck.table, validColumns, tableCheck.schema);
    if (!validColumns.has(candidateCol.toLowerCase()) && rawQuery.trim() !== "") {
      const swapCandidate = resolveBareColumnName(rawQuery, tableCheck.table, validColumns, tableCheck.schema);
      if (validColumns.has(swapCandidate.toLowerCase())) {
        const prevVectorCol = rawVectorCol;
        rawVectorCol = rawQuery;
        rawQuery = prevVectorCol.replaceAll("\x00", "");
      } else if (!hasVector && rawFtsTable === undefined) {
        try {
          const ftsCandidateCheck = await validateTableExists(adapter, rawQuery);
          await verifyFts5Table(adapter, rawQuery, ftsCandidateCheck);
          rawFtsTable = rawQuery;
          rawQuery = rawVectorCol.replaceAll("\x00", "");
          rawVectorCol = undefined;
        } catch {
          // Keep original assignment so validateColumnExists reports COLUMN_NOT_FOUND
        }
      }
    }
  }

  const defaultVecCol = validColumns.has("embedding")
    ? "embedding"
    : validColumns.has("vector")
      ? "vector"
      : validColumns.has("vec")
        ? "vec"
        : undefined;

  let resolvedVecCol: string | undefined;
  if (rawVectorCol !== undefined) {
    if (
      isPositionalVectorCol &&
      hasVector &&
      rawQuery.trim() === "" &&
      !validColumns.has(resolveBareColumnName(rawVectorCol, tableCheck.table, validColumns, tableCheck.schema).toLowerCase()) &&
      defaultVecCol !== undefined
    ) {
      rawQuery = rawVectorCol.replaceAll("\x00", "");
      rawVectorCol = defaultVecCol;
    }
    resolvedVecCol = await validateColumnExists(adapter, input.table, rawVectorCol);
  } else if (hasVector && defaultVecCol !== undefined) {
    rawVectorCol = defaultVecCol;
    resolvedVecCol = defaultVecCol;
  }

  return finalizeHybridSearchContext(
    adapter,
    input,
    tableCheck,
    table,
    validColumns,
    rawVectorCol,
    rawQuery,
    rawFtsTable,
    resolvedVecCol,
  );
}

/**
 * Resolve explicit `ftsTable`, preferring `tableCheck.schema` for unqualified or
 * literal dotted names in attached/temp schemas without misinterpreting dotted
 * `main` tables (e.g., `dot.test`) as schema prefixes.
 */
export async function resolveHybridFtsTable(
  adapter: SqliteAdapter,
  rawFtsTable: string,
  tableCheck: { schema: string; table: string },
  inputTable: string,
  explicitSchema: string | undefined,
): Promise<{
  ftsTableCheck: { schema: string; table: string };
  resolvedFtsRef: string;
}> {
  const parsedFts = parseTableReference(rawFtsTable);
  const innerFts =
    parsedFts.schema === undefined &&
    unquoteIdentifier(rawFtsTable.trim()) !== rawFtsTable.trim()
      ? parseTableReference(unquoteIdentifier(rawFtsTable.trim()))
      : parsedFts;
  let hasKnownSchemaPrefix = false;
  if (innerFts.schema !== undefined && innerFts.schema !== "") {
    const dbList = await adapter.executeReadQuery(
      "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
      [innerFts.schema],
    );
    hasKnownSchemaPrefix = (dbList.rows ?? []).length > 0;
  }

  const explicitTableSchema = parseTableReference(inputTable).schema;
  const shouldPreferTableSchema =
    !hasKnownSchemaPrefix &&
    tableCheck.schema !== "" &&
    (explicitSchema !== undefined ||
      tableCheck.schema.toLowerCase() !== "main" ||
      explicitTableSchema?.toLowerCase() === "main");

  if (shouldPreferTableSchema) {
    const qualifiedFts = buildAttachedCandidateTable(
      tableCheck.schema,
      unquoteIdentifier(rawFtsTable.trim()),
    );
    try {
      const ftsTableCheck = await validateTableExists(adapter, qualifiedFts);
      return { ftsTableCheck, resolvedFtsRef: qualifiedFts };
    } catch (err: unknown) {
      if (explicitSchema !== undefined) {
        throw err;
      }
    }
  }

  const ftsTableCheck = await validateTableExists(adapter, rawFtsTable);
  return { ftsTableCheck, resolvedFtsRef: rawFtsTable };
}
