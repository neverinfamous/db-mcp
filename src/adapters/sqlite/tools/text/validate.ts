import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  VALID_NORMALIZE_MODES,
  VALID_VALIDATE_PATTERNS,
  validateTableExists,
  validateColumnExists,
} from "./helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, unquoteIdentifier, parseTableReference } from "../../../../utils/identifiers.js";
import {
  formatHandlerError,
  isDbMcpError,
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
        const input = TextNormalizeSchema.parse(params);

        // Handler-side enum validation (schema uses z.string() to prevent raw MCP -32602)
        const inputMode = input.mode?.toLowerCase() ?? "";
        if (
          !VALID_NORMALIZE_MODES.includes(
            inputMode as (typeof VALID_NORMALIZE_MODES)[number],
          )
        ) {
          throw new ValidationError(
            `Invalid mode '${input.mode ?? ""}'. Must be one of: ${VALID_NORMALIZE_MODES.join(", ")}`,
          );
        }
        const normalizedMode = inputMode === "accents" ? "strip_accents" : inputMode;

        // Validate and quote identifiers, then verify column exists
        const tableCheck = await validateTableExists(adapter, input.table);
        await validateColumnExists(adapter, input.table, input.column);

        const table = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table);

        const colParsed = parseTableReference(input.column);
        const colName = colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
          ? colParsed.table
          : unquoteIdentifier(input.column);
        const column = quoteSingleIdentifier(colName);

        const valExpr = `CASE WHEN json_valid(${column}, 9) THEN json(${column}) ELSE ${column} END`;
        let sql = `SELECT rowid as id, ${valExpr} as value FROM ${table}`;
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        sql += ` LIMIT ${input.limit}`;
        if (input.offset !== undefined) {
          sql += ` OFFSET ${input.offset}`;
        }

        let result;
        try {
          result = await adapter.executeReadQuery(sql, queryParams);
        } catch (error: unknown) {
          let isRowidError = false;
          if (error instanceof Error && (error.message.includes("no such column: rowid") || error.message.includes("Column 'rowid' not found"))) {
            isRowidError = true;
          } else if (isDbMcpError(error) && error.code === "COLUMN_NOT_FOUND" && error.details !== undefined && error.details !== null && "resourceName" in error.details && error.details["resourceName"] === "rowid") {
            isRowidError = true;
          }
          if (isRowidError) {
            const pragmaQuery = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
              ? `PRAGMA ${quoteSingleIdentifier(tableCheck.schema)}.table_info(${quoteSingleIdentifier(tableCheck.table)})`
              : `PRAGMA table_info(${quoteSingleIdentifier(tableCheck.table)})`;
            const tableInfo = await adapter.executeReadQuery(pragmaQuery);
            const pkCols = tableInfo.rows?.filter(r => "pk" in r && Number(r["pk"]) > 0).sort((a, b) => Number(a["pk"]) - Number(b["pk"])) ?? [];
            let fallbackSql;
            if (pkCols.length > 0) {
              const pkExpr = pkCols.length === 1 
                ? quoteSingleIdentifier(typeof pkCols[0]?.["name"] === "string" ? pkCols[0]["name"] : "")
                : `json_array(${pkCols.map(c => `quote(${quoteSingleIdentifier(typeof c["name"] === "string" ? c["name"] : "")})`).join(", ")})`;
              fallbackSql = sql.replace("rowid as id, ", `${pkExpr} as id, `).replace("rowid as __rowid, ", `${pkExpr} as __rowid, `);
            } else {
              fallbackSql = sql.replace("rowid as id, ", "").replace("rowid as __rowid, ", "");
            }
            result = await adapter.executeReadQuery(fallbackSql, queryParams);
          } else {
            throw error;
          }
        }

        const rawRows = result.rows ?? [];
        const n = rawRows.length;
        const rows: { rowid: number | string; original?: string | null; normalized: string | null; matches: boolean }[] = [];
        for (let i = 0; i < n; i++) {
          const row = rawRows[i];
          if (row) {
            const rawRowid = row["id"];
            const rowid =
              typeof rawRowid === "number"
                ? rawRowid
                : typeof rawRowid === "bigint"
                  ? (rawRowid > BigInt(Number.MAX_SAFE_INTEGER) || rawRowid < BigInt(Number.MIN_SAFE_INTEGER) ? rawRowid.toString() : Number(rawRowid))
                  : typeof rawRowid === "string"
                    ? rawRowid
                    : i;
            const rawOriginal = row["value"];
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
              original = rawOriginal;
            } else if (rawOriginal instanceof Uint8Array) {
              const slice = rawOriginal.length > 300000 ? rawOriginal.subarray(0, 300000) : rawOriginal;
              original = new TextDecoder().decode(slice);
            } else if (typeof rawOriginal === "object") {
              try {
                original = JSON.stringify(rawOriginal, (_: string, v: unknown): unknown =>
                  typeof v === "bigint" ? v.toString() : v
                );
              } catch {
                original = "[unserializable]";
              }
            } else {
              original = typeof rawOriginal === "string" ? rawOriginal : (typeof rawOriginal === "number" || typeof rawOriginal === "boolean") ? String(rawOriginal) : (typeof rawOriginal === "bigint" ? rawOriginal.toString() : "");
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
            
            const displayOriginal = original.length > 100 ? original.substring(0, 100) + "..." : original;
            const displayNormalized = normalized.length > 100 ? normalized.substring(0, 100) + "..." : normalized;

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
        const input = TextValidateSchema.parse(params);
        const queryParams: unknown[] = [];

        // Handler-side enum validation (schema uses z.string() to prevent raw MCP -32602)
        const inputPattern = input.pattern ? input.pattern.trim().toLowerCase() : "";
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
        await validateColumnExists(adapter, input.table, input.column);

        const table = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table);

        const colParsed = parseTableReference(input.column);
        const colName = colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
          ? colParsed.table
          : unquoteIdentifier(input.column);
        const column = quoteSingleIdentifier(colName);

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

        const valExpr = `CASE WHEN json_valid(${column}, 9) THEN json(${column}) ELSE ${column} END`;
        let sql = `SELECT rowid as id, ${valExpr} as value FROM ${table}`;
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        sql += ` LIMIT ${input.limit}`;
        if (input.offset !== undefined) {
          sql += ` OFFSET ${input.offset}`;
        }

        let result;
        try {
          result = await adapter.executeReadQuery(sql, queryParams);
        } catch (error: unknown) {
          let isRowidError = false;
          if (error instanceof Error && (error.message.includes("no such column: rowid") || error.message.includes("Column 'rowid' not found"))) {
            isRowidError = true;
          } else if (isDbMcpError(error) && error.code === "COLUMN_NOT_FOUND" && error.details !== undefined && error.details !== null && "resourceName" in error.details && error.details["resourceName"] === "rowid") {
            isRowidError = true;
          }
          if (isRowidError) {
            const pragmaQuery = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
              ? `PRAGMA ${quoteSingleIdentifier(tableCheck.schema)}.table_info(${quoteSingleIdentifier(tableCheck.table)})`
              : `PRAGMA table_info(${quoteSingleIdentifier(tableCheck.table)})`;
            const tableInfo = await adapter.executeReadQuery(pragmaQuery);
            const pkCols = tableInfo.rows?.filter(r => "pk" in r && Number(r["pk"]) > 0).sort((a, b) => Number(a["pk"]) - Number(b["pk"])) ?? [];
            let fallbackSql;
            if (pkCols.length > 0) {
              const pkExpr = pkCols.length === 1 
                ? quoteSingleIdentifier(typeof pkCols[0]?.["name"] === "string" ? pkCols[0]["name"] : "")
                : `json_array(${pkCols.map(c => `quote(${quoteSingleIdentifier(typeof c["name"] === "string" ? c["name"] : "")})`).join(", ")})`;
              fallbackSql = sql.replace("rowid as id, ", `${pkExpr} as id, `).replace("rowid as __rowid, ", `${pkExpr} as __rowid, `);
            } else {
              fallbackSql = sql.replace("rowid as id, ", "").replace("rowid as __rowid, ", "");
            }
            result = await adapter.executeReadQuery(fallbackSql, queryParams);
          } else {
            throw error;
          }
        }
        const rawRows = result.rows ?? [];

        const values = rawRows.map(row => {
          const rawValue = row["value"];
          let value: string | null;
          if (rawValue === null || rawValue === undefined) {
            value = null;
          } else if (typeof rawValue === "string") {
            value = rawValue;
          } else if (rawValue instanceof Uint8Array) {
            const slice = rawValue.length > 300000 ? rawValue.subarray(0, 300000) : rawValue;
            value = new TextDecoder().decode(slice);
          } else if (typeof rawValue === "object") {
            try {
              value = JSON.stringify(rawValue, (_: string, v: unknown): unknown =>
                typeof v === "bigint" ? v.toString() : v, 2
              );
            } catch {
              value = "[unserializable]";
            }
          } else {
            value = typeof rawValue === "string" ? rawValue : (typeof rawValue === "number" || typeof rawValue === "boolean") ? String(rawValue) : (typeof rawValue === "bigint" ? rawValue.toString() : "");
          }
          // Do not truncate the string here, so regex validation runs on the full value
          return value;
        });

        const matchResultsRaw = executeRegexSafely(patternStr, values, "match", 0, values.length, flagsStr);
        const matchResults = matchResultsRaw.map(x => x === true);

        const invalidRows: { value: string | null; rowid?: number | string }[] = [];
        let validCount = 0;

        for (let i = 0; i < rawRows.length; i++) {
          const row = rawRows[i];
          if (!row) continue;
          const value = values[i];
          if (value === undefined) continue;
          
          const displayValue =
            value === null
              ? null
              : value.length > 100
                ? value.slice(0, 100) + "..."
                : value;
                
          if (matchResults[i]) {
            validCount++;
          } else {
            const rowid = row["id"];
            if (typeof rowid === "number") {
              invalidRows.push({ value: displayValue, rowid });
            } else if (typeof rowid === "bigint") {
              invalidRows.push({ value: displayValue, rowid: (rowid > BigInt(Number.MAX_SAFE_INTEGER) || rowid < BigInt(Number.MIN_SAFE_INTEGER) ? rowid.toString() : Number(rowid)) });
            } else if (typeof rowid === "string") {
              invalidRows.push({ value: displayValue, rowid });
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
