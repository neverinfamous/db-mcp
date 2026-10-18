import {
  VALID_NORMALIZE_MODES,
  VALID_VALIDATE_PATTERNS,
  validateTableExists,
  validateColumnExists,
  preprocessNormalizeParams,
  preprocessValidateParams,
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  extractRowId,
  buildRegexSelectSql,
  buildRegexWhereClause,
} from "./helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { stripAccents, VALIDATION_PATTERNS } from "./formatting.js";
import { executeRegexSafely } from "./regex.js";
import { TextNormalizeSchema, TextValidateSchema } from "../../schemas/text.js";
import {
  TextNormalizeOutputSchema,
  TextValidateOutputSchema,
} from "../../schemas/text.js";

/**
 * Truncate a string without splitting a UTF-16 surrogate pair at the boundary.
 */
function truncateSurrogateSafe(
  str: string,
  maxLen: number,
  suffix = "",
): string {
  if (str.length <= maxLen) return str;
  const lastCode = str.charCodeAt(maxLen - 1);
  const end =
    lastCode >= 0xd800 && lastCode <= 0xdbff ? maxLen - 1 : maxLen;
  return str.slice(0, end) + suffix;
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
      const queryParams: unknown[] = [];
      try {
        const input = TextNormalizeSchema.parse(
          preprocessNormalizeParams(params),
        );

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

        // Validate and quote identifiers, then verify column exists
        const tableCheck = await validateTableExists(adapter, input.table);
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
        );
        const column =
          !existingColumns.has(colName.toLowerCase()) &&
          ["rowid", "_rowid_", "oid"].includes(colName.toLowerCase())
            ? colName.toLowerCase()
            : quoteSingleIdentifier(colName);

        const valExpr = `CASE WHEN typeof(${column}) = 'blob' AND COALESCE(json_valid(${column}, 8), 0) = 1 THEN json(${column}) WHEN typeof(${column}) = 'integer' AND (${column} > 9007199254740991 OR ${column} < -9007199254740991) THEN CAST(${column} AS TEXT) ELSE ${column} END AS __mcp_norm_value__`;
        let sql = await buildRegexSelectSql(
          adapter,
          table,
          tableCheck,
          valExpr,
        );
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

        const rawRows = result.rows ?? [];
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
              row["__mcp_norm_value__"] !== undefined
                ? row["__mcp_norm_value__"]
                : row[colName];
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
        const input = TextValidateSchema.parse(
          preprocessValidateParams(params),
        );
        const queryParams: unknown[] = [];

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

        // Validate and quote identifiers, then verify column exists
        const tableCheck = await validateTableExists(adapter, input.table);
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
        );
        const column =
          !existingColumns.has(colName.toLowerCase()) &&
          ["rowid", "_rowid_", "oid"].includes(colName.toLowerCase())
            ? colName.toLowerCase()
            : quoteSingleIdentifier(colName);

        // Get validation pattern
        let patternStr: string;
        let flagsStr = "";
        if (inputPattern === "custom") {
          if (!input.customPattern) {
            throw new ValidationError(
              "customPattern is required when pattern='custom'",
              "VALIDATION_ERROR",
              { details: { parameter: "customPattern" } },
            );
          }
          // Custom pattern is passed directly; user is expected to handle JSON escaping correctly
          const normalizedPattern = input.customPattern;
          flagsStr = input.customFlags ?? "";
          try {
            new RegExp(normalizedPattern, flagsStr);
          } catch {
            throw new ValidationError(
              `Invalid regex pattern or flags: ${input.customPattern} (flags: ${flagsStr})`,
            );
          }
          patternStr = normalizedPattern;
        } else {
          const foundPattern = VALIDATION_PATTERNS[inputPattern];
          if (!foundPattern) {
            throw new ValidationError(`Unknown pattern: ${input.pattern}`);
          }
          patternStr = foundPattern.source;
          flagsStr = foundPattern.flags;
        }

        const valExpr = `CASE WHEN typeof(${column}) = 'blob' AND COALESCE(json_valid(${column}, 8), 0) = 1 THEN json(${column}) WHEN typeof(${column}) = 'integer' AND (${column} > 9007199254740991 OR ${column} < -9007199254740991) THEN CAST(${column} AS TEXT) ELSE ${column} END AS __mcp_val_value__`;
        let sql = await buildRegexSelectSql(
          adapter,
          table,
          tableCheck,
          valExpr,
        );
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
        const rawRows = result.rows ?? [];

        const values = rawRows.map((row) => {
          const rawValue =
            row["__mcp_val_value__"] !== undefined
              ? row["__mcp_val_value__"]
              : row[colName];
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
            const hasRowid =
              row["__mcp_rowid__"] !== undefined ||
              row["__rowid"] !== undefined;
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
          totalRows: result.rows?.length ?? 0,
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
