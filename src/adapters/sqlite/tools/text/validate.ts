import {
  VALID_NORMALIZE_MODES,
  VALID_VALIDATE_PATTERNS,
  resolveTextValidateTableExists,
  resolveTextSchemaTarget,
  validateColumnExists,
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  extractRowId,
  buildRegexSelectSql,
  buildRegexWhereClause,
  formatTextColumnValueExpr,
  truncateSurrogateSafe,
} from "./helpers.js";
import { getSchemaTableHint } from "./search-query.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import type { WhereCondition } from "../../../../utils/where-clause.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { stripAccents, VALIDATION_PATTERNS } from "./formatting.js";
import { executeRegexSafely } from "./regex.js";
import {
  TextNormalizeSchema,
  TextNormalizeValidationSchema,
  TextValidateSchema,
  TextValidateValidationSchema,
  TextNormalizeOutputSchema,
  TextValidateOutputSchema,
} from "../../schemas/text.js";

function pickInternalAlias(
  existingColumns: ReadonlySet<string>,
  preferred: string,
): string {
  let candidate = preferred;
  let suffix = 99;
  while (existingColumns.has(candidate.toLowerCase())) {
    candidate = `${preferred}_${String(suffix++)}`;
  }
  return candidate;
}

async function fetchTargetColumnRows(
  adapter: SqliteAdapter,
  input: Parameters<typeof resolveTextValidateTableExists>[1] & {
    schema?: string | undefined;
    conditions?: WhereCondition[] | undefined;
    whereClause?: string | undefined;
    limit: number;
    offset?: number | undefined;
  },
  preferredAlias: string,
  onBeforeQuery?: () => void,
): Promise<{
  colName: string;
  valueAlias: string;
  existingColumns: Set<string>;
  rawRows: Record<string, unknown>[];
}> {
  // Validate explicit schema (if any) and identifiers, then verify column exists
  const tableCheck = await resolveTextSchemaTarget(
    adapter,
    input.schema,
    () => resolveTextValidateTableExists(adapter, input),
    getSchemaTableHint(input.table, input.schema),
  );
  const resolvedCol = await validateColumnExists(
    adapter,
    input.table,
    input.column,
  );

  const table = formatRegexTable(input.table, tableCheck);
  const existingColumns = await getTableColumnSet(adapter, tableCheck);
  const colName = resolveBareColumnName(
    resolvedCol,
    tableCheck.table,
    existingColumns,
    tableCheck.schema,
  );
  const column =
    !existingColumns.has(colName.toLowerCase()) &&
    ["rowid", "_rowid_", "oid"].includes(colName.toLowerCase())
      ? colName.toLowerCase()
      : quoteSingleIdentifier(colName);

  onBeforeQuery?.();

  const valueAlias = pickInternalAlias(existingColumns, preferredAlias);
  const valExpr = formatTextColumnValueExpr(column, valueAlias);
  let sql = await buildRegexSelectSql(adapter, table, tableCheck, valExpr);
  const queryParams: unknown[] = [];
  if (input.conditions || input.whereClause) {
    const { whereSql, whereParams } = await buildRegexWhereClause(
      adapter,
      input.table,
      table,
      tableCheck.table,
      input,
      existingColumns,
    );
    if (whereSql !== "") {
      sql += ` WHERE ${whereSql}`;
      queryParams.push(...whereParams);
    }
  }
  sql += ` LIMIT ${String(input.limit)}`;
  if (input.offset !== undefined && input.offset > 0) {
    sql += ` OFFSET ${String(input.offset)}`;
  }

  const result = await adapter.executeReadQuery(sql, queryParams);
  return {
    colName,
    valueAlias,
    existingColumns,
    rawRows: result.rows ?? [],
  };
}

/**
 * Normalize text (Unicode normalization or accent stripping)
 */
export function createTextNormalizeTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_text_normalize",
    description:
      "Normalize text using Unicode normalization (NFC, NFD, NFKC, NFKD) or strip accents.",
    group: "text",
    inputSchema: TextNormalizeSchema,
    outputSchema: TextNormalizeOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Text Normalize"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = TextNormalizeValidationSchema.parse(params);

        // Handler-side enum validation (schema uses z.string() to prevent raw MCP -32602)
        const rawMode = input.mode
          ? input.mode
              .trim()
              .replace(/^["'`]|["'`]$/g, "")
              .trim()
              .toLowerCase()
              .replace(/[\s-]+/g, "_")
          : "";
        const inputMode =
          rawMode === "stripaccents" ||
          rawMode === "remove_accents" ||
          rawMode === "removeaccents" ||
          rawMode === "no_accents" ||
          rawMode === "noaccents" ||
          rawMode === "deaccent" ||
          rawMode === "unaccent"
            ? "strip_accents"
            : rawMode;
        if (
          !inputMode ||
          !VALID_NORMALIZE_MODES.includes(
            inputMode as (typeof VALID_NORMALIZE_MODES)[number],
          )
        ) {
          throw new ValidationError(
            `Invalid mode '${input.mode ?? ""}'. Must be one of: ${VALID_NORMALIZE_MODES.join(", ")}`,
          );
        }
        const normalizedMode =
          inputMode === "accents" ? "strip_accents" : inputMode;

        const {
          colName,
          valueAlias: normAlias,
          rawRows,
        } = await fetchTargetColumnRows(adapter, input, "__mcp_norm_value__");
        const n = rawRows.length;
        const rows: {
          rowid: number | string;
          original?: string | null;
          normalized: string | null;
          matches: boolean;
        }[] = [];
        for (let i = 0; i < n; i++) {
          const row = rawRows[i];
          if (row) {
            const rowid = extractRowId(row, i);
            const rawOriginal =
              row[normAlias] !== undefined ? row[normAlias] : row[colName];
            if (rawOriginal === null || rawOriginal === undefined) {
              rows.push({
                rowid,
                normalized: null,
                matches: true,
              });
              continue;
            }
            let original: string;
            if (typeof rawOriginal === "string") {
              original = truncateSurrogateSafe(rawOriginal, 500000);
            } else if (rawOriginal instanceof Uint8Array) {
              const slice =
                rawOriginal.length > 300000
                  ? rawOriginal.subarray(0, 300000)
                  : rawOriginal;
              original = new TextDecoder().decode(slice);
            } else if (typeof rawOriginal === "object") {
              try {
                original = JSON.stringify(
                  rawOriginal,
                  (_: string, v: unknown): unknown =>
                    typeof v === "bigint" ? v.toString() : v,
                );
              } catch {
                original = "[unserializable]";
              }
            } else {
              original =
                typeof rawOriginal === "number" ||
                typeof rawOriginal === "boolean"
                  ? String(rawOriginal)
                  : typeof rawOriginal === "bigint"
                    ? rawOriginal.toString()
                    : "";
            }
            let normalized: string;

            if (normalizedMode === "strip_accents") {
              normalized = stripAccents(original);
            } else {
              normalized = original.normalize(
                normalizedMode.toUpperCase() as "NFC" | "NFD" | "NFKC" | "NFKD",
              );
            }
            const matches = original === normalized;

            const displayOriginal = truncateSurrogateSafe(
              original,
              100,
              "...",
            );
            const displayNormalized = truncateSurrogateSafe(
              normalized,
              100,
              "...",
            );

            rows.push({
              rowid,
              ...(matches ? {} : { original: displayOriginal }),
              normalized: displayNormalized,
              matches,
            });
          }
        }

        return {
          success: true,
          rowCount: rows.length,
          rows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Validate text against common patterns
 */
export function createTextValidateTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_text_validate",
    description:
      "Validate text values against patterns: email, phone, URL, UUID, IPv4, or custom regex.",
    group: "text",
    inputSchema: TextValidateSchema,
    outputSchema: TextValidateOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Text Validate"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = TextValidateValidationSchema.parse(params);

        // Handler-side enum validation (schema uses z.string() to prevent raw MCP -32602)
        const rawPattern = input.pattern
          ? input.pattern
              .trim()
              .replace(/^["'`]|["'`]$/g, "")
              .trim()
              .toLowerCase()
              .replace(/[\s-]+/g, "_")
          : "";
        const inputPattern =
          rawPattern === "e_mail" || rawPattern === "mail"
            ? "email"
            : rawPattern === "phone_number" ||
                rawPattern === "phonenumber" ||
                rawPattern === "tel" ||
                rawPattern === "telephone"
              ? "phone"
              : rawPattern === "uri"
                ? "url"
                : rawPattern === "guid"
                  ? "uuid"
                  : rawPattern === "ip" ||
                      rawPattern === "ip_address" ||
                      rawPattern === "ipv4_address"
                    ? "ipv4"
                    : rawPattern === "regex" || rawPattern === "regexp"
                      ? "custom"
                      : rawPattern;
        if (
          !inputPattern ||
          !VALID_VALIDATE_PATTERNS.includes(
            inputPattern as (typeof VALID_VALIDATE_PATTERNS)[number],
          )
        ) {
          throw new ValidationError(
            `Invalid pattern '${input.pattern ?? ""}'. Must be one of: ${VALID_VALIDATE_PATTERNS.join(", ")}`,
          );
        }

        let patternStr = "";
        let flagsStr = "";
        const resolvePattern = (): void => {
          if (inputPattern === "custom") {
            if (!input.customPattern) {
              throw new ValidationError(
                "customPattern is required when pattern='custom'",
                "VALIDATION_ERROR",
                { details: { parameter: "customPattern" } },
              );
            }
            const normalizedPattern = input.customPattern;
            flagsStr = input.customFlags ?? "";
            executeRegexSafely(normalizedPattern, [], "match", 0, 1, flagsStr);
            patternStr = normalizedPattern;
          } else {
            const foundPattern = VALIDATION_PATTERNS[inputPattern];
            if (!foundPattern) {
              throw new ValidationError(`Unknown pattern: ${input.pattern}`);
            }
            patternStr = foundPattern.source;
            flagsStr = foundPattern.flags;
          }
        };

        const { colName, valueAlias: valAlias, existingColumns, rawRows } =
          await fetchTargetColumnRows(
            adapter,
            input,
            "__mcp_val_value__",
            resolvePattern,
          );

        const values = rawRows.map((row) => {
          const rawValue =
            row[valAlias] !== undefined ? row[valAlias] : row[colName];
          let value: string | null;
          if (rawValue === null || rawValue === undefined) {
            value = null;
          } else if (typeof rawValue === "string") {
            value = truncateSurrogateSafe(rawValue, 500000);
          } else if (rawValue instanceof Uint8Array) {
            const slice =
              rawValue.length > 300000
                ? rawValue.subarray(0, 300000)
                : rawValue;
            value = new TextDecoder().decode(slice);
          } else if (typeof rawValue === "object") {
            try {
              value = JSON.stringify(
                rawValue,
                (_: string, v: unknown): unknown =>
                  typeof v === "bigint" ? v.toString() : v,
                2,
              );
            } catch {
              value = "[unserializable]";
            }
          } else {
            value =
              typeof rawValue === "number" || typeof rawValue === "boolean"
                ? String(rawValue)
                : typeof rawValue === "bigint"
                  ? rawValue.toString()
                  : "";
          }
          // Do not truncate the string to 100 chars here, so regex validation runs on the full value
          return value;
        });

        const matchResultsRaw = executeRegexSafely(
          patternStr,
          values,
          "match",
          0,
          values.length,
          flagsStr,
        );
        const matchResults = matchResultsRaw.map((x) => x === true);

        const invalidRows: { value: string | null; rowid?: number | string }[] =
          [];
        let validCount = 0;

        for (let i = 0; i < rawRows.length; i++) {
          const row = rawRows[i];
          if (!row) continue;
          const value = values[i];
          if (value === undefined) continue;

          const displayValue =
            value === null
              ? null
              : truncateSurrogateSafe(value, 100, "...");

          if (matchResults[i]) {
            validCount++;
          } else {
            const syntheticRowidKey = existingColumns.has("__mcp_rowid__")
              ? "__mcp_internal_rowid_99__"
              : "__mcp_rowid__";
            const hasRowid =
              row[syntheticRowidKey] !== undefined ||
              (!existingColumns.has("__mcp_rowid__") &&
                row["__rowid"] !== undefined);
            if (hasRowid) {
              invalidRows.push({
                value: displayValue,
                rowid: extractRowId(row, i),
              });
            } else {
              invalidRows.push({ value: displayValue });
            }
          }
        }

        const totalInvalid = invalidRows.length;
        const maxInvalid = input.maxInvalid;
        const truncated = totalInvalid > maxInvalid;

        return {
          success: true,
          totalRows: rawRows.length,
          validCount,
          invalidCount: totalInvalid,
          invalidRows: truncated
            ? invalidRows.slice(0, maxInvalid)
            : invalidRows,
          ...(truncated ? { truncated: true } : {}),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
