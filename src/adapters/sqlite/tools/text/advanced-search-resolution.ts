/**
 * Advanced Search Parameter & Table Resolution
 *
 * Detects shifted positional parameters and recovers attached-schema
 * table/column/searchTerm references for sqlite_advanced_search.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  AdvancedSearchCodeModeValidationSchema,
  AdvancedSearchValidationSchema,
  extractDirectAdvancedDottedContext,
} from "../../schemas/text.js";
import { hasCodeModeDirtySearchValue } from "../../schemas/text/search-advanced-hybrid-codemode-helpers.js";
import { resolveDirectSingleColumnTarget } from "./regex-target.js";
import { resolveTextSchemaTarget } from "./helpers-schema-target.js";
import { getSchemaTableHint } from "./search-query.js";
import {
  buildAttachedCandidateTable,
  formatRegexTable,
  getTableColumnSet,
  resolveBareColumnName,
  unwrapTextTupleOrMapParams,
  VALID_SEARCH_TECHNIQUES,
  validateColumnExists,
  validateTableExists,
} from "./helpers.js";

export interface ResolvedAdvancedSearchContext {
  input: ReturnType<typeof AdvancedSearchValidationSchema.parse>;
  techniques: string[];
  tableCheck: { schema: string; table: string };
  table: string;
  validColumns: Set<string>;
  column: string;
}

export async function resolveAdvancedSearchContext(
  adapter: SqliteAdapter,
  rawParams: unknown,
  isCodeMode = false,
): Promise<ResolvedAdvancedSearchContext> {
  if (!isCodeMode) {
    const input = AdvancedSearchValidationSchema.parse(rawParams);
    for (const technique of input.techniques) {
      if (
        !VALID_SEARCH_TECHNIQUES.includes(
          technique as (typeof VALID_SEARCH_TECHNIQUES)[number],
        )
      ) {
        throw new ValidationError(
          `Invalid technique '${technique}'. Must be one of: ${VALID_SEARCH_TECHNIQUES.join(", ")}`,
        );
      }
    }
    const techniques = Array.from(new Set(input.techniques));
    const resolved = await resolveDirectSingleColumnTarget(
      adapter,
      rawParams,
      {
        table: input.table,
        column: input.column,
        schema: input.schema,
      },
      extractDirectAdvancedDottedContext,
      true,
    );
    input.table = resolved.table;
    input.column = resolved.column;
    const tableCheck = resolved.tableCheck;
    const table = formatRegexTable(input.table, tableCheck);
    const validColumns = await getTableColumnSet(adapter, tableCheck);
    const bareCol = resolveBareColumnName(
      resolved.resolvedCol,
      tableCheck.table,
      validColumns,
      tableCheck.schema,
    );
    const column =
      !validColumns.has(bareCol.toLowerCase()) &&
      ["rowid", "_rowid_", "oid"].includes(bareCol.toLowerCase())
        ? bareCol.toLowerCase()
        : quoteSingleIdentifier(bareCol);

    return {
      input,
      techniques,
      tableCheck,
      table,
      validColumns,
      column,
    };
  }

  const params = hasCodeModeDirtySearchValue(rawParams, false)
    ? rawParams
    : unwrapTextTupleOrMapParams(rawParams, "advancedSearch");
  const rawTechniquesParam: unknown =
    typeof params === "object" && params !== null
      ? Reflect.get(params, "techniques")
      : undefined;
  const shiftedSearchSource:
    | "techniques"
    | "fuzzyThreshold"
    | "limit"
    | "includeFacets"
    | "whereClause"
    | undefined =
    typeof rawTechniquesParam === "string"
      ? "techniques"
      : typeof params === "object" && params !== null
        ? typeof Reflect.get(params, "fuzzyThreshold") === "string"
          ? "fuzzyThreshold"
          : typeof Reflect.get(params, "limit") === "string"
            ? "limit"
            : typeof Reflect.get(params, "includeFacets") === "string"
              ? "includeFacets"
              : typeof Reflect.get(params, "whereClause") === "string" &&
                  Reflect.get(params, "conditions") === undefined
                ? "whereClause"
                : undefined
        : undefined;
  const rawShiftedSearchParam: string | undefined =
    shiftedSearchSource !== undefined &&
    typeof params === "object" &&
    params !== null
      ? String(Reflect.get(params, shiftedSearchSource))
      : undefined;
  let input: ReturnType<typeof AdvancedSearchCodeModeValidationSchema.parse>;
  let deferredParseError: Error | undefined;
  try {
    input = AdvancedSearchCodeModeValidationSchema.parse(params);
  } catch (parseErr: unknown) {
    if (
      parseErr instanceof Error &&
      (shiftedSearchSource === "limit" ||
        shiftedSearchSource === "fuzzyThreshold") &&
      rawShiftedSearchParam !== undefined &&
      rawShiftedSearchParam.length <= 1000 &&
      typeof params === "object" &&
      params !== null
    ) {
      input = AdvancedSearchCodeModeValidationSchema.parse({
        ...(params as Record<string, unknown>),
        [shiftedSearchSource]: shiftedSearchSource === "limit" ? 100 : 0.6,
      });
      deferredParseError = parseErr;
    } else {
      throw parseErr;
    }
  }
  let didShiftSearchParam = false;

  if (
    input.schema === undefined &&
    input.techniques.some(
      (t) =>
        !VALID_SEARCH_TECHNIQUES.includes(
          t as (typeof VALID_SEARCH_TECHNIQUES)[number],
        ),
    ) &&
    typeof rawTechniquesParam === "string" &&
    parseTableReference(input.table).schema === undefined
  ) {
    for (const candidateTable of [
      buildAttachedCandidateTable(input.table, input.column),
      buildAttachedCandidateTable(input.column, input.table),
    ]) {
      try {
        const resolvedTbl = await validateTableExists(adapter, candidateTable);
        input.table =
          resolvedTbl.schema !== ""
            ? buildAttachedCandidateTable(
                resolvedTbl.schema,
                resolvedTbl.table,
              )
            : candidateTable;
        input.column = input.searchTerm;
        input.searchTerm = rawTechniquesParam;
        input.techniques = ["exact", "fuzzy", "phonetic"];
        didShiftSearchParam = true;
        break;
      } catch {
        // Try next candidate
      }
    }
  }

  // Handler-side enum validation (schema uses z.string() to prevent raw MCP -32602)
  for (const technique of input.techniques) {
    if (
      !VALID_SEARCH_TECHNIQUES.includes(
        technique as (typeof VALID_SEARCH_TECHNIQUES)[number],
      )
    ) {
      throw new ValidationError(
        `Invalid technique '${technique}'. Must be one of: ${VALID_SEARCH_TECHNIQUES.join(", ")}`,
      );
    }
  }
  let techniques = Array.from(new Set(input.techniques));

  // Validate explicit schema and table existence, then safely quote identifiers
  const resolveTableFallback = async (): Promise<{
    schema: string;
    table: string;
  }> => {
    try {
      return await validateTableExists(adapter, input.table);
    } catch (err: unknown) {
      let parsedTbl = parseTableReference(input.table);
      if (
        parsedTbl.schema === undefined &&
        unquoteIdentifier(input.table.trim()) !== input.table.trim()
      ) {
        const innerTbl = parseTableReference(
          unquoteIdentifier(input.table.trim()),
        );
        if (innerTbl.schema !== undefined && innerTbl.schema !== "") {
          parsedTbl = innerTbl;
        }
      }
      if (parsedTbl.schema !== undefined && parsedTbl.schema !== "") {
        const dbList = await adapter.executeReadQuery(
          "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
          [parsedTbl.table],
        );
        if ((dbList.rows ?? []).length > 0) {
          const swappedTable = buildAttachedCandidateTable(
            parsedTbl.table,
            parsedTbl.schema,
          );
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
          const cleanColSchema = unquoteIdentifier(input.column.trim());
          const dbListCol =
            innerParsed === undefined && cleanColSchema !== ""
              ? await adapter.executeReadQuery(
                  "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
                  [cleanColSchema],
                )
              : { rows: [] };
          const isColAttachedSchema = (dbListCol.rows ?? []).length > 0;
          const candidateTableRef =
            innerParsed?.schema !== undefined && innerParsed.schema !== ""
              ? buildAttachedCandidateTable(
                  parsedTbl.schema,
                  innerParsed.schema,
                )
              : isColAttachedSchema
                ? buildAttachedCandidateTable(cleanColSchema, parsedTbl.schema)
                : parsedTbl.schema;
          const candidateColName =
            innerParsed?.schema !== undefined && innerParsed.schema !== ""
              ? innerParsed.table
              : parsedTbl.table;
          const candidateTblCheck = await validateTableExists(
            adapter,
            candidateTableRef,
          );
          const candidateCols = await getTableColumnSet(
            adapter,
            candidateTblCheck,
          );
          if (candidateCols.has(candidateColName.toLowerCase())) {
            const prevCol = input.column;
            const prevTerm = input.searchTerm;
            input.table = candidateTableRef;
            input.column = candidateColName;
            if (
              !isColAttachedSchema &&
              prevCol.toLowerCase() !== candidateColName.toLowerCase()
            ) {
              input.searchTerm = prevCol;
              const trimmedPrevTerm = prevTerm.trim();
              if (/^(?:true|false)$/i.test(trimmedPrevTerm)) {
                input.includeFacets =
                  trimmedPrevTerm.toLowerCase() === "true";
              } else if (
                trimmedPrevTerm !== "" &&
                Number.isFinite(Number(trimmedPrevTerm))
              ) {
                const numVal = Number(trimmedPrevTerm);
                if (numVal >= 0 && numVal < 1) {
                  input.fuzzyThreshold = numVal;
                } else if (Number.isInteger(numVal) && numVal >= 1) {
                  input.limit = numVal;
                }
              }
            }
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
      let resolvedCheck: { schema: string; table: string } | undefined;
      if (input.column.includes(".")) {
        const parsedCol = parseTableReference(input.column);
        if (parsedCol.schema !== undefined && parsedCol.table !== "") {
          try {
            const candidateTable = buildAttachedCandidateTable(
              input.table,
              parsedCol.schema,
            );
            resolvedCheck = await validateTableExists(adapter, candidateTable);
            input.table = candidateTable;
            input.column = parsedCol.table;
          } catch {
            // Fall through to shifted search parameter check
          }
        }
      }
      if (
        resolvedCheck === undefined &&
        typeof rawShiftedSearchParam === "string"
      ) {
        for (const candidateTable of [
          buildAttachedCandidateTable(input.table, input.column),
          buildAttachedCandidateTable(input.column, input.table),
        ]) {
          try {
            resolvedCheck = await validateTableExists(adapter, candidateTable);
            input.table =
              resolvedCheck.schema !== ""
                ? buildAttachedCandidateTable(
                    resolvedCheck.schema,
                    resolvedCheck.table,
                  )
                : candidateTable;
            input.column = input.searchTerm;
            input.searchTerm = rawShiftedSearchParam;
            didShiftSearchParam = true;
            if (shiftedSearchSource === "techniques") {
              input.techniques = ["exact", "fuzzy", "phonetic"];
              techniques = ["exact", "fuzzy", "phonetic"];
            } else if (shiftedSearchSource === "fuzzyThreshold") {
              input.fuzzyThreshold = 0.6;
            } else if (shiftedSearchSource === "limit") {
              input.limit = 100;
            } else if (shiftedSearchSource === "includeFacets") {
              input.includeFacets = false;
            } else if (
              shiftedSearchSource === "whereClause" &&
              input.conditions === undefined
            ) {
              input.whereClause = undefined;
            }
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
  };
  let tableCheck = await resolveTextSchemaTarget(
    adapter,
    input.schema,
    resolveTableFallback,
    getSchemaTableHint(input.table, input.schema),
  );
  if (
    input.schema === undefined &&
    typeof rawShiftedSearchParam === "string" &&
    !didShiftSearchParam &&
    parseTableReference(input.table).schema === undefined
  ) {
    const initialCols = await getTableColumnSet(adapter, tableCheck);
    const cleanColSchema = unquoteIdentifier(input.column.trim());
    if (
      cleanColSchema !== "" &&
      !initialCols.has(cleanColSchema.toLowerCase())
    ) {
      try {
        const dbListCol = await adapter.executeReadQuery(
          "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
          [cleanColSchema],
        );
        if ((dbListCol.rows ?? []).length > 0) {
          const swappedTable = buildAttachedCandidateTable(
            cleanColSchema,
            input.table,
          );
          const swappedCheck = await validateTableExists(adapter, swappedTable);
          tableCheck = swappedCheck;
          input.table = swappedTable;
          input.column = input.searchTerm;
          input.searchTerm = rawShiftedSearchParam;
          didShiftSearchParam = true;
          if (shiftedSearchSource === "techniques") {
            input.techniques = ["exact", "fuzzy", "phonetic"];
            techniques = ["exact", "fuzzy", "phonetic"];
          } else if (shiftedSearchSource === "fuzzyThreshold") {
            input.fuzzyThreshold = 0.6;
          } else if (shiftedSearchSource === "limit") {
            input.limit = 100;
          } else if (shiftedSearchSource === "includeFacets") {
            input.includeFacets = false;
          } else if (
            shiftedSearchSource === "whereClause" &&
            input.conditions === undefined
          ) {
            input.whereClause = undefined;
          }
        }
      } catch {
        // Keep original tableCheck
      }
    }
  }
  if (deferredParseError !== undefined && !didShiftSearchParam) {
    throw deferredParseError;
  }
  const resolvedCol = await validateColumnExists(
    adapter,
    input.table,
    input.column,
  );

  const table = formatRegexTable(input.table, tableCheck);
  const validColumns = await getTableColumnSet(adapter, tableCheck);
  const bareCol = resolveBareColumnName(
    resolvedCol,
    tableCheck.table,
    validColumns,
    tableCheck.schema,
  );
  const column =
    !validColumns.has(bareCol.toLowerCase()) &&
    ["rowid", "_rowid_", "oid"].includes(bareCol.toLowerCase())
      ? bareCol.toLowerCase()
      : quoteSingleIdentifier(bareCol);

  return {
    input,
    techniques,
    tableCheck,
    table,
    validColumns,
    column,
  };
}
