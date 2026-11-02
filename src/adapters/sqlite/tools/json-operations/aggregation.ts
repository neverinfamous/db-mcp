/**
 * JSON Aggregation Tools
 *
 * Group-array and group-object tools using json_group_array() and json_group_object().
 */

import {
  buildWhereClause,
  getWhereClause,
} from "../../../../utils/where-clause.js";
import { parseJsonValue } from "../../json-utils.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
  validateAggregateFunction,
  validateSafeExpression,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
  DbMcpError,
  ErrorCategory,
} from "../../../../utils/errors/index.js";
import {
  JsonGroupArrayOutputSchema,
  JsonGroupObjectOutputSchema,
  JsonGroupArraySchema,
  JsonGroupObjectSchema,
} from "../../schemas/json.js";
import { resolveAliases } from "../../types.js";
import {
  preprocessTableParams,
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { validateColumnExists } from "../column-validation.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  resolveConditionsPolymorphism,
  isRowidAlias,
  unwrapSingleStringFields,
  resolveNormalizedConditions,
  resolveAndValidateGroupColumn,
  resolveAndValidateAggregateExpression,
} from "./helpers.js";

function normalizeExpressionTableReferences(
  expr: string,
  resolvedTableName: string,
  resolvedSchema?: string | null,
): string {
  if (
    resolvedSchema === undefined ||
    resolvedSchema === null ||
    resolvedSchema === ""
  ) {
    return expr;
  }
  const parts = expr.split(/('(?:[^']|'')*')/g);
  const threePartRegex =
    /((?:[a-zA-Z_]\w*|"(?:[^"]|"")+"|`(?:[^`]|``)+`|\[[^\]]+\]))\.((?:[a-zA-Z_]\w*|"(?:[^"]|"")+"|`(?:[^`]|``)+`|\[[^\]]+\]))\.((?:[a-zA-Z_]\w*|"(?:[^"]|"")+"|`(?:[^`]|``)+`|\[[^\]]+\]))/g;
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      return part.replace(
        threePartRegex,
        (full, schemaTok: string, tableTok: string, colTok: string) => {
          if (
            unquoteIdentifier(schemaTok).toLowerCase() ===
              resolvedSchema.toLowerCase() &&
            unquoteIdentifier(tableTok).toLowerCase() ===
              resolvedTableName.toLowerCase()
          ) {
            return `${quoteSingleIdentifier(resolvedTableName)}.${colTok}`;
          }
          return full;
        },
      );
    })
    .join("");
}

async function resolveColumnOrExpression(
  adapter: SqliteAdapter,
  rawTable: string,
  resolvedTableName: string,
  colInput: string,
  safeTable: string,
  allowExpressions: boolean,
  paramName: string,
  resolvedSchema?: string | null,
): Promise<string> {
  if (!allowExpressions) {
    return resolveAndValidateGroupColumn(
      adapter,
      rawTable,
      resolvedTableName,
      colInput,
      safeTable,
      resolvedSchema,
    );
  }
  try {
    return await resolveAndValidateGroupColumn(
      adapter,
      rawTable,
      resolvedTableName,
      colInput,
      safeTable,
      resolvedSchema,
    );
  } catch (err: unknown) {
    if (isRowidAlias(colInput, resolvedTableName, resolvedSchema)) {
      throw err;
    }
    validateSafeExpression(colInput, paramName);
    return normalizeExpressionTableReferences(
      colInput,
      resolvedTableName,
      resolvedSchema,
    );
  }
}

function collectRowidCols(
  allowExpressions: boolean,
  cols: (string | undefined)[],
): string[] {
  const rowidCols = new Set<string>();
  for (const col of cols) {
    if (col === undefined) continue;
    if (allowExpressions) {
      const stripped = col.replace(/'(?:[^']|'')*'/g, "");
      if (/\browid\b/i.test(stripped)) rowidCols.add("rowid");
      if (/\b_rowid_\b/i.test(stripped)) rowidCols.add("_rowid_");
      if (/\boid\b/i.test(stripped)) rowidCols.add("oid");
    } else {
      const unquoted = unquoteIdentifier(col).toLowerCase();
      if (
        unquoted === "rowid" ||
        unquoted === "_rowid_" ||
        unquoted === "oid"
      ) {
        rowidCols.add(unquoted);
      }
    }
  }
  return [...rowidCols];
}

function splitLastUnquotedDotInRef(
  ref: string,
): { prefix: string; suffix: string } | null {
  let inQuote: string | null = null;
  let lastDot = -1;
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
      lastDot = i;
    }
  }
  if (lastDot <= 0 || lastDot >= ref.length - 1) return null;
  return {
    prefix: ref.slice(0, lastDot).trim(),
    suffix: ref.slice(lastDot + 1).trim(),
  };
}

function formatSchemaTableCombo(schemaInput: string, tableInput: string): string {
  const cleanSchema = unquoteIdentifier(schemaInput.trim()).trim();
  const cleanTbl = unquoteIdentifier(tableInput.trim()).trim();
  const isSimple =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchema) &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTbl);
  return isSimple
    ? `${cleanSchema}.${cleanTbl}`
    : `"${cleanSchema.replace(/"/g, '""')}"."${cleanTbl.replace(/"/g, '""')}"`;
}

function isWhereLikeSqlString(val: string): boolean {
  const trimmed = val.trim();
  if (/^\s*case\b[\s\S]*\bend\s*$/i.test(trimmed)) return false;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return true;
  const unquoted = trimmed
    .replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]/g, " ")
    .replace(/->>?/g, " ");
  return /[=<>!;]|--|\/\*|\s+(?:is|in|like|glob|between|and|or|not)\s+|^\s*not\s+/i.test(
    unquoted,
  );
}

async function isKnownSchemaName(
  adapter: SqliteAdapter,
  candidate: string,
): Promise<boolean> {
  const clean = unquoteIdentifier(candidate.trim()).trim().toLowerCase();
  if (clean === "") return false;
  if (clean === "main" || clean === "temp") return true;
  try {
    const dbRes = await adapter.executeReadQuery(
      "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?) LIMIT 1",
      [clean],
    );
    return (dbRes.rows?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

async function isActualTableColumn(
  adapter: SqliteAdapter,
  tableRef: string,
  colCandidate: string,
): Promise<boolean> {
  try {
    await validateColumnExists(adapter, tableRef, colCandidate);
    return true;
  } catch {
    return false;
  }
}

async function resolveGroupArrayTableAndColumns(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<unknown> {
  if (!isRecord(params)) return params;
  const rawTable = params["table"];
  if (typeof rawTable !== "string" || rawTable.trim() === "") {
    const rawVC = params["valueColumn"];
    if (typeof rawVC === "string" && rawVC.trim() !== "") {
      const trimmedVC = rawVC.trim();
      const unquotedVC = unquoteIdentifier(trimmedVC);
      const vcSplit =
        splitLastUnquotedDotInRef(trimmedVC) ??
        (unquotedVC !== trimmedVC
          ? splitLastUnquotedDotInRef(unquotedVC)
          : null);
      if (vcSplit !== null) {
        const candidateParams = preprocessTableParams({
          ...params,
          table: vcSplit.prefix,
          valueColumn: vcSplit.suffix,
        });
        const candidateTable =
          isRecord(candidateParams) &&
          typeof candidateParams["table"] === "string"
            ? candidateParams["table"]
            : vcSplit.prefix;
        if (
          (await validateConvenienceTableExists(adapter, candidateTable)) ===
          null
        ) {
          return candidateParams;
        }
      }
    }
    return params;
  }

  const trimmedRawTable = rawTable.trim();
  const unquotedRawTable = unquoteIdentifier(trimmedRawTable);
  const directExists = await validateConvenienceTableExists(adapter, rawTable);
  if (directExists === null) {
    const rawValCol = params["valueColumn"];
    if (
      typeof rawValCol === "string" &&
      rawValCol.trim() !== "" &&
      params["groupByColumn"] !== undefined &&
      splitLastUnquotedDotInRef(trimmedRawTable) === null &&
      (await isKnownSchemaName(adapter, rawValCol))
    ) {
      const swappedTable = formatSchemaTableCombo(rawValCol, rawTable);
      if (
        (await validateConvenienceTableExists(adapter, swappedTable)) ===
          null &&
        !(await isActualTableColumn(adapter, rawTable, rawValCol))
      ) {
        const next: Record<string, unknown> = {
          ...params,
          table: swappedTable,
          valueColumn: params["groupByColumn"],
        };
        if (
          typeof params["whereClause"] === "string" &&
          params["conditions"] === undefined &&
          !isWhereLikeSqlString(params["whereClause"])
        ) {
          next["groupByColumn"] = params["whereClause"];
          delete next["whereClause"];
        } else {
          delete next["groupByColumn"];
        }
        return next;
      }
    }
    return params;
  }

  const split =
    splitLastUnquotedDotInRef(trimmedRawTable) ??
    (unquotedRawTable !== trimmedRawTable
      ? splitLastUnquotedDotInRef(unquotedRawTable)
      : null);
  if (split !== null) {
    let resolvedPrefix = split.prefix;
    let resolvedSuffix = split.suffix;
    let prefixExists = await validateConvenienceTableExists(
      adapter,
      resolvedPrefix,
    );
    if (prefixExists !== null) {
      const unquotedSuffix = unquoteIdentifier(split.suffix.trim());
      if (unquotedSuffix !== split.suffix.trim()) {
        const innerSplit = splitLastUnquotedDotInRef(unquotedSuffix);
        if (innerSplit !== null) {
          const candidatePrefix = `${split.prefix}.${innerSplit.prefix}`;
          if (
            (await validateConvenienceTableExists(adapter, candidatePrefix)) ===
            null
          ) {
            resolvedPrefix = candidatePrefix;
            resolvedSuffix = innerSplit.suffix;
            prefixExists = null;
          }
        }
      }
    }
    if (prefixExists === null) {
      const rawValCol = params["valueColumn"];
      if (
        typeof rawValCol === "string" &&
        rawValCol.trim() !== "" &&
        splitLastUnquotedDotInRef(resolvedPrefix) === null &&
        (await isKnownSchemaName(adapter, rawValCol))
      ) {
        const schemaQualifiedPrefix = formatSchemaTableCombo(
          rawValCol,
          resolvedPrefix,
        );
        if (
          (await validateConvenienceTableExists(
            adapter,
            schemaQualifiedPrefix,
          )) === null &&
          (params["groupByColumn"] !== undefined ||
            !(await isActualTableColumn(adapter, resolvedPrefix, rawValCol)))
        ) {
          return {
            ...params,
            table: schemaQualifiedPrefix,
            valueColumn: resolvedSuffix,
          };
        }
      }
      if (rawValCol === undefined) {
        return {
          ...params,
          table: resolvedPrefix,
          valueColumn: resolvedSuffix,
        };
      }
      if (params["groupByColumn"] === undefined) {
        const next: Record<string, unknown> = {
          ...params,
          table: resolvedPrefix,
          valueColumn: resolvedSuffix,
        };
        if (typeof rawValCol === "boolean") {
          next["allowExpressions"] ??= rawValCol;
        } else if (
          typeof rawValCol === "number" ||
          typeof rawValCol === "bigint"
        ) {
          if (params["limit"] === undefined) {
            next["limit"] = rawValCol;
          } else if (params["offset"] === undefined) {
            next["offset"] = params["limit"];
            next["limit"] = rawValCol;
          }
        } else if (isRecord(rawValCol) || Array.isArray(rawValCol)) {
          next["conditions"] ??= rawValCol;
          return resolveConditionsPolymorphism(next);
        } else if (
          typeof rawValCol === "string" &&
          isWhereLikeSqlString(rawValCol)
        ) {
          next["whereClause"] ??= rawValCol;
          return resolveConditionsPolymorphism(next);
        } else {
          next["groupByColumn"] = rawValCol;
        }
        return next;
      }
    }
    return params;
  }

  const rawValCol = params["valueColumn"];
  if (typeof rawValCol === "string" && rawValCol.trim() !== "") {
    const combinedTable = formatSchemaTableCombo(rawTable, rawValCol);
    const combinedExists = await validateConvenienceTableExists(
      adapter,
      combinedTable,
    );
    if (combinedExists === null && params["groupByColumn"] !== undefined) {
      const next: Record<string, unknown> = {
        ...params,
        table: combinedTable,
        valueColumn: params["groupByColumn"],
      };
      if (
        typeof params["whereClause"] === "string" &&
        params["conditions"] === undefined &&
        !isWhereLikeSqlString(params["whereClause"])
      ) {
        next["groupByColumn"] = params["whereClause"];
        delete next["whereClause"];
      } else {
        delete next["groupByColumn"];
      }
      return next;
    }
    const valSplit = splitLastUnquotedDotInRef(rawValCol.trim());
    if (valSplit !== null) {
      const dottedCombined = formatSchemaTableCombo(rawTable, valSplit.prefix);
      const dottedExists = await validateConvenienceTableExists(
        adapter,
        dottedCombined,
      );
      if (dottedExists === null) {
        return {
          ...params,
          table: dottedCombined,
          valueColumn: valSplit.suffix,
        };
      }
    }
  }
  return params;
}

function applyGroupObjectSchemaTableShift(
  params: Record<string, unknown>,
  combinedTable: string,
): Record<string, unknown> {
  const next: Record<string, unknown> = {
    ...params,
    table: combinedTable,
  };
  if (
    params["valueColumn"] !== undefined &&
    params["aggregateFunction"] !== undefined
  ) {
    next["keyColumn"] = params["valueColumn"];
    delete next["valueColumn"];
  } else if (
    params["groupByColumn"] !== undefined &&
    params["aggregateFunction"] === undefined
  ) {
    next["keyColumn"] = params["valueColumn"];
    next["valueColumn"] = params["groupByColumn"];
    if (
      typeof params["whereClause"] === "string" &&
      params["conditions"] === undefined &&
      !isWhereLikeSqlString(params["whereClause"])
    ) {
      next["groupByColumn"] = params["whereClause"];
      delete next["whereClause"];
    } else {
      delete next["groupByColumn"];
    }
  } else {
    delete next["keyColumn"];
  }
  return next;
}

async function resolveGroupObjectTableAndColumns(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<unknown> {
  if (!isRecord(params)) return params;
  const rawTable = params["table"];
  if (typeof rawTable !== "string" || rawTable.trim() === "") {
    for (const colField of ["keyColumn", "valueColumn"] as const) {
      const rawCol = params[colField];
      if (typeof rawCol === "string" && rawCol.trim() !== "") {
        const trimmedCol = rawCol.trim();
        const unquotedCol = unquoteIdentifier(trimmedCol);
        const colSplit =
          splitLastUnquotedDotInRef(trimmedCol) ??
          (unquotedCol !== trimmedCol
            ? splitLastUnquotedDotInRef(unquotedCol)
            : null);
        if (colSplit !== null) {
          const candidateParams = preprocessTableParams({
            ...params,
            table: colSplit.prefix,
            [colField]: colSplit.suffix,
          });
          const candidateTable =
            isRecord(candidateParams) &&
            typeof candidateParams["table"] === "string"
              ? candidateParams["table"]
              : colSplit.prefix;
          if (
            (await validateConvenienceTableExists(adapter, candidateTable)) ===
            null
          ) {
            return candidateParams;
          }
        }
      }
    }
    return params;
  }

  const trimmedRawTable = rawTable.trim();
  const unquotedRawTable = unquoteIdentifier(trimmedRawTable);
  const directExists = await validateConvenienceTableExists(adapter, rawTable);
  if (directExists === null) {
    const rawKeyCol = params["keyColumn"];
    if (
      typeof rawKeyCol === "string" &&
      rawKeyCol.trim() !== "" &&
      (params["valueColumn"] !== undefined ||
        params["aggregateFunction"] !== undefined) &&
      splitLastUnquotedDotInRef(trimmedRawTable) === null &&
      (await isKnownSchemaName(adapter, rawKeyCol))
    ) {
      const swappedTable = formatSchemaTableCombo(rawKeyCol, rawTable);
      if (
        (await validateConvenienceTableExists(adapter, swappedTable)) ===
          null &&
        !(await isActualTableColumn(adapter, rawTable, rawKeyCol))
      ) {
        return applyGroupObjectSchemaTableShift(params, swappedTable);
      }
    }
    return params;
  }

  const split =
    splitLastUnquotedDotInRef(trimmedRawTable) ??
    (unquotedRawTable !== trimmedRawTable
      ? splitLastUnquotedDotInRef(unquotedRawTable)
      : null);
  if (split !== null) {
    let resolvedPrefix = split.prefix;
    let resolvedSuffix = split.suffix;
    let prefixExists = await validateConvenienceTableExists(
      adapter,
      resolvedPrefix,
    );
    if (prefixExists !== null) {
      const unquotedSuffix = unquoteIdentifier(split.suffix.trim());
      if (unquotedSuffix !== split.suffix.trim()) {
        const innerSplit = splitLastUnquotedDotInRef(unquotedSuffix);
        if (innerSplit !== null) {
          const candidatePrefix = `${split.prefix}.${innerSplit.prefix}`;
          if (
            (await validateConvenienceTableExists(adapter, candidatePrefix)) ===
            null
          ) {
            resolvedPrefix = candidatePrefix;
            resolvedSuffix = innerSplit.suffix;
            prefixExists = null;
          }
        }
      }
    }
    if (prefixExists === null) {
      const rawKeyCol = params["keyColumn"];
      const rawValCol = params["valueColumn"];
      if (
        rawKeyCol === undefined &&
        typeof rawValCol === "string" &&
        rawValCol.trim() !== "" &&
        params["aggregateFunction"] === undefined &&
        splitLastUnquotedDotInRef(resolvedPrefix) === null &&
        (await isKnownSchemaName(adapter, rawValCol))
      ) {
        const schemaQualifiedPrefix = formatSchemaTableCombo(
          rawValCol,
          resolvedPrefix,
        );
        if (
          (await validateConvenienceTableExists(
            adapter,
            schemaQualifiedPrefix,
          )) === null &&
          !(await isActualTableColumn(adapter, resolvedPrefix, rawValCol))
        ) {
          return {
            ...params,
            table: schemaQualifiedPrefix,
            valueColumn: resolvedSuffix,
          };
        }
      }
      if (
        rawKeyCol === undefined &&
        rawValCol === undefined &&
        params["aggregateFunction"] === undefined
      ) {
        return {
          ...params,
          table: resolvedPrefix,
          valueColumn: resolvedSuffix,
        };
      }
      if (
        rawKeyCol === undefined &&
        (rawValCol !== undefined || params["aggregateFunction"] !== undefined)
      ) {
        if (params["aggregateFunction"] === undefined) {
          if (typeof rawValCol === "boolean") {
            return {
              ...params,
              table: resolvedPrefix,
              valueColumn: resolvedSuffix,
              allowExpressions: params["allowExpressions"] ?? rawValCol,
            };
          }
          if (typeof rawValCol === "number" || typeof rawValCol === "bigint") {
            const next: Record<string, unknown> = {
              ...params,
              table: resolvedPrefix,
              valueColumn: resolvedSuffix,
            };
            if (params["limit"] === undefined) {
              next["limit"] = rawValCol;
            } else if (params["offset"] === undefined) {
              next["offset"] = params["limit"];
              next["limit"] = rawValCol;
            }
            return next;
          }
          if (isRecord(rawValCol) || Array.isArray(rawValCol)) {
            return resolveConditionsPolymorphism({
              ...params,
              table: resolvedPrefix,
              valueColumn: resolvedSuffix,
              conditions: params["conditions"] ?? rawValCol,
            });
          }
          if (
            typeof rawValCol === "string" &&
            isWhereLikeSqlString(rawValCol)
          ) {
            return resolveConditionsPolymorphism({
              ...params,
              table: resolvedPrefix,
              valueColumn: resolvedSuffix,
              whereClause: params["whereClause"] ?? rawValCol,
            });
          }
        }
        return {
          ...params,
          table: resolvedPrefix,
          keyColumn: resolvedSuffix,
        };
      }
      if (
        rawKeyCol !== undefined &&
        (rawValCol !== undefined || params["aggregateFunction"] !== undefined) &&
        params["groupByColumn"] === undefined &&
        (params["aggregateFunction"] === undefined || rawValCol !== undefined)
      ) {
        return {
          ...params,
          table: resolvedPrefix,
          keyColumn: resolvedSuffix,
          valueColumn: rawKeyCol,
          groupByColumn: rawValCol,
        };
      }
    }
    return params;
  }

  const rawKeyCol = params["keyColumn"];
  if (typeof rawKeyCol === "string" && rawKeyCol.trim() !== "") {
    const combinedTable = formatSchemaTableCombo(rawTable, rawKeyCol);
    if (
      (await validateConvenienceTableExists(adapter, combinedTable)) === null
    ) {
      return applyGroupObjectSchemaTableShift(params, combinedTable);
    }
    if (await isKnownSchemaName(adapter, rawKeyCol)) {
      const swappedTable = formatSchemaTableCombo(rawKeyCol, rawTable);
      if (
        (await validateConvenienceTableExists(adapter, swappedTable)) === null
      ) {
        return applyGroupObjectSchemaTableShift(params, swappedTable);
      }
    }
  }

  const rawValCol = params["valueColumn"];
  if (
    rawKeyCol === undefined &&
    typeof rawValCol === "string" &&
    rawValCol.trim() !== ""
  ) {
    const valSplit = splitLastUnquotedDotInRef(rawValCol.trim());
    if (valSplit !== null) {
      const dottedCombined = formatSchemaTableCombo(rawTable, valSplit.prefix);
      const dottedExists = await validateConvenienceTableExists(
        adapter,
        dottedCombined,
      );
      if (dottedExists === null) {
        return {
          ...params,
          table: dottedCombined,
          valueColumn: valSplit.suffix,
        };
      }
    }
  }

  return params;
}

/**
 * Aggregate values into JSON array
 */
export function createJsonGroupArrayTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_group_array",
    description:
      "Aggregate column values into a JSON array using json_group_array().",
    group: "json",
    inputSchema: JsonGroupArraySchema,
    outputSchema: JsonGroupArrayOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Group Array"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        const aliasedParams = await resolveGroupArrayTableAndColumns(
          adapter,
          unwrapSingleStringFields(
            preprocessTableParams(
              resolveConditionsPolymorphism(
                resolveAliases(params, {
                  tableName: "table",
                  name: "table",
                  tbl: "table",
                  column: "valueColumn",
                  columnName: "valueColumn",
                  col: "valueColumn",
                  valColumn: "valueColumn",
                  value: "valueColumn",
                  groupBy: "groupByColumn",
                  groupColumn: "groupByColumn",
                  group: "groupByColumn",
                  allowExpression: "allowExpressions",
                  expressions: "allowExpressions",
                  condition: "conditions",
                  filter: "conditions",
                  where: "whereClause",
                  maxResults: "limit",
                  maxRows: "limit",
                  topK: "limit",
                  skip: "offset",
                  pageOffset: "offset",
                }),
              ),
            ),
            ["table", "valueColumn", "groupByColumn"],
          ),
        );
        input = JsonGroupArraySchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const tableError = await validateConvenienceTableExists(
          adapter,
          input.table,
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
        );
        const safeTable = resolvedTarget.safeTable;
        const subqueryAlias = quoteSingleIdentifier(resolvedTarget.table);

        // Validate as identifier unless allowExpressions is true
        // Build inner query to apply limit BEFORE aggregation to prevent massive payloads/OOM
        const valCol = await resolveColumnOrExpression(
          adapter,
          input.table,
          resolvedTarget.table,
          input.valueColumn,
          safeTable,
          input.allowExpressions,
          "valueColumn",
          resolvedTarget.schema,
        );

        let groupByCol: string | undefined;
        let groupAlias: string | undefined;
        if (input.groupByColumn) {
          groupByCol = await resolveColumnOrExpression(
            adapter,
            input.table,
            resolvedTarget.table,
            input.groupByColumn,
            safeTable,
            input.allowExpressions,
            "groupByColumn",
            resolvedTarget.schema,
          );
          groupAlias =
            input.allowExpressions ||
            groupByCol === '"array_result"' ||
            groupByCol === '"object_result"'
              ? '"group_val"'
              : groupByCol;
        }

        const normalizedConditions = await resolveNormalizedConditions(
          adapter,
          input.table,
          resolvedTarget,
          input.conditions,
        );

        const rowidCols = collectRowidCols(input.allowExpressions, [
          valCol,
          groupByCol,
        ]);
        let innerSql =
          rowidCols.length > 0
            ? `SELECT ${rowidCols.join(", ")}, * FROM ${safeTable}`
            : `SELECT * FROM ${safeTable}`;
        if (normalizedConditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            innerSql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }

        innerSql +=
          input.offset > 0
            ? ` LIMIT ${input.limit} OFFSET ${input.offset}`
            : ` LIMIT ${input.limit}`;

        const safeGroupSelectExpr =
          groupByCol !== undefined && groupAlias !== undefined
            ? `CASE WHEN typeof(${groupByCol}) = 'integer' AND (${groupByCol} > 9007199254740991 OR ${groupByCol} < -9007199254740991) THEN CAST(${groupByCol} AS TEXT) ELSE ${groupByCol} END AS ${groupAlias}`
            : undefined;
        let sql = `SELECT json_group_array(${valCol}) as array_result FROM (${innerSql}) AS ${subqueryAlias}`;
        if (groupByCol !== undefined && safeGroupSelectExpr !== undefined) {
          sql = `SELECT ${safeGroupSelectExpr}, json_group_array(${valCol}) as array_result FROM (${innerSql}) AS ${subqueryAlias} GROUP BY ${groupByCol}`;
        }

        let result;
        try {
          result = await adapter.executeReadQuery(sql, queryParams);
        } catch (error: unknown) {
          if (
            rowidCols.length > 0 &&
            error !== null &&
            typeof error === "object" &&
            "code" in error &&
            error.code === "COLUMN_NOT_FOUND" &&
            "message" in error &&
            typeof error.message === "string" &&
            /\b(rowid|_rowid_|oid)\b/i.test(error.message) &&
            !isRowidAlias(
              input.valueColumn,
              resolvedTarget.table,
              resolvedTarget.schema,
            ) &&
            (input.groupByColumn === undefined ||
              !isRowidAlias(
                input.groupByColumn,
                resolvedTarget.table,
                resolvedTarget.schema,
              ))
          ) {
            let fallbackInnerSql = `SELECT * FROM ${safeTable}`;
            if (normalizedConditions || input.whereClause) {
              const { sql: whereSql } = buildWhereClause(
                normalizedConditions,
                getWhereClause(input),
              );
              if (whereSql !== "") {
                fallbackInnerSql += ` WHERE ${whereSql}`;
              }
            }
            fallbackInnerSql +=
              input.offset > 0
                ? ` LIMIT ${input.limit} OFFSET ${input.offset}`
                : ` LIMIT ${input.limit}`;
            let fallbackSql = `SELECT json_group_array(${valCol}) as array_result FROM (${fallbackInnerSql}) AS ${subqueryAlias}`;
            if (groupByCol !== undefined && safeGroupSelectExpr !== undefined) {
              fallbackSql = `SELECT ${safeGroupSelectExpr}, json_group_array(${valCol}) as array_result FROM (${fallbackInnerSql}) AS ${subqueryAlias} GROUP BY ${groupByCol}`;
            }
            result = await adapter.executeReadQuery(fallbackSql, queryParams);
          } else {
            throw error;
          }
        }

        const groupAliasKey =
          groupAlias !== undefined ? unquoteIdentifier(groupAlias) : undefined;
        const parsedRows =
          result.rows?.map((row) => {
            const parsedRow: Record<string, unknown> = { ...row };
            if (
              Object.prototype.hasOwnProperty.call(parsedRow, "array_result")
            ) {
              parsedRow["array_result"] = parseJsonValue(
                parsedRow["array_result"],
              );
            }
            if (
              groupAliasKey &&
              Object.prototype.hasOwnProperty.call(parsedRow, groupAliasKey)
            ) {
              const gv = parsedRow[groupAliasKey];
              if (gv instanceof Buffer || gv instanceof Uint8Array) {
                throw new ValidationError(
                  "JSONB blob cannot be parsed directly. Use json() in SQL query.",
                  "JSON_PARSE_ERROR",
                );
              }
            }
            return parsedRow;
          }) ?? [];

        return {
          success: true,
          rowCount: parsedRows.length,
          rows: parsedRows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Aggregate key-value pairs into JSON object
 */
export function createJsonGroupObjectTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_group_object",
    description:
      "Aggregate key-value pairs into a JSON object using json_group_object().",
    group: "json",
    inputSchema: JsonGroupObjectSchema,
    outputSchema: JsonGroupObjectOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Group Object"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        const hasKeyCol =
          isRecord(params) &&
          (params["keyColumn"] !== undefined ||
            params["key"] !== undefined ||
            params["keyCol"] !== undefined ||
            params["keyColumnName"] !== undefined);
        const hasValueOrAgg =
          isRecord(params) &&
          (params["valueColumn"] !== undefined ||
            params["value"] !== undefined ||
            params["valColumn"] !== undefined ||
            params["valueCol"] !== undefined ||
            params["valueColumnName"] !== undefined ||
            params["aggregateFunction"] !== undefined ||
            params["aggregate"] !== undefined ||
            params["agg"] !== undefined ||
            params["aggFunction"] !== undefined);
        const columnTarget =
          !hasKeyCol && hasValueOrAgg ? "keyColumn" : "valueColumn";

        const aliasedParams = await resolveGroupObjectTableAndColumns(
          adapter,
          unwrapSingleStringFields(
            preprocessTableParams(
              resolveConditionsPolymorphism(
                resolveAliases(params, {
                  tableName: "table",
                  name: "table",
                  tbl: "table",
                  key: "keyColumn",
                  keyCol: "keyColumn",
                  keyColumnName: "keyColumn",
                  value: "valueColumn",
                  valColumn: "valueColumn",
                  valueCol: "valueColumn",
                  valueColumnName: "valueColumn",
                  column: columnTarget,
                  columnName: columnTarget,
                  col: columnTarget,
                  groupBy: "groupByColumn",
                  groupColumn: "groupByColumn",
                  group: "groupByColumn",
                  aggregate: "aggregateFunction",
                  agg: "aggregateFunction",
                  aggFunction: "aggregateFunction",
                  allowExpression: "allowExpressions",
                  expressions: "allowExpressions",
                  condition: "conditions",
                  filter: "conditions",
                  where: "whereClause",
                  maxResults: "limit",
                  maxRows: "limit",
                  topK: "limit",
                  skip: "offset",
                  pageOffset: "offset",
                }),
              ),
            ),
            [
              "table",
              "keyColumn",
              "valueColumn",
              "groupByColumn",
              "aggregateFunction",
            ],
          ),
        );
        input = JsonGroupObjectSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        if (input.aggregateFunction && input.valueColumn) {
          throw new ValidationError(
            "Cannot specify both valueColumn and aggregateFunction. Use aggregateFunction for aggregates or valueColumn for standard grouping.",
            "VALIDATION_ERROR",
          );
        }
        if (!input.aggregateFunction && !input.valueColumn) {
          throw new ValidationError(
            "valueColumn is required unless using aggregateFunction parameter",
            "VALIDATION_ERROR",
          );
        }

        const tableError = await validateConvenienceTableExists(
          adapter,
          input.table,
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
        );
        const safeTable = resolvedTarget.safeTable;
        const subqueryAlias = quoteSingleIdentifier(resolvedTarget.table);

        const normalizedConditions = await resolveNormalizedConditions(
          adapter,
          input.table,
          resolvedTarget,
          input.conditions,
        );

        let groupByCol: string | undefined;
        let groupAlias: string | undefined;
        if (input.groupByColumn) {
          groupByCol = await resolveColumnOrExpression(
            adapter,
            input.table,
            resolvedTarget.table,
            input.groupByColumn,
            safeTable,
            input.allowExpressions,
            "groupByColumn",
            resolvedTarget.schema,
          );
          groupAlias =
            input.allowExpressions ||
            groupByCol === '"object_result"' ||
            groupByCol === '"array_result"'
              ? '"group_val"'
              : groupByCol;
        }

        // Handle aggregate function mode - uses subquery pattern
        if (input.aggregateFunction) {
          validateAggregateFunction(input.aggregateFunction);
          const safeAggExpr = await resolveAndValidateAggregateExpression(
            adapter,
            input.table,
            resolvedTarget.table,
            input.aggregateFunction,
            safeTable,
            resolvedTarget.schema,
          );

          let keyCol: string;
          if (input.keyColumn) {
            keyCol = await resolveColumnOrExpression(
              adapter,
              input.table,
              resolvedTarget.table,
              input.keyColumn,
              safeTable,
              input.allowExpressions,
              "keyColumn",
              resolvedTarget.schema,
            );
          } else {
            keyCol = "rowid";
          }

          let subquery = "";
          let outerSelect = "";
          let outerGroupBy = "";

          if (groupByCol !== undefined && groupAlias !== undefined) {
            subquery = `SELECT ${groupByCol} as group_key, ${keyCol} as agg_key, ${safeAggExpr} as agg_value FROM ${safeTable}`;
            const whereConditions = [`${keyCol} IS NOT NULL`];
            if (normalizedConditions || input.whereClause) {
              const { sql: whereSql, params: whereParams } = buildWhereClause(
                normalizedConditions,
                getWhereClause(input),
              );
              if (whereSql !== "") {
                whereConditions.push(`(${whereSql})`);
                queryParams.push(...whereParams);
              }
            }
            subquery += ` WHERE ${whereConditions.join(" AND ")}`;
            subquery += ` GROUP BY ${groupByCol}, ${keyCol}`;
            subquery +=
              input.offset > 0
                ? ` LIMIT ${input.limit} OFFSET ${input.offset}`
                : ` LIMIT ${input.limit}`;

            outerSelect = `CASE WHEN typeof(_sub.group_key) = 'integer' AND (_sub.group_key > 9007199254740991 OR _sub.group_key < -9007199254740991) THEN CAST(_sub.group_key AS TEXT) ELSE _sub.group_key END AS ${groupAlias}, json_group_object(_sub.agg_key, _sub.agg_value) as object_result`;
            outerGroupBy = ` GROUP BY _sub.group_key`;
          } else {
            subquery = `SELECT ${keyCol} as agg_key, ${safeAggExpr} as agg_value FROM ${safeTable}`;
            const whereConditions = [`${keyCol} IS NOT NULL`];
            if (normalizedConditions || input.whereClause) {
              const { sql: whereSql, params: whereParams } = buildWhereClause(
                normalizedConditions,
                getWhereClause(input),
              );
              if (whereSql !== "") {
                whereConditions.push(`(${whereSql})`);
                queryParams.push(...whereParams);
              }
            }
            subquery += ` WHERE ${whereConditions.join(" AND ")}`;
            subquery += ` GROUP BY ${keyCol}`;
            subquery +=
              input.offset > 0
                ? ` LIMIT ${input.limit} OFFSET ${input.offset}`
                : ` LIMIT ${input.limit}`;

            outerSelect = `json_group_object(_sub.agg_key, _sub.agg_value) as object_result`;
          }

          const sql = `SELECT ${outerSelect} FROM (${subquery}) AS _sub${outerGroupBy}`;
          let result;
          try {
            result = await adapter.executeReadQuery(sql, queryParams);
          } catch (error: unknown) {
            if (
              error !== null &&
              typeof error === "object" &&
              "code" in error &&
              error.code === "COLUMN_NOT_FOUND" &&
              "message" in error &&
              typeof error.message === "string" &&
              /\b(rowid|_rowid_|oid)\b/i.test(error.message)
            ) {
              if (!input.keyColumn) {
                throw new ValidationError(
                  "keyColumn is required for views and WITHOUT ROWID tables",
                  "VALIDATION_ERROR",
                );
              }
            }
            throw error;
          }

          const groupAliasKey =
            groupAlias !== undefined ? unquoteIdentifier(groupAlias) : undefined;
          const parsedRows =
            result.rows?.map((row) => {
              const parsedRow: Record<string, unknown> = { ...row };
              if (
                Object.prototype.hasOwnProperty.call(parsedRow, "object_result")
              ) {
                parsedRow["object_result"] = parseJsonValue(
                  parsedRow["object_result"],
                );
              }
              if (
                groupAliasKey &&
                Object.prototype.hasOwnProperty.call(parsedRow, groupAliasKey)
              ) {
                const gv = parsedRow[groupAliasKey];
                if (gv instanceof Buffer || gv instanceof Uint8Array) {
                  throw new DbMcpError(
                    "JSONB blob cannot be parsed directly. Use json() in SQL query.",
                    "JSON_PARSE_ERROR",
                    ErrorCategory.VALIDATION,
                  );
                }
              }
              return parsedRow;
            }) ?? [];

          return {
            success: true,
            rowCount: parsedRows.length,
            rows: parsedRows,
          };
        }

        // Standard mode: valueColumn is guaranteed present here
        const rawValueCol = input.valueColumn ?? "";
        let keyColumn: string;
        if (input.keyColumn) {
          keyColumn = await resolveColumnOrExpression(
            adapter,
            input.table,
            resolvedTarget.table,
            input.keyColumn,
            safeTable,
            input.allowExpressions,
            "keyColumn",
            resolvedTarget.schema,
          );
        } else {
          keyColumn = "rowid";
        }

        const valueColumn = await resolveColumnOrExpression(
          adapter,
          input.table,
          resolvedTarget.table,
          rawValueCol,
          safeTable,
          input.allowExpressions,
          "valueColumn",
          resolvedTarget.schema,
        );

        const rowidCols = collectRowidCols(input.allowExpressions, [
          keyColumn,
          valueColumn,
          groupByCol,
        ]);
        let innerSql =
          rowidCols.length > 0
            ? `SELECT ${rowidCols.join(", ")}, * FROM ${safeTable}`
            : `SELECT * FROM ${safeTable}`;
        const whereConditions = [`${keyColumn} IS NOT NULL`];
        if (normalizedConditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            whereConditions.push(`(${whereSql})`);
            queryParams.push(...whereParams);
          }
        }

        innerSql += ` WHERE ${whereConditions.join(" AND ")}`;
        innerSql +=
          input.offset > 0
            ? ` LIMIT ${input.limit} OFFSET ${input.offset}`
            : ` LIMIT ${input.limit}`;

        const safeGroupObjSelectExpr =
          groupByCol !== undefined && groupAlias !== undefined
            ? `CASE WHEN typeof(${groupByCol}) = 'integer' AND (${groupByCol} > 9007199254740991 OR ${groupByCol} < -9007199254740991) THEN CAST(${groupByCol} AS TEXT) ELSE ${groupByCol} END AS ${groupAlias}`
            : undefined;
        let sql = `SELECT json_group_object(${keyColumn}, ${valueColumn}) as object_result FROM (${innerSql}) AS ${subqueryAlias}`;
        if (groupByCol !== undefined && safeGroupObjSelectExpr !== undefined) {
          sql = `SELECT ${safeGroupObjSelectExpr}, json_group_object(${keyColumn}, ${valueColumn}) as object_result FROM (${innerSql}) AS ${subqueryAlias} GROUP BY ${groupByCol}`;
        }

        let result;
        try {
          result = await adapter.executeReadQuery(sql, queryParams);
        } catch (error: unknown) {
          if (
            error !== null &&
            typeof error === "object" &&
            "code" in error &&
            error.code === "COLUMN_NOT_FOUND" &&
            "message" in error &&
            typeof error.message === "string" &&
            /\b(rowid|_rowid_|oid)\b/i.test(error.message)
          ) {
            if (!input.keyColumn) {
              throw new ValidationError(
                "keyColumn is required for views and WITHOUT ROWID tables",
                "VALIDATION_ERROR",
              );
            }
            if (
              isRowidAlias(
                input.keyColumn,
                resolvedTarget.table,
                resolvedTarget.schema,
              ) ||
              isRowidAlias(
                rawValueCol,
                resolvedTarget.table,
                resolvedTarget.schema,
              ) ||
              (input.groupByColumn !== undefined &&
                isRowidAlias(
                  input.groupByColumn,
                  resolvedTarget.table,
                  resolvedTarget.schema,
                ))
            ) {
              throw error;
            }
            let fallbackInnerSql = `SELECT * FROM ${safeTable}`;
            const fbWhereConditions = [`${keyColumn} IS NOT NULL`];
            if (normalizedConditions || input.whereClause) {
              const { sql: whereSql } = buildWhereClause(
                normalizedConditions,
                getWhereClause(input),
              );
              if (whereSql !== "") fbWhereConditions.push(`(${whereSql})`);
            }
            fallbackInnerSql += ` WHERE ${fbWhereConditions.join(" AND ")}`;
            fallbackInnerSql +=
              input.offset > 0
                ? ` LIMIT ${input.limit} OFFSET ${input.offset}`
                : ` LIMIT ${input.limit}`;
            let fallbackSql = `SELECT json_group_object(${keyColumn}, ${valueColumn}) as object_result FROM (${fallbackInnerSql}) AS ${subqueryAlias}`;
            if (groupByCol !== undefined && safeGroupObjSelectExpr !== undefined) {
              fallbackSql = `SELECT ${safeGroupObjSelectExpr}, json_group_object(${keyColumn}, ${valueColumn}) as object_result FROM (${fallbackInnerSql}) AS ${subqueryAlias} GROUP BY ${groupByCol}`;
            }
            result = await adapter.executeReadQuery(fallbackSql, queryParams);
          } else {
            throw error;
          }
        }

        const groupAliasKey =
          groupAlias !== undefined ? unquoteIdentifier(groupAlias) : undefined;
        const parsedRows =
          result.rows?.map((row) => {
            const parsedRow: Record<string, unknown> = { ...row };
            if (
              Object.prototype.hasOwnProperty.call(parsedRow, "object_result")
            ) {
              parsedRow["object_result"] = parseJsonValue(
                parsedRow["object_result"],
              );
            }
            if (
              groupAliasKey &&
              Object.prototype.hasOwnProperty.call(parsedRow, groupAliasKey)
            ) {
              const gv = parsedRow[groupAliasKey];
              if (gv instanceof Buffer || gv instanceof Uint8Array) {
                throw new DbMcpError(
                  "JSONB blob cannot be parsed directly. Use json() in SQL query.",
                  "JSON_PARSE_ERROR",
                  ErrorCategory.VALIDATION,
                );
              }
            }
            return parsedRow;
          }) ?? [];

        return {
          success: true,
          rowCount: parsedRows.length,
          rows: parsedRows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
