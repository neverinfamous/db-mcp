import {
  validateTableExists,
  validateColumnExists,
  validateNumericColumn,
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
  extractBareColumnName,
  splitDottedTableColumn,
} from "./helpers.js";
import { quoteTableColumn } from "../core/convenience.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { resolveAliases } from "../../types.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  parseTableReference,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";

const VALID_ORDER_MODIFIERS =
  /^(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))$/;
const ROWID_ALIASES = new Set(["rowid", "_rowid_", "oid"]);

function pickSafeWindowAlias(
  baseAlias: string,
  projectedColumns?: string[],
): string {
  const usedLower = new Set(
    (projectedColumns ?? []).map((c) => c.toLowerCase()),
  );
  let candidate = baseAlias;
  let suffix = 2;
  while (usedLower.has(candidate.toLowerCase())) {
    candidate = `${baseAlias}${suffix++}`;
  }
  return candidate;
}

async function sanitizePartitionBy(
  partitionBy: string,
  resolvedTableName?: string,
  adapter?: SqliteAdapter,
  table?: string,
): Promise<string> {
  const masked = partitionBy.replace(/"[^"]*"|`[^`]*`|\[[^\]]*\]/g, "col");
  if (
    masked.trim().startsWith(",") ||
    masked.trim().endsWith(",") ||
    /,\s*,/.test(masked)
  ) {
    throw new ValidationError(
      `Invalid PARTITION BY expression: '${partitionBy}' contains empty column segments.`,
      "NATIVE_WINDOW_INVALID_PARTITIONBY",
    );
  }

  const columns = (partitionBy.match(/(?:[^,`"[]|"[^"]*"|`[^`]*`|\[[^\]]*\])+/g) ?? [])
    .map((c) => c.trim())
    .filter(Boolean);

  if (columns.length === 0) {
    throw new ValidationError(
      "PARTITION BY clause must contain at least one valid column",
      "INVALID_INPUT",
    );
  }

  const sanitized: string[] = [];
  for (const col of columns) {
    const colName = col.replace(/^["`[]|["`\]]$/g, "");
    if (/[;()+*/]/.test(colName)) {
      throw new ValidationError(
        `Invalid PARTITION BY expression: '${colName}' contains disallowed characters. Only column names are permitted.`,
        "NATIVE_WINDOW_INVALID_PARTITIONBY",
      );
    }
    if (adapter !== undefined && table !== undefined) {
      const resolvedCol = await validateColumnExists(adapter, table, col);
      sanitized.push(quoteSingleIdentifier(resolvedCol));
      continue;
    }
    if (resolvedTableName !== undefined) {
      sanitized.push(quoteTableColumn(col, resolvedTableName));
      continue;
    }
    const isQuoted = /^["`[].*["`\]]$/.test(col);
    if (isQuoted) {
      sanitized.push(quoteSingleIdentifier(unquoteIdentifier(col)));
    } else {
      if (colName.includes(".")) {
        const segments = colName.split(".");
        sanitized.push(segments.map(s => quoteIdentifier(s.replace(/^["`[]|["`\]]$/g, ""))).join("."));
      } else {
        sanitized.push(quoteIdentifier(colName));
      }
    }
  }
  return sanitized.join(", ");
}

async function sanitizeOrderByExpr(
  orderBy: string,
  resolvedTableName?: string,
  adapter?: SqliteAdapter,
  table?: string,
): Promise<string> {
  const masked = orderBy.replace(/"[^"]*"|`[^`]*`|\[[^\]]*\]/g, "col");
  if (
    masked.trim().startsWith(",") ||
    masked.trim().endsWith(",") ||
    /,\s*,/.test(masked)
  ) {
    throw new ValidationError(
      `Invalid ORDER BY expression: '${orderBy}' contains empty column segments.`,
      "NATIVE_WINDOW_INVALID_ORDERBY",
    );
  }

  const parts = orderBy.match(/(?:[^,`"[]|"[^"]*"|`[^`]*`|\[[^\]]*\])+/g) ?? [];
  const sanitized: string[] = [];
  for (const part of parts) {
    const tokens = part.trim().match(/(?:"[^"]*"|`[^`]*`|\[[^\]]*\]|\S)+/g) ?? [];
    const firstToken = tokens[0];
    if (!firstToken) continue;

    let modStartIdx = tokens.length;
    while (modStartIdx > 1) {
      const candidateMod = tokens[modStartIdx - 1]?.toUpperCase() ?? "";
      if (["ASC", "DESC", "NULLS", "FIRST", "LAST"].includes(candidateMod)) {
        modStartIdx--;
      } else {
        break;
      }
    }

    let colCandidate = firstToken;
    let restTokens = tokens.slice(1).map((t) => t.toUpperCase());

    if (modStartIdx > 1 && adapter !== undefined && table !== undefined) {
      const multiWordCandidate = tokens.slice(0, modStartIdx).join(" ");
      const unquotedMulti = multiWordCandidate.replace(/^["`[]|["`\]]$/g, "");
      if (/[;()+*/]/.test(unquotedMulti)) {
        throw new ValidationError(
          `Invalid ORDER BY expression: '${unquotedMulti}' contains disallowed characters. Only column names with optional ASC/DESC/NULLS FIRST/LAST are permitted.`,
          "NATIVE_WINDOW_INVALID_ORDERBY",
        );
      }
      try {
        await validateColumnExists(adapter, table, multiWordCandidate);
        colCandidate = multiWordCandidate;
        restTokens = tokens.slice(modStartIdx).map((t) => t.toUpperCase());
      } catch {
        // Fall back to single-token column + modifier validation
      }
    }

    const colName = colCandidate.replace(/^["`[]|["`\]]$/g, "");
    if (/[;()+*/]/.test(colName)) {
      throw new ValidationError(
        `Invalid ORDER BY expression: '${colName}' contains disallowed characters. Only column names with optional ASC/DESC/NULLS FIRST/LAST are permitted.`,
        "NATIVE_WINDOW_INVALID_ORDERBY",
      );
    }

    if (restTokens.length > 0) {
      for (const token of restTokens) {
        if (!["ASC", "DESC", "NULLS", "FIRST", "LAST"].includes(token)) {
          throw new ValidationError(
            `Invalid ORDER BY expression: unrecognized token '${token}'. Only ASC, DESC, NULLS FIRST, and NULLS LAST are permitted after the column name.`,
            "NATIVE_WINDOW_INVALID_ORDERBY",
          );
        }
      }
      if (!VALID_ORDER_MODIFIERS.test(restTokens.join(" "))) {
        throw new ValidationError(
          `Invalid ORDER BY modifier sequence '${restTokens.join(" ")}'. Expected optional ASC/DESC followed by optional NULLS FIRST/LAST.`,
          "NATIVE_WINDOW_INVALID_ORDERBY",
        );
      }
    }

    let sanitizedColName: string;
    if (adapter !== undefined && table !== undefined) {
      const resolvedCol = await validateColumnExists(adapter, table, colCandidate);
      sanitizedColName = quoteSingleIdentifier(resolvedCol);
    } else if (resolvedTableName !== undefined) {
      sanitizedColName = quoteTableColumn(colCandidate, resolvedTableName);
    } else if (/^["`[].*["`\]]$/.test(colCandidate)) {
      sanitizedColName = quoteSingleIdentifier(unquoteIdentifier(colCandidate));
    } else {
      if (colName.includes(".")) {
        const segments = colName.split(".");
        sanitizedColName = segments.map(s => quoteIdentifier(s.replace(/^["`[]|["`\]]$/g, ""))).join(".");
      } else {
        sanitizedColName = quoteIdentifier(colName);
      }
    }

    if (restTokens.length > 0) {
      sanitized.push(`${sanitizedColName} ${restTokens.join(" ")}`);
    } else {
      sanitized.push(sanitizedColName);
    }
  }
  return sanitized.join(", ");
}

import {
  WindowRankSchema,
  WindowLagLeadSchema,
  WindowRowNumberSchema,
  WindowRunningTotalSchema,
  WindowMovingAvgSchema,
  WindowNtileSchema
} from "../../schemas/stats/advanced.js";

import {
  WindowRankOutputSchema,
  WindowLagLeadOutputSchema,
  WindowRowNumberOutputSchema,
  WindowRunningTotalOutputSchema,
  WindowMovingAvgOutputSchema,
  WindowNtileOutputSchema
} from "../../schemas/native.js";

async function getWindowColumnList(
  adapter: SqliteAdapter,
  table: string,
  selectColumns?: string[],
  resolvedTableName?: string,
  rankCol?: string,
  resolvedSchema?: string,
): Promise<{ columnList: string; hint?: string; projectedColumns?: string[] }> {
  let columnList: string;
  let hint: string | undefined;
  let projectedColumns: string[] | undefined;

  const describeTarget =
    resolvedTableName !== undefined
      ? resolvedSchema
        ? `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(resolvedTableName)}`
        : quoteSingleIdentifier(resolvedTableName)
      : table;

  if (selectColumns && selectColumns.length > 0) {
    const sanitizedCols: string[] = [];
    const projected: string[] = [];
    const seenCols = new Set<string>();
    const addProjectedCol = (colName: string): void => {
      const lower = colName.toLowerCase();
      if (!seenCols.has(lower)) {
        seenCols.add(lower);
        projected.push(colName);
      }
    };
    let hasWildcard = false;
    for (const col of selectColumns) {
      const trimmed = col.trim();
      const isWildcard =
        trimmed === "*" ||
        (!/["'`\]]\s*$/.test(trimmed) &&
          resolvedTableName !== undefined &&
          extractBareColumnName(trimmed, resolvedTableName, resolvedSchema) ===
            "*");
      if (isWildcard) {
        if (!hasWildcard) {
          hasWildcard = true;
          sanitizedCols.push("*");
        }
        continue;
      }
      if (resolvedTableName !== undefined) {
        const resolvedCol = await validateColumnExists(adapter, table, trimmed);
        const lowerCol = resolvedCol.toLowerCase();
        if (seenCols.has(lowerCol)) continue;
        addProjectedCol(resolvedCol);
        if (ROWID_ALIASES.has(lowerCol)) {
          sanitizedCols.push(
            `${quoteSingleIdentifier(resolvedCol)} AS ${quoteSingleIdentifier(resolvedCol)}`,
          );
        } else {
          sanitizedCols.push(quoteSingleIdentifier(resolvedCol));
        }
      } else if (/^["`[].*["`\]]$/.test(trimmed)) {
        const unquoted = unquoteIdentifier(trimmed);
        const lowerCol = unquoted.toLowerCase();
        if (seenCols.has(lowerCol)) continue;
        addProjectedCol(unquoted);
        sanitizedCols.push(quoteSingleIdentifier(unquoted));
      } else {
        const lowerCol = trimmed.toLowerCase();
        if (seenCols.has(lowerCol)) continue;
        addProjectedCol(trimmed);
        sanitizedCols.push(quoteIdentifier(trimmed));
      }
    }
    if (hasWildcard && resolvedTableName !== undefined) {
      const tableInfo = await adapter.describeTable(describeTarget);
      for (const c of tableInfo.columns ?? []) {
        if (c.name !== "") addProjectedCol(c.name);
      }
    }
    columnList = sanitizedCols.join(", ");
    if (projected.length > 0) projectedColumns = projected;
  } else {
    // Auto-limit: exclude TEXT/BLOB columns likely to hold long content
    const tableInfo = await adapter.describeTable(describeTarget);
    const TEXT_TYPES = new Set(["text", "blob", "clob", "varchar", "nvarchar", "char", "json", "jsonb"]);
    const LONG_CONTENT_PATTERNS = ["description", "body", "bio", "content", "notes", "summary", "comment", "details", "html", "markdown", "text", "message", "payload", "raw", "data", "log", "blob", "doc", "json", "jsonb", "embedding", "vector", "metadata"];
    const cols = tableInfo.columns ?? [];
    const excluded: string[] = [];
    const included: string[] = [];

    const unquotedRankCol = rankCol ? unquoteIdentifier(rankCol).toLowerCase() : undefined;
    const normalizedRankCol = rankCol
      ? unquoteIdentifier(
          resolvedTableName !== undefined
            ? quoteTableColumn(rankCol, resolvedTableName)
            : rankCol,
        ).toLowerCase()
      : undefined;

    for (const c of cols) {
      const typeLower = (c.type ?? "").toLowerCase();
      const nameLower = c.name.toLowerCase();
      const isText = [...TEXT_TYPES].some((t) => typeLower === t || typeLower.startsWith(t));
      const isRankCol =
        (unquotedRankCol !== undefined && nameLower === unquotedRankCol) ||
        (normalizedRankCol !== undefined && nameLower === normalizedRankCol);
      const isLongContent = LONG_CONTENT_PATTERNS.some((p) => nameLower === p || nameLower.endsWith(`_${p}`) || nameLower.startsWith(`${p}_`)) || typeLower === "blob" || typeLower === "clob";

      if (isText && !isRankCol && isLongContent) {
        excluded.push(c.name);
      } else {
        included.push(c.name);
      }
    }

    if (included.length > 10) {
      throw new ValidationError(`Table '${table}' has too many columns (${included.length} remaining after text filtering). You must explicitly provide 'selectColumns' to prevent context window bloat.`, "VALIDATION_ERROR");
    }

    if (excluded.length > 0) {
      if (included.length === 0) {
        throw new ValidationError(`All columns in table '${table}' were filtered out as long-content text/blob. You must explicitly provide 'selectColumns' to retrieve data.`, "VALIDATION_ERROR");
      }
      columnList = included.map((col) => quoteSingleIdentifier(col)).join(", ");
      hint = `Excluded ${excluded.length} long-content column(s) (${excluded.join(", ")}) to reduce payload. Use selectColumns to override.`;
    } else {
      columnList = "*";
    }
    if (included.length > 0) projectedColumns = included;
  }

  return {
    columnList,
    ...(hint ? { hint } : {}),
    ...(projectedColumns ? { projectedColumns } : {}),
  };
}

export function createWindowRankTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_stats_windowRank",
    description: "Calculate window ranking functions (rank, dense_rank, percent_rank, cume_dist) over a partition.",
    group: "stats",
    inputSchema: WindowRankSchema,
    outputSchema: WindowRankOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Rank"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
          tbl: "table",
          order: "orderBy",
          sort: "orderBy",
          sortBy: "orderBy",
          orderColumn: "orderBy",
          sortColumn: "orderBy",
          column: "orderBy",
          col: "orderBy",
          columnName: "orderBy",
          field: "orderBy",
          valueColumn: "orderBy",
          targetColumn: "orderBy",
          rankColumn: "orderBy",
          type: "rankType",
          method: "rankType",
          function: "rankType",
          rankFunction: "rankType",
          func: "rankType",
          mode: "rankType",
          rank: "rankType",
        });
        let unsplitTableCandidate: string | undefined;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          if (typeof rec["table"] === "string" && rec["orderBy"] === undefined) {
            const split = splitDottedTableColumn(rec["table"]);
            if (split !== null) {
              unsplitTableCandidate = rec["table"];
              rec["table"] = split.table;
              rec["orderBy"] = split.column;
            }
          } else if (
            typeof rec["orderBy"] === "string" &&
            rec["table"] === undefined
          ) {
            const split = splitDottedTableColumn(rec["orderBy"]);
            if (split !== null) {
              rec["table"] = split.table;
              rec["orderBy"] = split.column;
            }
          }
        }
        const input = WindowRankSchema.parse(aliasedParams);
        const queryParams: unknown[] = [];

        let tableCheck: { schema: string; table: string } | undefined;
        try {
          tableCheck = await validateTableExists(adapter, input.table);
        } catch (err: unknown) {
          if (unsplitTableCandidate !== undefined) {
            let unsplitExists = false;
            try {
              await validateTableExists(adapter, unsplitTableCandidate);
              unsplitExists = true;
            } catch {
              // ignore
            }
            if (unsplitExists) {
              throw new ValidationError(
                "orderBy: Invalid input: expected string, received undefined",
                "VALIDATION_ERROR",
              );
            }
          }
          const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
          if (input.table.includes(".")) {
            let resolvedDotted = false;
            const parsedFailed = parseTableReference(input.table);
            if (
              parsedFailed.schema !== undefined &&
              parsedFailed.schema !== "" &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(parsedFailed.table)
            ) {
              const swappedTablePart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                parsedFailed.schema,
              )
                ? parsedFailed.schema
                : quoteSingleIdentifier(parsedFailed.schema);
              const swappedSchemaTable = `${parsedFailed.table}.${swappedTablePart}`;
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  swappedSchemaTable,
                );
                input.table = swappedSchemaTable;
                resolvedDotted = true;
              } catch {
                const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
                if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOrderSchema)) {
                  const orderSchemaTable = `${cleanOrderSchema}.${swappedTablePart}`;
                  try {
                    tableCheck = await validateTableExists(
                      adapter,
                      orderSchemaTable,
                    );
                    input.table = orderSchemaTable;
                    input.orderBy = parsedFailed.table;
                    resolvedDotted = true;
                  } catch {
                    // fall through to splitDottedTableColumn check
                  }
                }
              }
            }
            if (!resolvedDotted) {
              const splitTbl = splitDottedTableColumn(input.table);
              if (splitTbl !== null) {
                const cleanOrderSchema = unquoteIdentifier(
                  input.orderBy.trim(),
                );
                if (
                  input.partitionBy === undefined &&
                  /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOrderSchema)
                ) {
                  const schemaTableCandidate = `${cleanOrderSchema}.${splitTbl.table}`;
                  try {
                    tableCheck = await validateTableExists(
                      adapter,
                      schemaTableCandidate,
                    );
                    input.table = schemaTableCandidate;
                    input.orderBy = splitTbl.column;
                    resolvedDotted = true;
                  } catch {
                    // fall through
                  }
                }
                if (!resolvedDotted) {
                  let resolvedSplitTable: string | undefined;
                  try {
                    tableCheck = await validateTableExists(
                      adapter,
                      splitTbl.table,
                    );
                    resolvedSplitTable = splitTbl.table;
                  } catch {
                    if (splitTbl.table.includes(".")) {
                      const parsedSub = parseTableReference(splitTbl.table);
                      if (
                        parsedSub.schema !== undefined &&
                        parsedSub.schema !== "" &&
                        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(parsedSub.table)
                      ) {
                        const swappedSubPart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                          parsedSub.schema,
                        )
                          ? parsedSub.schema
                          : quoteSingleIdentifier(parsedSub.schema);
                        const swappedSub = `${parsedSub.table}.${swappedSubPart}`;
                        try {
                          tableCheck = await validateTableExists(
                            adapter,
                            swappedSub,
                          );
                          resolvedSplitTable = swappedSub;
                        } catch {
                          // ignore
                        }
                      }
                    }
                  }
                  if (
                    resolvedSplitTable !== undefined &&
                    tableCheck !== undefined
                  ) {
                    input.partitionBy ??= input.orderBy;
                    input.orderBy = splitTbl.column;
                    input.table = resolvedSplitTable;
                    resolvedDotted = true;
                  }
                }
              }
            }
            if (!resolvedDotted || tableCheck === undefined) {
              throw err;
            }
          } else if (
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const rawPartition = input.partitionBy;
            const candidateFromPartition = `${cleanSchemaCandidate}.${rawPartition.trim()}`;
            try {
              tableCheck = await validateTableExists(
                adapter,
                candidateFromPartition,
              );
              input.table = candidateFromPartition;
              input.partitionBy = undefined;
            } catch {
              const candidateFromOrder = `${cleanSchemaCandidate}.${input.orderBy.trim()}`;
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  candidateFromOrder,
                );
                input.table = candidateFromOrder;
                input.orderBy = rawPartition;
                input.partitionBy = undefined;
              } catch {
                const swappedFromPartition = `${unquoteIdentifier(rawPartition.trim())}.${input.table.trim()}`;
                try {
                  tableCheck = await validateTableExists(
                    adapter,
                    swappedFromPartition,
                  );
                  input.table = swappedFromPartition;
                  input.partitionBy = undefined;
                } catch {
                  const swappedFromOrder = `${unquoteIdentifier(input.orderBy.trim())}.${input.table.trim()}`;
                  try {
                    tableCheck = await validateTableExists(
                      adapter,
                      swappedFromOrder,
                    );
                    input.table = swappedFromOrder;
                    input.orderBy = rawPartition;
                    input.partitionBy = undefined;
                  } catch {
                    throw err;
                  }
                }
              }
            }
          } else if (
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
            input.orderBy.includes(".")
          ) {
            const splitOrder = splitDottedTableColumn(input.orderBy);
            if (splitOrder !== null) {
              const candidateFromOrderSplit = `${cleanSchemaCandidate}.${splitOrder.table}`;
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  candidateFromOrderSplit,
                );
                input.table = candidateFromOrderSplit;
                input.orderBy = splitOrder.column;
              } catch {
                const swappedFromOrderSplit = `${unquoteIdentifier(splitOrder.table)}.${input.table.trim()}`;
                try {
                  tableCheck = await validateTableExists(
                    adapter,
                    swappedFromOrderSplit,
                  );
                  input.table = swappedFromOrderSplit;
                  input.orderBy = splitOrder.column;
                } catch {
                  throw err;
                }
              }
            } else {
              throw err;
            }
          } else {
            throw err;
          }
        }

        let orderByExpr: string;
        try {
          orderByExpr = await sanitizeOrderByExpr(
            input.orderBy,
            tableCheck.table,
            adapter,
            input.table,
          );
        } catch (orderErr: unknown) {
          if (
            !input.table.includes(".") &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const rawPart = input.partitionBy;
            const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
            const cleanTableSchema = unquoteIdentifier(input.table.trim());
            const swappedFromOrder = `${cleanOrderSchema}.${input.table.trim()}`;
            const candidateFromOrder = `${cleanTableSchema}.${input.orderBy.trim()}`;
            let resolvedCandidate: string | undefined;
            if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOrderSchema)) {
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  swappedFromOrder,
                );
                resolvedCandidate = swappedFromOrder;
              } catch {
                // ignore
              }
            }
            if (
              resolvedCandidate === undefined &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTableSchema)
            ) {
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  candidateFromOrder,
                );
                resolvedCandidate = candidateFromOrder;
              } catch {
                // ignore
              }
            }
            if (resolvedCandidate !== undefined) {
              input.table = resolvedCandidate;
              input.orderBy = rawPart;
              input.partitionBy = undefined;
              orderByExpr = await sanitizeOrderByExpr(
                input.orderBy,
                tableCheck.table,
                adapter,
                input.table,
              );
            } else {
              throw orderErr;
            }
          } else {
            throw orderErr;
          }
        }

        let partitionExpr = "";
        if (input.partitionBy) {
          try {
            partitionExpr = await sanitizePartitionBy(
              input.partitionBy,
              tableCheck.table,
              adapter,
              input.table,
            );
          } catch (partErr: unknown) {
            const cleanPartSchema = unquoteIdentifier(input.partitionBy.trim());
            if (
              !input.table.includes(".") &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanPartSchema)
            ) {
              const swappedFromPartition = `${cleanPartSchema}.${input.table.trim()}`;
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  swappedFromPartition,
                );
                input.table = swappedFromPartition;
                input.partitionBy = undefined;
                orderByExpr = await sanitizeOrderByExpr(
                  input.orderBy,
                  tableCheck.table,
                  adapter,
                  input.table,
                );
                partitionExpr = "";
              } catch {
                throw partErr;
              }
            } else {
              throw partErr;
            }
          }
        }
        const table = formatStatTable(input.table, tableCheck);
        const rankFunc = input.rankType.toUpperCase();
        const partitionSql = partitionExpr
          ? `PARTITION BY ${partitionExpr}`
          : "";
        const overClause = `OVER (${partitionSql ? partitionSql + " " : ""}ORDER BY ${orderByExpr})`;

        const { columnList, hint, projectedColumns } =
          await getWindowColumnList(
            adapter,
            input.table,
            input.selectColumns,
            tableCheck.table,
            undefined,
            tableCheck.schema,
          );

        const internalAlias = pickSafeWindowAlias(
          `_mcp_${input.rankType}_`,
          projectedColumns,
        );
        const qInternalAlias = quoteSingleIdentifier(internalAlias);
        let sql = `SELECT ${columnList}, ${rankFunc}() ${overClause} as ${qInternalAlias} FROM ${table}`;

        const { whereSql, whereParams } = await buildStatWhereClause(
          adapter,
          input.table,
          tableCheck.table,
          input,
        );
        if (whereSql !== "") {
          sql += ` WHERE ${whereSql}`;
          queryParams.push(...whereParams);
        }

        const outerOrderBy = partitionExpr
          ? `ORDER BY ${partitionExpr}, ${orderByExpr}`
          : `ORDER BY ${orderByExpr}`;
        sql += ` ${outerOrderBy}`;
        if (input.limit) {
          sql += ` LIMIT ${input.limit}`;
        }
        if (input.offset !== undefined && input.offset > 0) {
          sql += ` OFFSET ${input.offset}`;
        }

        const uniqueProjectedCols = [
          ...new Set(
            (projectedColumns ?? []).filter(
              (col) => col.toLowerCase() !== input.rankType.toLowerCase(),
            ),
          ),
        ];
        const finalSql =
          (projectedColumns ?? []).length > 0
            ? `SELECT ${uniqueProjectedCols
                .map((col) => {
                  const qc = quoteSingleIdentifier(col);
                  return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
                })
                .concat([
                  `${qInternalAlias} AS ${quoteSingleIdentifier(input.rankType)}`,
                ])
                .join(", ")} FROM (${sql})`
            : sql.replace(`as ${qInternalAlias}`, `as ${input.rankType}`);

        const result = await adapter.executeReadQuery(finalSql, queryParams);
        return { success: true, rankType: input.rankType, rowCount: result.rows?.length ?? 0, rows: result.rows?.map(row => { const formatted: Record<string, unknown> = {}; for (const k in row) { formatted[k] = formatCellValue(row[k]); } return formatted; }) ?? [], ...(hint ? { hint } : {}) };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

export function createWindowLagLeadTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_stats_windowLagLead",
    description: "Calculate LAG or LEAD window functions over a partition.",
    group: "stats",
    inputSchema: WindowLagLeadSchema,
    outputSchema: WindowLagLeadOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Lag/Lead"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
          tbl: "table",
          targetColumn: "column",
          valueColumn: "column",
          col: "column",
          columnName: "column",
          field: "column",
          order: "orderBy",
          sort: "orderBy",
          sortBy: "orderBy",
          orderColumn: "orderBy",
          sortColumn: "orderBy",
          operation: "direction",
        });
        let unsplitTableCandidate: string | undefined;
        let rawSelectColumnsWasSingleString = false;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          if (
            typeof rec["selectColumns"] === "string" &&
            !rec["selectColumns"].includes(",") &&
            !rec["selectColumns"].trim().startsWith("[")
          ) {
            rawSelectColumnsWasSingleString = true;
          }
          if (typeof rec["table"] === "string" && rec["column"] === undefined) {
            const split = splitDottedTableColumn(rec["table"]);
            if (split !== null) {
              unsplitTableCandidate = rec["table"];
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          } else if (
            typeof rec["column"] === "string" &&
            rec["table"] === undefined
          ) {
            const split = splitDottedTableColumn(rec["column"]);
            if (split !== null) {
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          }
        }
        const input = WindowLagLeadSchema.parse(aliasedParams);
        const queryParams: unknown[] = [];

        const applyLagLeadSchemaShift = async (
          resolvedTableRef: string,
        ): Promise<void> => {
          const maskedOrder = input.orderBy
            .trim()
            .replace(
              /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
              "col",
            );
          const orderHasModifier = /\S+\s+(?:asc|desc|nulls)\b/i.test(
            maskedOrder,
          );
          input.table = resolvedTableRef;
          if (orderHasModifier && input.partitionBy !== undefined) {
            input.column = input.partitionBy;
            input.partitionBy = undefined;
          } else if (input.partitionBy !== undefined) {
            input.column = input.orderBy;
            input.orderBy = input.partitionBy;
            input.partitionBy = undefined;
          }
          if (typeof input.defaultValue === "string") {
            try {
              await validateColumnExists(
                adapter,
                input.table,
                input.defaultValue,
              );
              input.partitionBy = input.defaultValue;
              input.defaultValue = undefined;
            } catch {
              // defaultValue is a literal string fallback, not a partition column
            }
          }
          if (
            input.partitionBy === undefined &&
            rawSelectColumnsWasSingleString &&
            input.selectColumns?.length === 1 &&
            input.selectColumns[0] !== undefined
          ) {
            const candidatePart = input.selectColumns[0];
            try {
              await validateColumnExists(adapter, input.table, candidatePart);
              input.partitionBy = candidatePart;
              input.selectColumns = undefined;
            } catch {
              // keep selectColumns as-is
            }
          }
        };

        let tableCheck: { schema: string; table: string } | undefined;
        try {
          tableCheck = await validateTableExists(adapter, input.table);
        } catch (err: unknown) {
          if (unsplitTableCandidate !== undefined) {
            let unsplitExists = false;
            try {
              await validateTableExists(adapter, unsplitTableCandidate);
              unsplitExists = true;
            } catch {
              // ignore
            }
            if (unsplitExists) {
              throw new ValidationError(
                "column: Invalid input: expected string, received undefined",
                "VALIDATION_ERROR",
              );
            }
          }
          const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
          if (input.table.includes(".")) {
            let resolvedDotted = false;
            const parsedFailed = parseTableReference(input.table);
            if (
              parsedFailed.schema !== undefined &&
              parsedFailed.schema !== "" &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(parsedFailed.table)
            ) {
              const swappedTablePart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                parsedFailed.schema,
              )
                ? parsedFailed.schema
                : quoteSingleIdentifier(parsedFailed.schema);
              const swappedSchemaTable = `${parsedFailed.table}.${swappedTablePart}`;
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  swappedSchemaTable,
                );
                input.table = swappedSchemaTable;
                resolvedDotted = true;
              } catch {
                const cleanColSchema = unquoteIdentifier(input.column.trim());
                if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)) {
                  const colSchemaTable = `${cleanColSchema}.${swappedTablePart}`;
                  try {
                    tableCheck = await validateTableExists(
                      adapter,
                      colSchemaTable,
                    );
                    input.table = colSchemaTable;
                    input.column = parsedFailed.table;
                    resolvedDotted = true;
                  } catch {
                    // fall through to splitDottedTableColumn check
                  }
                }
              }
            }
            if (!resolvedDotted) {
              const splitTbl = splitDottedTableColumn(input.table);
              if (splitTbl !== null) {
                let resolvedSplitTable: string | undefined;
                try {
                  tableCheck = await validateTableExists(
                    adapter,
                    splitTbl.table,
                  );
                  resolvedSplitTable = splitTbl.table;
                } catch {
                  if (splitTbl.table.includes(".")) {
                    const parsedSub = parseTableReference(splitTbl.table);
                    if (
                      parsedSub.schema !== undefined &&
                      parsedSub.schema !== "" &&
                      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(parsedSub.table)
                    ) {
                      const swappedSubPart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                        parsedSub.schema,
                      )
                        ? parsedSub.schema
                        : quoteSingleIdentifier(parsedSub.schema);
                      const swappedSub = `${parsedSub.table}.${swappedSubPart}`;
                      try {
                        tableCheck = await validateTableExists(
                          adapter,
                          swappedSub,
                        );
                        resolvedSplitTable = swappedSub;
                      } catch {
                        // ignore
                      }
                    }
                  }
                }
                if (resolvedSplitTable !== undefined && tableCheck !== undefined) {
                  const maskedOrder = input.orderBy
                    .trim()
                    .replace(
                      /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
                      "col",
                    );
                  const orderHasModifier = /\S+\s+(?:asc|desc|nulls)\b/i.test(
                    maskedOrder,
                  );
                  if (orderHasModifier) {
                    input.partitionBy ??= input.column;
                  } else {
                    input.partitionBy ??= input.orderBy;
                    input.orderBy = input.column;
                  }
                  input.column = splitTbl.column;
                  input.table = resolvedSplitTable;
                  resolvedDotted = true;
                }
              }
            }
            if (!resolvedDotted || tableCheck === undefined) {
              throw err;
            }
          } else if (
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const candidateTable = `${cleanSchemaCandidate}.${input.column.trim()}`;
            try {
              tableCheck = await validateTableExists(adapter, candidateTable);
              await applyLagLeadSchemaShift(candidateTable);
            } catch {
              const cleanColSchema = unquoteIdentifier(input.column.trim());
              const swappedCandidate = `${cleanColSchema}.${input.table.trim()}`;
              if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)) {
                try {
                  tableCheck = await validateTableExists(
                    adapter,
                    swappedCandidate,
                  );
                  await applyLagLeadSchemaShift(swappedCandidate);
                } catch {
                  throw err;
                }
              } else {
                throw err;
              }
            }
          } else {
            throw err;
          }
        }
        let resolvedCol: string;
        try {
          resolvedCol = await validateColumnExists(
            adapter,
            input.table,
            input.column,
          );
        } catch (colErr: unknown) {
          if (
            !input.table.includes(".") &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const cleanColSchema = unquoteIdentifier(input.column.trim());
            const cleanTableSchema = unquoteIdentifier(input.table.trim());
            const swappedCandidate = `${cleanColSchema}.${input.table.trim()}`;
            const candidateTable = `${cleanTableSchema}.${input.column.trim()}`;
            let resolvedCandidate: string | undefined;
            if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)) {
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  swappedCandidate,
                );
                resolvedCandidate = swappedCandidate;
              } catch {
                // ignore
              }
            }
            if (
              resolvedCandidate === undefined &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTableSchema)
            ) {
              try {
                tableCheck = await validateTableExists(adapter, candidateTable);
                resolvedCandidate = candidateTable;
              } catch {
                // ignore
              }
            }
            if (resolvedCandidate !== undefined) {
              await applyLagLeadSchemaShift(resolvedCandidate);
              resolvedCol = await validateColumnExists(
                adapter,
                input.table,
                input.column,
              );
            } else {
              throw colErr;
            }
          } else {
            throw colErr;
          }
        }

        const table = formatStatTable(input.table, tableCheck);
        const func = input.direction.toUpperCase();

        const partitionExpr = input.partitionBy
          ? await sanitizePartitionBy(
              input.partitionBy,
              tableCheck.table,
              adapter,
              input.table,
            )
          : "";
        const partitionSql = partitionExpr
          ? `PARTITION BY ${partitionExpr}`
          : "";
        const orderByExpr = await sanitizeOrderByExpr(
          input.orderBy,
          tableCheck.table,
          adapter,
          input.table,
        );
        const overClause = `OVER (${partitionSql ? partitionSql + " " : ""}ORDER BY ${orderByExpr})`;

        const { columnList, hint, projectedColumns } =
          await getWindowColumnList(
            adapter,
            input.table,
            input.selectColumns,
            tableCheck.table,
            resolvedCol,
            tableCheck.schema,
          );

        const col = quoteSingleIdentifier(resolvedCol);
        let funcCall = `${func}(${col}, ${input.offset})`;
        if (input.defaultValue !== undefined) {
          funcCall = `${func}(${col}, ${input.offset}, ?)`;
          queryParams.push(input.defaultValue);
        }

        const outAlias = `${input.direction}_value`;
        const internalAlias = pickSafeWindowAlias(
          `_mcp_${outAlias}_`,
          projectedColumns,
        );
        const qInternal = quoteSingleIdentifier(internalAlias);
        let sql = `SELECT ${columnList}, ${funcCall} ${overClause} as ${qInternal} FROM ${table}`;

        const { whereSql, whereParams } = await buildStatWhereClause(
          adapter,
          input.table,
          tableCheck.table,
          input,
        );
        if (whereSql !== "") {
          sql += ` WHERE ${whereSql}`;
          queryParams.push(...whereParams);
        }

        const outerOrderBy = partitionExpr
          ? `ORDER BY ${partitionExpr}, ${orderByExpr}`
          : `ORDER BY ${orderByExpr}`;
        sql += ` ${outerOrderBy}`;
        if (input.limit) {
          sql += ` LIMIT ${input.limit}`;
        }
        if (input.pageOffset !== undefined && input.pageOffset > 0) {
          sql += ` OFFSET ${input.pageOffset}`;
        }

        const uniqueProjectedCols = [
          ...new Set(
            (projectedColumns ?? []).filter(
              (col) => col.toLowerCase() !== outAlias.toLowerCase(),
            ),
          ),
        ];
        const qOut = quoteSingleIdentifier(outAlias);
        const finalSql =
          (projectedColumns ?? []).length > 0
            ? `SELECT ${uniqueProjectedCols
                .map((col) => {
                  const qc = quoteSingleIdentifier(col);
                  return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
                })
                .concat([
                  `CASE WHEN typeof(${qInternal}) = 'integer' AND (${qInternal} > 9007199254740991 OR ${qInternal} < -9007199254740991) THEN CAST(${qInternal} AS TEXT) ELSE ${qInternal} END AS ${qOut}`,
                ])
                .join(", ")} FROM (${sql})`
            : sql.replace(`as ${qInternal}`, `as ${outAlias}`);

        const result = await adapter.executeReadQuery(finalSql, queryParams);
        return { success: true, direction: input.direction, offset: input.offset, rowCount: result.rows?.length ?? 0, rows: result.rows?.map(row => { const formatted: Record<string, unknown> = {}; for (const k in row) { formatted[k] = formatCellValue(row[k]); } return formatted; }) ?? [], ...(hint ? { hint } : {}) };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

export function createWindowRowNumberTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_windowRowNumber",
    description: "Calculate row number over a partition.",
    group: "stats",
    inputSchema: WindowRowNumberSchema,
    outputSchema: WindowRowNumberOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Row Number"),
    handler: async (params: unknown) => {
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
          tbl: "table",
          order: "orderBy",
          sort: "orderBy",
          sortBy: "orderBy",
          orderColumn: "orderBy",
          sortColumn: "orderBy",
          column: "orderBy",
          col: "orderBy",
          columnName: "orderBy",
          field: "orderBy",
        });
        let unsplitTableCandidate: string | undefined;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          if (typeof rec["table"] === "string" && rec["orderBy"] === undefined) {
            const split = splitDottedTableColumn(rec["table"]);
            if (split !== null) {
              unsplitTableCandidate = rec["table"];
              rec["table"] = split.table;
              rec["orderBy"] = split.column;
            }
          } else if (
            typeof rec["orderBy"] === "string" &&
            rec["table"] === undefined
          ) {
            const split = splitDottedTableColumn(rec["orderBy"]);
            if (split !== null) {
              rec["table"] = split.table;
              rec["orderBy"] = split.column;
            }
          }
        }
        const input = WindowRowNumberSchema.parse(aliasedParams);
        const queryParams: unknown[] = [];
        let tableCheck: { schema: string; table: string } | undefined;
        try {
          tableCheck = await validateTableExists(adapter, input.table);
        } catch (err: unknown) {
          if (unsplitTableCandidate !== undefined) {
            let unsplitExists = false;
            try {
              await validateTableExists(adapter, unsplitTableCandidate);
              unsplitExists = true;
            } catch {
              // ignore
            }
            if (unsplitExists) {
              throw new ValidationError(
                "orderBy: Invalid input: expected string, received undefined",
                "VALIDATION_ERROR",
              );
            }
          }
          const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
          if (input.table.includes(".")) {
            let resolvedDotted = false;
            const parsedFailed = parseTableReference(input.table);
            if (
              parsedFailed.schema !== undefined &&
              parsedFailed.schema !== "" &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(parsedFailed.table)
            ) {
              const swappedTablePart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                parsedFailed.schema,
              )
                ? parsedFailed.schema
                : quoteSingleIdentifier(parsedFailed.schema);
              const swappedSchemaTable = `${parsedFailed.table}.${swappedTablePart}`;
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  swappedSchemaTable,
                );
                input.table = swappedSchemaTable;
                resolvedDotted = true;
              } catch {
                const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
                if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOrderSchema)) {
                  const orderSchemaTable = `${cleanOrderSchema}.${swappedTablePart}`;
                  try {
                    tableCheck = await validateTableExists(
                      adapter,
                      orderSchemaTable,
                    );
                    input.table = orderSchemaTable;
                    input.orderBy = parsedFailed.table;
                    resolvedDotted = true;
                  } catch {
                    // fall through to splitDottedTableColumn check
                  }
                }
              }
            }
            if (!resolvedDotted) {
              const splitTbl = splitDottedTableColumn(input.table);
              if (splitTbl !== null) {
                const cleanOrderSchema = unquoteIdentifier(
                  input.orderBy.trim(),
                );
                if (
                  input.partitionBy === undefined &&
                  /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOrderSchema)
                ) {
                  const schemaTableCandidate = `${cleanOrderSchema}.${splitTbl.table}`;
                  try {
                    tableCheck = await validateTableExists(
                      adapter,
                      schemaTableCandidate,
                    );
                    input.table = schemaTableCandidate;
                    input.orderBy = splitTbl.column;
                    resolvedDotted = true;
                  } catch {
                    // fall through
                  }
                }
                if (!resolvedDotted) {
                  let resolvedSplitTable: string | undefined;
                  try {
                    tableCheck = await validateTableExists(
                      adapter,
                      splitTbl.table,
                    );
                    resolvedSplitTable = splitTbl.table;
                  } catch {
                    if (splitTbl.table.includes(".")) {
                      const parsedSub = parseTableReference(splitTbl.table);
                      if (
                        parsedSub.schema !== undefined &&
                        parsedSub.schema !== "" &&
                        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(parsedSub.table)
                      ) {
                        const swappedSubPart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                          parsedSub.schema,
                        )
                          ? parsedSub.schema
                          : quoteSingleIdentifier(parsedSub.schema);
                        const swappedSub = `${parsedSub.table}.${swappedSubPart}`;
                        try {
                          tableCheck = await validateTableExists(
                            adapter,
                            swappedSub,
                          );
                          resolvedSplitTable = swappedSub;
                        } catch {
                          // ignore
                        }
                      }
                    }
                  }
                  if (
                    resolvedSplitTable !== undefined &&
                    tableCheck !== undefined
                  ) {
                    input.partitionBy ??= input.orderBy;
                    input.orderBy = splitTbl.column;
                    input.table = resolvedSplitTable;
                    resolvedDotted = true;
                  }
                }
              }
            }
            if (!resolvedDotted || tableCheck === undefined) {
              throw err;
            }
          } else if (
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const rawPartition = input.partitionBy;
            const candidateFromPartition = `${cleanSchemaCandidate}.${rawPartition.trim()}`;
            try {
              tableCheck = await validateTableExists(
                adapter,
                candidateFromPartition,
              );
              input.table = candidateFromPartition;
              input.partitionBy = undefined;
            } catch {
              const candidateFromOrder = `${cleanSchemaCandidate}.${input.orderBy.trim()}`;
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  candidateFromOrder,
                );
                input.table = candidateFromOrder;
                input.orderBy = rawPartition;
                input.partitionBy = undefined;
              } catch {
                const swappedFromPartition = `${unquoteIdentifier(rawPartition.trim())}.${input.table.trim()}`;
                try {
                  tableCheck = await validateTableExists(
                    adapter,
                    swappedFromPartition,
                  );
                  input.table = swappedFromPartition;
                  input.partitionBy = undefined;
                } catch {
                  const swappedFromOrder = `${unquoteIdentifier(input.orderBy.trim())}.${input.table.trim()}`;
                  try {
                    tableCheck = await validateTableExists(
                      adapter,
                      swappedFromOrder,
                    );
                    input.table = swappedFromOrder;
                    input.orderBy = rawPartition;
                    input.partitionBy = undefined;
                  } catch {
                    throw err;
                  }
                }
              }
            }
          } else if (
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
            input.orderBy.includes(".")
          ) {
            const splitOrder = splitDottedTableColumn(input.orderBy);
            if (splitOrder !== null) {
              const candidateFromOrderSplit = `${cleanSchemaCandidate}.${splitOrder.table}`;
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  candidateFromOrderSplit,
                );
                input.table = candidateFromOrderSplit;
                input.orderBy = splitOrder.column;
              } catch {
                const swappedFromOrderSplit = `${unquoteIdentifier(splitOrder.table)}.${input.table.trim()}`;
                try {
                  tableCheck = await validateTableExists(
                    adapter,
                    swappedFromOrderSplit,
                  );
                  input.table = swappedFromOrderSplit;
                  input.orderBy = splitOrder.column;
                } catch {
                  throw err;
                }
              }
            } else {
              throw err;
            }
          } else {
            throw err;
          }
        }

        let orderByExpr: string;
        try {
          orderByExpr = await sanitizeOrderByExpr(
            input.orderBy,
            tableCheck.table,
            adapter,
            input.table,
          );
        } catch (orderErr: unknown) {
          if (
            !input.table.includes(".") &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const rawPart = input.partitionBy;
            const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
            const cleanTableSchema = unquoteIdentifier(input.table.trim());
            const swappedFromOrder = `${cleanOrderSchema}.${input.table.trim()}`;
            const candidateFromOrder = `${cleanTableSchema}.${input.orderBy.trim()}`;
            let resolvedCandidate: string | undefined;
            if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOrderSchema)) {
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  swappedFromOrder,
                );
                resolvedCandidate = swappedFromOrder;
              } catch {
                // ignore
              }
            }
            if (
              resolvedCandidate === undefined &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTableSchema)
            ) {
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  candidateFromOrder,
                );
                resolvedCandidate = candidateFromOrder;
              } catch {
                // ignore
              }
            }
            if (resolvedCandidate !== undefined) {
              input.table = resolvedCandidate;
              input.orderBy = rawPart;
              input.partitionBy = undefined;
              orderByExpr = await sanitizeOrderByExpr(
                input.orderBy,
                tableCheck.table,
                adapter,
                input.table,
              );
            } else {
              throw orderErr;
            }
          } else {
            throw orderErr;
          }
        }

        let partitionExpr = "";
        if (input.partitionBy) {
          try {
            partitionExpr = await sanitizePartitionBy(
              input.partitionBy,
              tableCheck.table,
              adapter,
              input.table,
            );
          } catch (partErr: unknown) {
            const cleanPartSchema = unquoteIdentifier(input.partitionBy.trim());
            if (
              !input.table.includes(".") &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanPartSchema)
            ) {
              const swappedFromPartition = `${cleanPartSchema}.${input.table.trim()}`;
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  swappedFromPartition,
                );
                input.table = swappedFromPartition;
                input.partitionBy = undefined;
                orderByExpr = await sanitizeOrderByExpr(
                  input.orderBy,
                  tableCheck.table,
                  adapter,
                  input.table,
                );
                partitionExpr = "";
              } catch {
                throw partErr;
              }
            } else {
              throw partErr;
            }
          }
        }
        const table = formatStatTable(input.table, tableCheck);
        const partitionSql = partitionExpr ? `PARTITION BY ${partitionExpr}` : "";
        const overClause = `OVER (${partitionSql ? partitionSql + " " : ""}ORDER BY ${orderByExpr})`;

        const { columnList, hint, projectedColumns } = await getWindowColumnList(
          adapter,
          input.table,
          input.selectColumns,
          tableCheck.table,
          undefined,
          tableCheck.schema,
        );

        const internalAlias = pickSafeWindowAlias(
          "_mcp_row_number_",
          projectedColumns,
        );
        const qInternalAlias = quoteSingleIdentifier(internalAlias);
        let sql = `SELECT ${columnList}, ROW_NUMBER() ${overClause} as ${qInternalAlias} FROM ${table}`;
        const { whereSql, whereParams } = await buildStatWhereClause(
          adapter,
          input.table,
          tableCheck.table,
          input,
        );
        if (whereSql !== "") {
          sql += ` WHERE ${whereSql}`;
          queryParams.push(...whereParams);
        }
        const outerOrderBy = partitionExpr
          ? `ORDER BY ${partitionExpr}, ${orderByExpr}`
          : `ORDER BY ${orderByExpr}`;
        sql += ` ${outerOrderBy}`;
        if (input.limit) sql += ` LIMIT ${input.limit}`;
        if (input.offset !== undefined && input.offset > 0) sql += ` OFFSET ${input.offset}`;

        const uniqueProjectedCols = [
          ...new Set(
            (projectedColumns ?? []).filter(
              (col) => col.toLowerCase() !== "row_number",
            ),
          ),
        ];
        const finalSql =
          (projectedColumns ?? []).length > 0
            ? `SELECT ${uniqueProjectedCols
                .map((col) => {
                  const qc = quoteSingleIdentifier(col);
                  return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
                })
                .concat([`${qInternalAlias} AS "row_number"`])
                .join(", ")} FROM (${sql})`
            : sql.replace(`as ${qInternalAlias}`, "as row_number");

        const result = await adapter.executeReadQuery(finalSql, queryParams);
        return { success: true, rowCount: result.rows?.length ?? 0, rows: result.rows?.map(row => { const formatted: Record<string, unknown> = {}; for (const k in row) { formatted[k] = formatCellValue(row[k]); } return formatted; }) ?? [], ...(hint ? { hint } : {}) };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

export function createWindowRunningTotalTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_windowRunningTotal",
    description: "Calculate running total over a partition.",
    group: "stats",
    inputSchema: WindowRunningTotalSchema,
    outputSchema: WindowRunningTotalOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Running Total"),
    handler: async (params: unknown) => {
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
          tbl: "table",
          valueColumn: "column",
          targetColumn: "column",
          col: "column",
          columnName: "column",
          field: "column",
          sumColumn: "column",
          totalColumn: "column",
          avgColumn: "column",
          averageColumn: "column",
          order: "orderBy",
          sort: "orderBy",
          sortBy: "orderBy",
          orderColumn: "orderBy",
          sortColumn: "orderBy",
        });
        let unsplitTableCandidate: string | undefined;
        let unsplitMissingField: "column" | "orderBy" = "column";
        let rawSelectColumnsWasSingleString = false;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          rawSelectColumnsWasSingleString =
            typeof rec["selectColumns"] === "string" ||
            typeof rec["columns"] === "string" ||
            typeof rec["select"] === "string" ||
            typeof rec["returnColumns"] === "string" ||
            typeof rec["cols"] === "string" ||
            typeof rec["fields"] === "string" ||
            typeof rec["columnNames"] === "string" ||
            typeof rec["selectColumn"] === "string";
          const hasOrderBy =
            rec["orderBy"] !== undefined ||
            rec["order"] !== undefined ||
            rec["sort"] !== undefined ||
            rec["sortBy"] !== undefined ||
            rec["orderColumn"] !== undefined ||
            rec["sortColumn"] !== undefined;
          if (typeof rec["table"] === "string" && rec["column"] === undefined) {
            const split =
              splitDottedTableColumn(rec["table"]) ??
              splitDottedTableColumn(unquoteIdentifier(rec["table"]));
            if (split !== null) {
              unsplitTableCandidate = rec["table"];
              unsplitMissingField = "column";
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          } else if (
            typeof rec["column"] === "string" &&
            rec["table"] === undefined
          ) {
            const split =
              splitDottedTableColumn(rec["column"]) ??
              splitDottedTableColumn(unquoteIdentifier(rec["column"]));
            if (split !== null) {
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          } else if (
            typeof rec["table"] === "string" &&
            typeof rec["column"] === "string" &&
            !hasOrderBy
          ) {
            const split =
              splitDottedTableColumn(rec["table"]) ??
              splitDottedTableColumn(unquoteIdentifier(rec["table"]));
            if (split !== null) {
              unsplitTableCandidate = rec["table"];
              unsplitMissingField = "orderBy";
              rec["table"] = split.table;
              rec["orderBy"] = rec["column"];
              rec["column"] = split.column;
            }
          }
        }
        const input = WindowRunningTotalSchema.parse(aliasedParams);
        const queryParams: unknown[] = [];

        const applyRunningTotalSchemaShift = async (
          resolvedTableRef: string,
        ): Promise<void> => {
          const maskedOrder = input.orderBy
            .trim()
            .replace(
              /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
              "col",
            );
          const orderHasModifier = /\S+\s+(?:asc|desc|nulls)\b/i.test(
            maskedOrder,
          );
          input.table = resolvedTableRef;
          if (orderHasModifier && input.partitionBy !== undefined) {
            input.column = input.partitionBy;
            input.partitionBy = undefined;
          } else if (input.partitionBy !== undefined) {
            input.column = input.orderBy;
            input.orderBy = input.partitionBy;
            input.partitionBy = undefined;
          }
          if (
            input.partitionBy === undefined &&
            rawSelectColumnsWasSingleString &&
            input.selectColumns !== undefined &&
            input.selectColumns.length >= 1
          ) {
            const candidatePart = input.selectColumns.join(", ");
            try {
              await sanitizePartitionBy(
                candidatePart,
                undefined,
                adapter,
                input.table,
              );
              input.partitionBy = candidatePart;
              input.selectColumns = undefined;
            } catch {
              // keep selectColumns as-is
            }
          }
        };

        let tableCheck: { schema: string; table: string } | undefined;
        try {
          tableCheck = await validateTableExists(adapter, input.table);
        } catch (err: unknown) {
          if (unsplitTableCandidate !== undefined) {
            let unsplitExists = false;
            try {
              await validateTableExists(adapter, unsplitTableCandidate);
              unsplitExists = true;
            } catch {
              // ignore
            }
            if (unsplitExists) {
              throw new ValidationError(
                `${unsplitMissingField}: Invalid input: expected string, received undefined`,
                "VALIDATION_ERROR",
              );
            }
          }
          const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
          if (input.table.includes(".")) {
            const parsedFailed = parseTableReference(input.table);
            let recovered = false;
            if (
              parsedFailed.schema !== undefined &&
              parsedFailed.schema !== "" &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(parsedFailed.table)
            ) {
              const swappedTablePart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                parsedFailed.schema,
              )
                ? parsedFailed.schema
                : quoteSingleIdentifier(parsedFailed.schema);
              const swappedSchemaTable = `${parsedFailed.table}.${swappedTablePart}`;
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  swappedSchemaTable,
                );
                input.table = swappedSchemaTable;
                recovered = true;
              } catch {
                const cleanColSchema = unquoteIdentifier(input.column.trim());
                if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)) {
                  const colSchemaTable = `${cleanColSchema}.${swappedTablePart}`;
                  try {
                    tableCheck = await validateTableExists(
                      adapter,
                      colSchemaTable,
                    );
                    input.table = colSchemaTable;
                    input.column = parsedFailed.table;
                    recovered = true;
                  } catch {
                    // fall through
                  }
                }
              }
            }
            if (
              !recovered &&
              (input.partitionBy === undefined ||
                input.selectColumns === undefined)
            ) {
              const splitTblCol =
                splitDottedTableColumn(input.table) ??
                splitDottedTableColumn(unquoteIdentifier(input.table));
              if (splitTblCol !== null) {
                let resolvedSplitTable: string | undefined;
                try {
                  tableCheck = await validateTableExists(
                    adapter,
                    splitTblCol.table,
                  );
                  resolvedSplitTable = splitTblCol.table;
                } catch {
                  if (splitTblCol.table.includes(".")) {
                    const pSub = parseTableReference(splitTblCol.table);
                    if (
                      pSub.schema !== undefined &&
                      pSub.schema !== "" &&
                      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(pSub.table)
                    ) {
                      const swPart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                        pSub.schema,
                      )
                        ? pSub.schema
                        : quoteSingleIdentifier(pSub.schema);
                      const swappedSub = `${pSub.table}.${swPart}`;
                      try {
                        tableCheck = await validateTableExists(
                          adapter,
                          swappedSub,
                        );
                        resolvedSplitTable = swappedSub;
                      } catch {
                        // ignore
                      }
                    }
                  }
                }
                if (resolvedSplitTable !== undefined && tableCheck !== undefined) {
                  try {
                    await validateColumnExists(
                      adapter,
                      resolvedSplitTable,
                      splitTblCol.column,
                    );
                    if (
                      input.partitionBy !== undefined &&
                      input.selectColumns === undefined
                    ) {
                      const extraSelect = input.partitionBy
                        .split(",")
                        .map((s) => s.trim())
                        .filter((s) => s.length > 0);
                      if (extraSelect.length > 0) {
                        input.selectColumns = extraSelect;
                      }
                    }
                    const maskedCol = input.column
                      .trim()
                      .replace(
                        /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
                        "col",
                      );
                    const colHasModifier = /\S+\s+(?:asc|desc|nulls)\b/i.test(
                      maskedCol,
                    );
                    const maskedOrd = input.orderBy
                      .trim()
                      .replace(
                        /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
                        "col",
                      );
                    const ordHasModifier = /\S+\s+(?:asc|desc|nulls)\b/i.test(
                      maskedOrd,
                    );
                    input.table = resolvedSplitTable;
                    if (!colHasModifier && ordHasModifier) {
                      input.partitionBy = input.column;
                      input.column = splitTblCol.column;
                    } else {
                      input.partitionBy = input.orderBy;
                      input.orderBy = input.column;
                      input.column = splitTblCol.column;
                    }
                    recovered = true;
                  } catch {
                    // ignore
                  }
                }
              }
            }
            if (!recovered) {
              throw err;
            }
          } else if (
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
            input.column.includes(".")
          ) {
            const splitCol =
              splitDottedTableColumn(input.column) ??
              splitDottedTableColumn(unquoteIdentifier(input.column));
            if (splitCol !== null) {
              const candidateTable = `${cleanSchemaCandidate}.${splitCol.table.trim()}`;
              try {
                tableCheck = await validateTableExists(adapter, candidateTable);
                input.table = candidateTable;
                input.column = splitCol.column;
              } catch {
                throw err;
              }
            } else {
              throw err;
            }
          } else if (
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const candidateTable = `${cleanSchemaCandidate}.${input.column.trim()}`;
            try {
              tableCheck = await validateTableExists(adapter, candidateTable);
              await applyRunningTotalSchemaShift(candidateTable);
            } catch {
              const cleanColSchema = unquoteIdentifier(input.column.trim());
              const swappedCandidate = `${cleanColSchema}.${input.table.trim()}`;
              if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)) {
                try {
                  tableCheck = await validateTableExists(
                    adapter,
                    swappedCandidate,
                  );
                  await applyRunningTotalSchemaShift(swappedCandidate);
                } catch {
                  throw err;
                }
              } else {
                throw err;
              }
            }
          } else {
            throw err;
          }
        }
        tableCheck ??= await validateTableExists(adapter, input.table);
        let resolvedCol: string;
        try {
          resolvedCol = await validateColumnExists(
            adapter,
            input.table,
            input.column,
          );
        } catch (colErr: unknown) {
          if (
            !input.table.includes(".") &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const cleanColSchema = unquoteIdentifier(input.column.trim());
            const cleanTableSchema = unquoteIdentifier(input.table.trim());
            const swappedCandidate = `${cleanColSchema}.${input.table.trim()}`;
            const candidateTable = `${cleanTableSchema}.${input.column.trim()}`;
            let resolvedCandidate: string | undefined;
            if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)) {
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  swappedCandidate,
                );
                resolvedCandidate = swappedCandidate;
              } catch {
                // ignore
              }
            }
            if (
              resolvedCandidate === undefined &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTableSchema)
            ) {
              try {
                tableCheck = await validateTableExists(adapter, candidateTable);
                resolvedCandidate = candidateTable;
              } catch {
                // ignore
              }
            }
            if (resolvedCandidate !== undefined) {
              await applyRunningTotalSchemaShift(resolvedCandidate);
              resolvedCol = await validateColumnExists(
                adapter,
                input.table,
                input.column,
              );
            } else {
              throw colErr;
            }
          } else {
            throw colErr;
          }
        }
        await validateNumericColumn(adapter, input.table, resolvedCol);

        const table = formatStatTable(input.table, tableCheck);
        const col = ROWID_ALIASES.has(resolvedCol.toLowerCase())
          ? resolvedCol.toLowerCase()
          : quoteSingleIdentifier(resolvedCol);
        const partitionExpr = input.partitionBy
          ? await sanitizePartitionBy(
              input.partitionBy,
              tableCheck.table,
              adapter,
              input.table,
            )
          : "";
        const partitionSql = partitionExpr
          ? `PARTITION BY ${partitionExpr}`
          : "";
        const orderByExpr = await sanitizeOrderByExpr(
          input.orderBy,
          tableCheck.table,
          adapter,
          input.table,
        );
        const overClause = `OVER (${partitionSql ? partitionSql + " " : ""}ORDER BY ${orderByExpr} ROWS UNBOUNDED PRECEDING)`;

        const { columnList, hint, projectedColumns } =
          await getWindowColumnList(
            adapter,
            input.table,
            input.selectColumns,
            tableCheck.table,
            resolvedCol,
            tableCheck.schema,
          );

        const numericExpr = `(CASE WHEN typeof(${col}) IN ('integer', 'real') THEN ${col} WHEN typeof(${col}) = 'text' AND trim(${col}) != '' AND trim(${col}) NOT GLOB '*[^0-9.+-eE]*' AND CAST(${col} AS REAL) != 0.0 THEN CAST(${col} AS REAL) WHEN typeof(${col}) = 'text' AND trim(${col}) IN ('0', '0.0', '-0', '+0', '-0.0', '+0.0') THEN 0.0 ELSE NULL END)`;
        const finiteExpr = `(CASE WHEN ${numericExpr} > -9e999 AND ${numericExpr} < 9e999 THEN ${numericExpr} ELSE NULL END)`;
        const scale = "9.332636185032189e-302";
        const scaledRunningSum = `(SUM(${finiteExpr} * ${scale}) ${overClause} / ${scale})`;
        const runningTotalExpr = `CASE WHEN ABS(SUM(${finiteExpr}) ${overClause}) > 9e999 AND ABS(${scaledRunningSum}) <= 9e999 THEN ${scaledRunningSum} ELSE SUM(${finiteExpr}) ${overClause} END`;

        const { whereSql, whereParams } = await buildStatWhereClause(
          adapter,
          input.table,
          tableCheck.table,
          input,
        );
        if (whereSql !== "") {
          queryParams.push(...whereParams);
        }

        const outerOrderBy = partitionExpr
          ? `ORDER BY ${partitionExpr}, ${orderByExpr}`
          : `ORDER BY ${orderByExpr}`;
        const uniqueProjectedCols = [
          ...new Set(
            (projectedColumns ?? []).filter(
              (c) => c.toLowerCase() !== "running_total",
            ),
          ),
        ];
        const internalAlias = pickSafeWindowAlias(
          "_mcp_running_total_",
          projectedColumns,
        );
        const qInternalAlias = quoteSingleIdentifier(internalAlias);

        const buildSql = (sumExpr: string): string => {
          let q = `SELECT ${columnList}, ${sumExpr} as ${qInternalAlias} FROM ${table}`;
          if (whereSql !== "") q += ` WHERE ${whereSql}`;
          q += ` ${outerOrderBy}`;
          if (input.limit) q += ` LIMIT ${input.limit}`;
          if (input.offset !== undefined && input.offset > 0) q += ` OFFSET ${input.offset}`;
          if ((projectedColumns ?? []).length > 0) {
            const outerCols = uniqueProjectedCols
              .map((c) => {
                const qc = quoteSingleIdentifier(c);
                return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
              })
              .concat([
                `CASE WHEN typeof(${qInternalAlias}) = 'integer' AND (${qInternalAlias} > 9007199254740991 OR ${qInternalAlias} < -9007199254740991) THEN CAST(${qInternalAlias} AS TEXT) ELSE ${qInternalAlias} END AS "running_total"`,
              ])
              .join(", ");
            return `SELECT ${outerCols} FROM (${q})`;
          }
          return q.replace(`as ${qInternalAlias}`, "as running_total");
        };

        let result: { rows?: Record<string, unknown>[] };
        try {
          result = await adapter.executeReadQuery(buildSql(runningTotalExpr), queryParams);
        } catch (queryErr: unknown) {
          const msg = queryErr instanceof Error ? queryErr.message : String(queryErr);
          if (/integer overflow/i.test(msg)) {
            const realCastExpr = `CAST(${finiteExpr} AS REAL)`;
            const fallbackExpr = `CASE WHEN ABS(SUM(${realCastExpr}) ${overClause}) > 9e999 AND ABS(${scaledRunningSum}) <= 9e999 THEN ${scaledRunningSum} ELSE SUM(${realCastExpr}) ${overClause} END`;
            result = await adapter.executeReadQuery(buildSql(fallbackExpr), queryParams);
          } else {
            throw queryErr;
          }
        }
        return { success: true, valueColumn: resolvedCol, rowCount: result.rows?.length ?? 0, rows: result.rows?.map(row => { const formatted: Record<string, unknown> = {}; for (const k in row) { formatted[k] = formatCellValue(row[k]); } return formatted; }) ?? [], ...(hint ? { hint } : {}) };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

export function createWindowMovingAvgTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_windowMovingAvg",
    description: "Calculate moving average over a partition.",
    group: "stats",
    inputSchema: WindowMovingAvgSchema,
    outputSchema: WindowMovingAvgOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Moving Average"),
    handler: async (params: unknown) => {
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
          tbl: "table",
          valueColumn: "column",
          targetColumn: "column",
          col: "column",
          columnName: "column",
          field: "column",
          sumColumn: "column",
          totalColumn: "column",
          avgColumn: "column",
          averageColumn: "column",
          order: "orderBy",
          sort: "orderBy",
          sortBy: "orderBy",
          orderColumn: "orderBy",
          sortColumn: "orderBy",
        });
        let unsplitTableCandidate: string | undefined;
        let unsplitMissingField: "column" | "orderBy" = "column";
        let rawSelectColumnsWasSingleString = false;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          rawSelectColumnsWasSingleString =
            typeof rec["selectColumns"] === "string" ||
            typeof rec["columns"] === "string" ||
            typeof rec["select"] === "string" ||
            typeof rec["returnColumns"] === "string" ||
            typeof rec["cols"] === "string" ||
            typeof rec["fields"] === "string" ||
            typeof rec["columnNames"] === "string" ||
            typeof rec["selectColumn"] === "string";
          const hasOrderBy =
            rec["orderBy"] !== undefined ||
            rec["order"] !== undefined ||
            rec["sort"] !== undefined ||
            rec["sortBy"] !== undefined ||
            rec["orderColumn"] !== undefined ||
            rec["sortColumn"] !== undefined;
          if (typeof rec["table"] === "string" && rec["column"] === undefined) {
            const split =
              splitDottedTableColumn(rec["table"]) ??
              splitDottedTableColumn(unquoteIdentifier(rec["table"]));
            if (split !== null) {
              unsplitTableCandidate = rec["table"];
              unsplitMissingField = "column";
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          } else if (
            typeof rec["column"] === "string" &&
            rec["table"] === undefined
          ) {
            const split =
              splitDottedTableColumn(rec["column"]) ??
              splitDottedTableColumn(unquoteIdentifier(rec["column"]));
            if (split !== null) {
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          } else if (
            typeof rec["table"] === "string" &&
            typeof rec["column"] === "string" &&
            !hasOrderBy
          ) {
            const split =
              splitDottedTableColumn(rec["table"]) ??
              splitDottedTableColumn(unquoteIdentifier(rec["table"]));
            if (split !== null) {
              unsplitTableCandidate = rec["table"];
              unsplitMissingField = "orderBy";
              rec["table"] = split.table;
              rec["orderBy"] = rec["column"];
              rec["column"] = split.column;
            }
          }
        }
        const input = WindowMovingAvgSchema.parse(aliasedParams);
        const queryParams: unknown[] = [];

        const applyMovingAvgSchemaShift = async (
          resolvedTableRef: string,
        ): Promise<void> => {
          const maskedOrder = input.orderBy
            .trim()
            .replace(
              /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
              "col",
            );
          const orderHasModifier = /\S+\s+(?:asc|desc|nulls)\b/i.test(
            maskedOrder,
          );
          input.table = resolvedTableRef;
          if (orderHasModifier && input.partitionBy !== undefined) {
            input.column = input.partitionBy;
            input.partitionBy = undefined;
          } else if (input.partitionBy !== undefined) {
            input.column = input.orderBy;
            input.orderBy = input.partitionBy;
            input.partitionBy = undefined;
          }
          if (
            input.partitionBy === undefined &&
            rawSelectColumnsWasSingleString &&
            input.selectColumns !== undefined &&
            input.selectColumns.length >= 1
          ) {
            const candidatePart = input.selectColumns.join(", ");
            try {
              await sanitizePartitionBy(
                candidatePart,
                undefined,
                adapter,
                input.table,
              );
              input.partitionBy = candidatePart;
              input.selectColumns = undefined;
            } catch {
              // keep selectColumns as-is
            }
          }
        };

        let tableCheck: { schema: string; table: string } | undefined;
        try {
          tableCheck = await validateTableExists(adapter, input.table);
        } catch (err: unknown) {
          if (unsplitTableCandidate !== undefined) {
            let unsplitExists = false;
            try {
              await validateTableExists(adapter, unsplitTableCandidate);
              unsplitExists = true;
            } catch {
              // ignore
            }
            if (unsplitExists) {
              throw new ValidationError(
                `${unsplitMissingField}: Invalid input: expected string, received undefined`,
                "VALIDATION_ERROR",
              );
            }
          }
          const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
          if (input.table.includes(".")) {
            const parsedFailed = parseTableReference(input.table);
            let recovered = false;
            if (
              parsedFailed.schema !== undefined &&
              parsedFailed.schema !== "" &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(parsedFailed.table)
            ) {
              const swappedTablePart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                parsedFailed.schema,
              )
                ? parsedFailed.schema
                : quoteSingleIdentifier(parsedFailed.schema);
              const swappedSchemaTable = `${parsedFailed.table}.${swappedTablePart}`;
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  swappedSchemaTable,
                );
                input.table = swappedSchemaTable;
                recovered = true;
              } catch {
                const cleanColSchema = unquoteIdentifier(input.column.trim());
                if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)) {
                  const colSchemaTable = `${cleanColSchema}.${swappedTablePart}`;
                  try {
                    tableCheck = await validateTableExists(
                      adapter,
                      colSchemaTable,
                    );
                    input.table = colSchemaTable;
                    input.column = parsedFailed.table;
                    recovered = true;
                  } catch {
                    // fall through
                  }
                }
              }
            }
            if (
              !recovered &&
              (input.partitionBy === undefined ||
                input.selectColumns === undefined)
            ) {
              const splitTblCol =
                splitDottedTableColumn(input.table) ??
                splitDottedTableColumn(unquoteIdentifier(input.table));
              if (splitTblCol !== null) {
                let resolvedSplitTable: string | undefined;
                try {
                  tableCheck = await validateTableExists(
                    adapter,
                    splitTblCol.table,
                  );
                  resolvedSplitTable = splitTblCol.table;
                } catch {
                  if (splitTblCol.table.includes(".")) {
                    const pSub = parseTableReference(splitTblCol.table);
                    if (
                      pSub.schema !== undefined &&
                      pSub.schema !== "" &&
                      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(pSub.table)
                    ) {
                      const swPart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                        pSub.schema,
                      )
                        ? pSub.schema
                        : quoteSingleIdentifier(pSub.schema);
                      const swappedSub = `${pSub.table}.${swPart}`;
                      try {
                        tableCheck = await validateTableExists(
                          adapter,
                          swappedSub,
                        );
                        resolvedSplitTable = swappedSub;
                      } catch {
                        // ignore
                      }
                    }
                  }
                }
                if (resolvedSplitTable !== undefined && tableCheck !== undefined) {
                  try {
                    await validateColumnExists(
                      adapter,
                      resolvedSplitTable,
                      splitTblCol.column,
                    );
                    if (
                      input.partitionBy !== undefined &&
                      input.selectColumns === undefined
                    ) {
                      const extraSelect = input.partitionBy
                        .split(",")
                        .map((s) => s.trim())
                        .filter((s) => s.length > 0);
                      if (extraSelect.length > 0) {
                        input.selectColumns = extraSelect;
                      }
                    }
                    const maskedCol = input.column
                      .trim()
                      .replace(
                        /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
                        "col",
                      );
                    const colHasModifier = /\S+\s+(?:asc|desc|nulls)\b/i.test(
                      maskedCol,
                    );
                    const maskedOrd = input.orderBy
                      .trim()
                      .replace(
                        /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
                        "col",
                      );
                    const ordHasModifier = /\S+\s+(?:asc|desc|nulls)\b/i.test(
                      maskedOrd,
                    );
                    input.table = resolvedSplitTable;
                    if (!colHasModifier && ordHasModifier) {
                      input.partitionBy = input.column;
                      input.column = splitTblCol.column;
                    } else {
                      input.partitionBy = input.orderBy;
                      input.orderBy = input.column;
                      input.column = splitTblCol.column;
                    }
                    recovered = true;
                  } catch {
                    // ignore
                  }
                }
              }
            }
            if (!recovered) {
              throw err;
            }
          } else if (
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
            input.column.includes(".")
          ) {
            const splitCol =
              splitDottedTableColumn(input.column) ??
              splitDottedTableColumn(unquoteIdentifier(input.column));
            if (splitCol !== null) {
              const candidateTable = `${cleanSchemaCandidate}.${splitCol.table.trim()}`;
              try {
                tableCheck = await validateTableExists(adapter, candidateTable);
                input.table = candidateTable;
                input.column = splitCol.column;
              } catch {
                throw err;
              }
            } else {
              throw err;
            }
          } else if (
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const candidateTable = `${cleanSchemaCandidate}.${input.column.trim()}`;
            try {
              tableCheck = await validateTableExists(adapter, candidateTable);
              await applyMovingAvgSchemaShift(candidateTable);
            } catch {
              const cleanColSchema = unquoteIdentifier(input.column.trim());
              const swappedCandidate = `${cleanColSchema}.${input.table.trim()}`;
              if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)) {
                try {
                  tableCheck = await validateTableExists(
                    adapter,
                    swappedCandidate,
                  );
                  await applyMovingAvgSchemaShift(swappedCandidate);
                } catch {
                  throw err;
                }
              } else {
                throw err;
              }
            }
          } else {
            throw err;
          }
        }
        tableCheck ??= await validateTableExists(adapter, input.table);
        let resolvedCol: string;
        try {
          resolvedCol = await validateColumnExists(
            adapter,
            input.table,
            input.column,
          );
        } catch (colErr: unknown) {
          if (
            !input.table.includes(".") &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const cleanColSchema = unquoteIdentifier(input.column.trim());
            const cleanTableSchema = unquoteIdentifier(input.table.trim());
            const swappedCandidate = `${cleanColSchema}.${input.table.trim()}`;
            const candidateTable = `${cleanTableSchema}.${input.column.trim()}`;
            let resolvedCandidate: string | undefined;
            if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)) {
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  swappedCandidate,
                );
                resolvedCandidate = swappedCandidate;
              } catch {
                // ignore
              }
            }
            if (
              resolvedCandidate === undefined &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTableSchema)
            ) {
              try {
                tableCheck = await validateTableExists(adapter, candidateTable);
                resolvedCandidate = candidateTable;
              } catch {
                // ignore
              }
            }
            if (resolvedCandidate !== undefined) {
              await applyMovingAvgSchemaShift(resolvedCandidate);
              resolvedCol = await validateColumnExists(
                adapter,
                input.table,
                input.column,
              );
            } else {
              throw colErr;
            }
          } else {
            throw colErr;
          }
        }
        await validateNumericColumn(adapter, input.table, resolvedCol);

        const table = formatStatTable(input.table, tableCheck);
        const col = ROWID_ALIASES.has(resolvedCol.toLowerCase())
          ? resolvedCol.toLowerCase()
          : quoteSingleIdentifier(resolvedCol);
        const partitionExpr = input.partitionBy
          ? await sanitizePartitionBy(
              input.partitionBy,
              tableCheck.table,
              adapter,
              input.table,
            )
          : "";
        const partitionSql = partitionExpr
          ? `PARTITION BY ${partitionExpr}`
          : "";
        const preceding = input.preceding ?? (input.windowSize - 1);
        const following = input.following ?? 0;
        let frameClause = "";
        if (preceding > 0 && following > 0) {
          frameClause = `ROWS BETWEEN ${preceding} PRECEDING AND ${following} FOLLOWING`;
        } else if (preceding > 0 && following === 0) {
          frameClause = `ROWS BETWEEN ${preceding} PRECEDING AND CURRENT ROW`;
        } else if (preceding === 0 && following > 0) {
          frameClause = `ROWS BETWEEN CURRENT ROW AND ${following} FOLLOWING`;
        } else {
          frameClause = `ROWS BETWEEN CURRENT ROW AND CURRENT ROW`;
        }
        const orderByExpr = await sanitizeOrderByExpr(
          input.orderBy,
          tableCheck.table,
          adapter,
          input.table,
        );
        const overClause = `OVER (${partitionSql ? partitionSql + " " : ""}ORDER BY ${orderByExpr} ${frameClause})`;

        const { columnList, hint, projectedColumns } =
          await getWindowColumnList(
            adapter,
            input.table,
            input.selectColumns,
            tableCheck.table,
            resolvedCol,
            tableCheck.schema,
          );

        const numericExpr = `(CASE WHEN typeof(${col}) IN ('integer', 'real') THEN ${col} WHEN typeof(${col}) = 'text' AND trim(${col}) != '' AND trim(${col}) NOT GLOB '*[^0-9.+-eE]*' AND CAST(${col} AS REAL) != 0.0 THEN CAST(${col} AS REAL) WHEN typeof(${col}) = 'text' AND trim(${col}) IN ('0', '0.0', '-0', '+0', '-0.0', '+0.0') THEN 0.0 ELSE NULL END)`;
        const finiteExpr = `(CASE WHEN ${numericExpr} > -9e999 AND ${numericExpr} < 9e999 THEN ${numericExpr} ELSE NULL END)`;
        const scale = "9.332636185032189e-302";
        const scaledExpr = `(${finiteExpr} * ${scale})`;
        const movingAvgExpr = `(CASE WHEN COUNT(${finiteExpr}) ${overClause} > 0 THEN COALESCE(CASE WHEN ABS(AVG(${finiteExpr}) ${overClause}) <= 9e999 THEN AVG(${finiteExpr}) ${overClause} ELSE NULL END, (AVG(${scaledExpr}) ${overClause}) / ${scale}) ELSE NULL END)`;

        const uniqueProjectedCols = [
          ...new Set(
            (projectedColumns ?? []).filter(
              (c) => c.toLowerCase() !== "moving_avg",
            ),
          ),
        ];
        const internalAlias = pickSafeWindowAlias(
          "_mcp_moving_avg_",
          projectedColumns,
        );
        const qInternalAlias = quoteSingleIdentifier(internalAlias);

        let sql = `SELECT ${columnList}, ${movingAvgExpr} as ${qInternalAlias} FROM ${table}`;
        const { whereSql, whereParams } = await buildStatWhereClause(
          adapter,
          input.table,
          tableCheck.table,
          input,
        );
        if (whereSql !== "") {
          sql += ` WHERE ${whereSql}`;
          queryParams.push(...whereParams);
        }
        const outerOrderBy = partitionExpr
          ? `ORDER BY ${partitionExpr}, ${orderByExpr}`
          : `ORDER BY ${orderByExpr}`;
        sql += ` ${outerOrderBy}`;
        if (input.limit) sql += ` LIMIT ${input.limit}`;
        if (input.offset !== undefined && input.offset > 0) sql += ` OFFSET ${input.offset}`;

        const finalSql =
          (projectedColumns ?? []).length > 0
            ? `SELECT ${uniqueProjectedCols
                .map((c) => {
                  const qc = quoteSingleIdentifier(c);
                  return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
                })
                .concat([`${qInternalAlias} AS "moving_avg"`])
                .join(", ")} FROM (${sql})`
            : sql.replace(`as ${qInternalAlias}`, "as moving_avg");

        const result = await adapter.executeReadQuery(finalSql, queryParams);
        return { success: true, valueColumn: resolvedCol, windowSize: input.windowSize, ...(input.preceding !== undefined ? { preceding: input.preceding } : {}), ...(input.following !== undefined ? { following: input.following } : {}), rowCount: result.rows?.length ?? 0, rows: result.rows?.map(row => { const formatted: Record<string, unknown> = {}; for (const k in row) { formatted[k] = formatCellValue(row[k]); } return formatted; }) ?? [], ...(hint ? { hint } : {}) };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

export function createWindowNtileTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_windowNtile",
    description: "Calculate ntile buckets over a partition.",
    group: "stats",
    inputSchema: WindowNtileSchema,
    outputSchema: WindowNtileOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Ntile"),
    handler: async (params: unknown) => {
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
          tbl: "table",
          numBuckets: "buckets",
          tiles: "buckets",
          bucketCount: "buckets",
          ntiles: "buckets",
          quantiles: "buckets",
          groups: "buckets",
          order: "orderBy",
          sort: "orderBy",
          sortBy: "orderBy",
          orderColumn: "orderBy",
          sortColumn: "orderBy",
          column: "orderBy",
          col: "orderBy",
          columnName: "orderBy",
          field: "orderBy",
          valueColumn: "orderBy",
          targetColumn: "orderBy",
        });
        let unsplitTableCandidate: string | undefined;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          if (typeof rec["table"] === "string" && rec["orderBy"] === undefined) {
            const split = splitDottedTableColumn(rec["table"]);
            if (split !== null) {
              unsplitTableCandidate = rec["table"];
              rec["table"] = split.table;
              rec["orderBy"] = split.column;
            }
          } else if (
            typeof rec["orderBy"] === "string" &&
            rec["table"] === undefined
          ) {
            const split = splitDottedTableColumn(rec["orderBy"]);
            if (split !== null) {
              rec["table"] = split.table;
              rec["orderBy"] = split.column;
            }
          }
        }
        const input = WindowNtileSchema.parse(aliasedParams);
        const queryParams: unknown[] = [];
        let tableCheck: { schema: string; table: string } | undefined;
        try {
          tableCheck = await validateTableExists(adapter, input.table);
        } catch (err: unknown) {
          if (unsplitTableCandidate !== undefined) {
            let unsplitExists = false;
            try {
              await validateTableExists(adapter, unsplitTableCandidate);
              unsplitExists = true;
            } catch {
              // ignore
            }
            if (unsplitExists) {
              throw new ValidationError(
                "orderBy: Invalid input: expected string, received undefined",
                "VALIDATION_ERROR",
              );
            }
          }
          const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
          if (input.table.includes(".")) {
            let resolvedDotted = false;
            const parsedFailed = parseTableReference(input.table);
            if (
              parsedFailed.schema !== undefined &&
              parsedFailed.schema !== "" &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(parsedFailed.table)
            ) {
              const swappedTablePart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                parsedFailed.schema,
              )
                ? parsedFailed.schema
                : quoteSingleIdentifier(parsedFailed.schema);
              const swappedSchemaTable = `${parsedFailed.table}.${swappedTablePart}`;
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  swappedSchemaTable,
                );
                input.table = swappedSchemaTable;
                resolvedDotted = true;
              } catch {
                const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
                if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOrderSchema)) {
                  const orderSchemaTable = `${cleanOrderSchema}.${swappedTablePart}`;
                  try {
                    tableCheck = await validateTableExists(
                      adapter,
                      orderSchemaTable,
                    );
                    input.table = orderSchemaTable;
                    input.orderBy = parsedFailed.table;
                    resolvedDotted = true;
                  } catch {
                    // fall through to splitDottedTableColumn check
                  }
                }
              }
            }
            if (!resolvedDotted) {
              const splitTbl = splitDottedTableColumn(input.table);
              if (splitTbl !== null) {
                const cleanOrderSchema = unquoteIdentifier(
                  input.orderBy.trim(),
                );
                if (
                  input.partitionBy === undefined &&
                  /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOrderSchema)
                ) {
                  const schemaTableCandidate = `${cleanOrderSchema}.${splitTbl.table}`;
                  try {
                    tableCheck = await validateTableExists(
                      adapter,
                      schemaTableCandidate,
                    );
                    input.table = schemaTableCandidate;
                    input.orderBy = splitTbl.column;
                    resolvedDotted = true;
                  } catch {
                    // fall through
                  }
                }
                if (!resolvedDotted) {
                  let resolvedSplitTable: string | undefined;
                  try {
                    tableCheck = await validateTableExists(
                      adapter,
                      splitTbl.table,
                    );
                    resolvedSplitTable = splitTbl.table;
                  } catch {
                    if (splitTbl.table.includes(".")) {
                      const parsedSub = parseTableReference(splitTbl.table);
                      if (
                        parsedSub.schema !== undefined &&
                        parsedSub.schema !== "" &&
                        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(parsedSub.table)
                      ) {
                        const swappedSubPart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                          parsedSub.schema,
                        )
                          ? parsedSub.schema
                          : quoteSingleIdentifier(parsedSub.schema);
                        const swappedSub = `${parsedSub.table}.${swappedSubPart}`;
                        try {
                          tableCheck = await validateTableExists(
                            adapter,
                            swappedSub,
                          );
                          resolvedSplitTable = swappedSub;
                        } catch {
                          // ignore
                        }
                      }
                    }
                  }
                  if (
                    resolvedSplitTable !== undefined &&
                    tableCheck !== undefined
                  ) {
                    input.partitionBy ??= input.orderBy;
                    input.orderBy = splitTbl.column;
                    input.table = resolvedSplitTable;
                    resolvedDotted = true;
                  }
                }
              }
            }
            if (!resolvedDotted || tableCheck === undefined) {
              throw err;
            }
          } else if (
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const rawPartition = input.partitionBy;
            const candidateFromPartition = `${cleanSchemaCandidate}.${rawPartition.trim()}`;
            try {
              tableCheck = await validateTableExists(
                adapter,
                candidateFromPartition,
              );
              input.table = candidateFromPartition;
              input.partitionBy = undefined;
            } catch {
              const candidateFromOrder = `${cleanSchemaCandidate}.${input.orderBy.trim()}`;
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  candidateFromOrder,
                );
                input.table = candidateFromOrder;
                input.orderBy = rawPartition;
                input.partitionBy = undefined;
              } catch {
                const swappedFromPartition = `${unquoteIdentifier(rawPartition.trim())}.${input.table.trim()}`;
                try {
                  tableCheck = await validateTableExists(
                    adapter,
                    swappedFromPartition,
                  );
                  input.table = swappedFromPartition;
                  input.partitionBy = undefined;
                } catch {
                  const swappedFromOrder = `${unquoteIdentifier(input.orderBy.trim())}.${input.table.trim()}`;
                  try {
                    tableCheck = await validateTableExists(
                      adapter,
                      swappedFromOrder,
                    );
                    input.table = swappedFromOrder;
                    input.orderBy = rawPartition;
                    input.partitionBy = undefined;
                  } catch {
                    throw err;
                  }
                }
              }
            }
          } else if (
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
            input.orderBy.includes(".")
          ) {
            const splitOrder = splitDottedTableColumn(input.orderBy);
            if (splitOrder !== null) {
              const candidateFromOrderSplit = `${cleanSchemaCandidate}.${splitOrder.table}`;
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  candidateFromOrderSplit,
                );
                input.table = candidateFromOrderSplit;
                input.orderBy = splitOrder.column;
              } catch {
                const swappedFromOrderSplit = `${unquoteIdentifier(splitOrder.table)}.${input.table.trim()}`;
                try {
                  tableCheck = await validateTableExists(
                    adapter,
                    swappedFromOrderSplit,
                  );
                  input.table = swappedFromOrderSplit;
                  input.orderBy = splitOrder.column;
                } catch {
                  throw err;
                }
              }
            } else {
              throw err;
            }
          } else {
            throw err;
          }
        }

        let orderByExpr: string;
        try {
          orderByExpr = await sanitizeOrderByExpr(
            input.orderBy,
            tableCheck.table,
            adapter,
            input.table,
          );
        } catch (orderErr: unknown) {
          if (
            !input.table.includes(".") &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const rawPart = input.partitionBy;
            const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
            const cleanTableSchema = unquoteIdentifier(input.table.trim());
            const swappedFromOrder = `${cleanOrderSchema}.${input.table.trim()}`;
            const candidateFromOrder = `${cleanTableSchema}.${input.orderBy.trim()}`;
            let resolvedCandidate: string | undefined;
            if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOrderSchema)) {
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  swappedFromOrder,
                );
                resolvedCandidate = swappedFromOrder;
              } catch {
                // ignore
              }
            }
            if (
              resolvedCandidate === undefined &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTableSchema)
            ) {
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  candidateFromOrder,
                );
                resolvedCandidate = candidateFromOrder;
              } catch {
                // ignore
              }
            }
            if (resolvedCandidate !== undefined) {
              input.table = resolvedCandidate;
              input.orderBy = rawPart;
              input.partitionBy = undefined;
              orderByExpr = await sanitizeOrderByExpr(
                input.orderBy,
                tableCheck.table,
                adapter,
                input.table,
              );
            } else {
              throw orderErr;
            }
          } else {
            throw orderErr;
          }
        }

        let partitionExpr = "";
        if (input.partitionBy) {
          try {
            partitionExpr = await sanitizePartitionBy(
              input.partitionBy,
              tableCheck.table,
              adapter,
              input.table,
            );
          } catch (partErr: unknown) {
            const cleanPartSchema = unquoteIdentifier(input.partitionBy.trim());
            if (
              !input.table.includes(".") &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanPartSchema)
            ) {
              const swappedFromPartition = `${cleanPartSchema}.${input.table.trim()}`;
              try {
                tableCheck = await validateTableExists(
                  adapter,
                  swappedFromPartition,
                );
                input.table = swappedFromPartition;
                input.partitionBy = undefined;
                orderByExpr = await sanitizeOrderByExpr(
                  input.orderBy,
                  tableCheck.table,
                  adapter,
                  input.table,
                );
                partitionExpr = "";
              } catch {
                throw partErr;
              }
            } else {
              throw partErr;
            }
          }
        }

        const table = formatStatTable(input.table, tableCheck);
        const partitionSql = partitionExpr ? `PARTITION BY ${partitionExpr}` : "";
        const overClause = `OVER (${partitionSql ? partitionSql + " " : ""}ORDER BY ${orderByExpr})`;

        const { columnList, hint, projectedColumns } = await getWindowColumnList(
          adapter,
          input.table,
          input.selectColumns,
          tableCheck.table,
          undefined,
          tableCheck.schema,
        );

        const internalAlias = pickSafeWindowAlias(
          "_mcp_ntile_",
          projectedColumns,
        );
        const qInternalAlias = quoteSingleIdentifier(internalAlias);
        let sql = `SELECT ${columnList}, NTILE(${input.buckets}) ${overClause} as ${qInternalAlias} FROM ${table}`;
        const { whereSql, whereParams } = await buildStatWhereClause(
          adapter,
          input.table,
          tableCheck.table,
          input,
        );
        if (whereSql !== "") {
          sql += ` WHERE ${whereSql}`;
          queryParams.push(...whereParams);
        }
        const outerOrderBy = partitionExpr
          ? `ORDER BY ${partitionExpr}, ${orderByExpr}`
          : `ORDER BY ${orderByExpr}`;
        sql += ` ${outerOrderBy}`;
        if (input.limit) sql += ` LIMIT ${input.limit}`;
        if (input.offset !== undefined && input.offset > 0) sql += ` OFFSET ${input.offset}`;

        const uniqueProjectedCols = [
          ...new Set(
            (projectedColumns ?? []).filter(
              (col) => col.toLowerCase() !== "ntile",
            ),
          ),
        ];
        const finalSql =
          (projectedColumns ?? []).length > 0
            ? `SELECT ${uniqueProjectedCols
                .map((col) => {
                  const qc = quoteSingleIdentifier(col);
                  return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
                })
                .concat([`${qInternalAlias} AS "ntile"`])
                .join(", ")} FROM (${sql})`
            : sql.replace(`as ${qInternalAlias}`, "as ntile");

        const result = await adapter.executeReadQuery(finalSql, queryParams);
        return { success: true, buckets: input.buckets, rowCount: result.rows?.length ?? 0, rows: result.rows?.map(row => { const formatted: Record<string, unknown> = {}; for (const k in row) { formatted[k] = formatCellValue(row[k]); } return formatted; }) ?? [], ...(hint ? { hint } : {}) };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
