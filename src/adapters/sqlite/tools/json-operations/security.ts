import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";

import {
  INVALID_JSON_CORE_INPUT,
  JsonSecurityScanCodeModeValidationSchema,
  JsonSecurityScanOutputSchema,
  JsonSecurityScanSchema,
  JsonSecurityScanValidationSchema,
  prepareJsonSecurityScanForShift,
  unwrapCleanJsonTupleOrMap,
  type JsonSecurityScanInput,
} from "../../schemas/json.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
/**
 * JSON Security Scan Tool
 *
 * Scans JSON column data for security issues: PII/sensitive keys,
 * SQL injection patterns, and XSS patterns. Ported from postgres-mcp's
 * pg_jsonb_security_scan with JS-side scanning to work within SQLite's
 * function set (SQLite lacks jsonb_each_text and POSIX regex operators).
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  resolveAttachedSchemaPositionalShift,
  resolveDottedTableColumnParam,
  resolveValidatedColumnAndConditions,
  unwrapJsonTupleOrMapParams,
} from "./helpers.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";

// ---------------------------------------------------------------------------
// Detection patterns (ported from postgres-mcp for cross-server parity)
// ---------------------------------------------------------------------------

/**
 * Sensitive key names that may indicate PII or credential storage.
 * Matched case-insensitively against JSON object keys.
 */
const SENSITIVE_KEYS = new Set([
  "password",
  "secret",
  "token",
  "api_key",
  "apikey",
  "auth",
  "credential",
  "ssn",
  "credit_card",
  "cvv",
]);

/**
 * SQL injection patterns — matches common attack vectors in string values.
 * Equivalent to the postgres-mcp `~*` regex, translated to JS RegExp.
 */
const SQL_INJECTION_PATTERN =
  /\bSELECT\s+[\s\S]{1,500}?\bFROM\b|\bINSERT\s+INTO\b|\bUPDATE\s+[\s\S]{1,500}?\bSET\b|\bDELETE\s+FROM\b|\bDROP\s+(?:TABLE|DATABASE|INDEX|VIEW|TRIGGER)\b|\bUNION\s+(?:ALL\s+)?SELECT\b|--\s*$|;\s*(?:SELECT|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|ATTACH|PRAGMA)\b|'\s*OR\s+(?:\d+\s*=\s*\d+|'[^']*'\s*=\s*(?:'[^']*'|'[^']+))/i;

/**
 * XSS patterns — matches common cross-site scripting attack vectors.
 * Equivalent to the postgres-mcp `~*` regex, translated to JS RegExp.
 */
const XSS_PATTERN =
  /<script|javascript:|on(?:click|load|error|mouseover)\s*=|<iframe|<object|<embed|<svg[^>]+on|<img[^>]+onerror/i;

/**
 * Command injection patterns — matches common shell/template injection vectors.
 */
const CMD_INJECTION_PATTERN =
  /\$\{[^}]*\}|(?:;|\|\||&&|\|)\s*(?:cat|ls|rm|wget|curl|sh|bash|nc|whoami|chmod|chown)\b/i;

// ---------------------------------------------------------------------------
// Tool factory
// ---------------------------------------------------------------------------

/**
 * Create the sqlite_json_security_scan tool.
 *
 * Scans a JSON column for sensitive keys, SQL injection patterns, and XSS
 * patterns. Uses JS-side regex scanning on sampled rows (SQLite lacks
 * jsonb_each_text and POSIX regex operators).
 */
export function createJsonSecurityScanTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_security_scan",
    description:
      "Scan a JSON column for security issues (sensitive keys, SQL injection, XSS patterns). Use larger sampleSize for thorough scans.",
    group: "json",
    inputSchema: JsonSecurityScanSchema,
    outputSchema: JsonSecurityScanOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Security Scan"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let input: JsonSecurityScanInput;

      try {
        if (isCodeMode) {
          if (
            typeof params === "object" &&
            params !== null &&
            hasForbiddenCoreOwnKeys(params)
          ) {
            input = JsonSecurityScanCodeModeValidationSchema.parse(
              INVALID_JSON_CORE_INPUT,
            );
          } else {
            const unwrapped = unwrapCleanJsonTupleOrMap(
              params,
              "securityScan",
              unwrapJsonTupleOrMapParams,
            );
            if (typeof unwrapped === "symbol") {
              input = JsonSecurityScanCodeModeValidationSchema.parse(unwrapped);
            } else {
              const pre = prepareJsonSecurityScanForShift(unwrapped, true);
              if (typeof pre === "symbol") {
                input = JsonSecurityScanCodeModeValidationSchema.parse(pre);
              } else {
                const shifted = await resolveAttachedSchemaPositionalShift(
                  adapter,
                  pre,
                  "sampleSize",
                );
                const dotted = await resolveDottedTableColumnParam(
                  adapter,
                  shifted,
                  "sampleSize",
                );
                input = JsonSecurityScanCodeModeValidationSchema.parse(dotted);
              }
            }
          }
        } else {
          input = JsonSecurityScanValidationSchema.parse(params);
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const tableError = await validateConvenienceTableExists(
          adapter,
          input.table,
          isCodeMode,
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
          isCodeMode,
        );
        const table = resolvedTarget.safeTable;
        const { safeColumn: column, normalizedConditions } =
          await resolveValidatedColumnAndConditions(
            adapter,
            input.table,
            resolvedTarget,
            input.column,
            input.conditions,
          );

        // Build query — wrap column with json() to handle both text and JSONB
        // Use strict json_valid(..., 9) so corrupt JSONB blobs do not crash json()
        const health =
          typeof adapter.getHealth === "function"
            ? await adapter.getHealth()
            : { version: "3.46.0" };
        const version = health.version || "0.0.0";
        let isValidExpr = `typeof(${column}) IN ('text', 'blob') AND json_valid(${column}) != 0`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match) {
          const major = parseInt(match[1] || "0", 10);
          const minor = parseInt(match[2] || "0", 10);
          if (major > 3 || (major === 3 && minor >= 45)) {
            isValidExpr = `typeof(${column}) IN ('text', 'blob') AND COALESCE(json_valid(${column}, 9), 0) != 0`;
          }
        }

        const queryParams: unknown[] = [];
        let sql = `SELECT CASE WHEN ${isValidExpr} THEN json(${column}) ELSE NULL END as json_data, CASE WHEN ${isValidExpr} THEN 1 ELSE 0 END as is_valid, ${column} as raw_data, typeof(${column}) as raw_type FROM ${table}`;
        if (normalizedConditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        sql += ` LIMIT ${input.sampleSize}`;

        const result = await adapter.executeReadQuery(sql, queryParams);
        const rows = result.rows ?? [];

        // Accumulate issues per (type, key) pair
        const issueMap = new Map<
          string,
          { type: string; key: string; count: number }
        >();

        for (let i = 0; i < rows.length; i++) {
          // Yield to event loop every 500 rows for large scans
          if (i > 0 && i % 500 === 0) {
            await new Promise((resolve) => setTimeout(resolve, 0));
          }

          const row = rows[i];
          if (!row) continue;

          const jsonData = row["json_data"];
          const isValid = row["is_valid"];
          const rawData = row["raw_data"];
          const rawType = row["raw_type"];

          if (
            isValid === 0 &&
            rawData !== null &&
            rawData !== undefined &&
            (rawType === undefined || rawType === "text" || rawType === "blob")
          ) {
            const mapKey = `malformed_json:_global`;
            const existing = issueMap.get(mapKey);
            if (existing) {
              existing.count++;
            } else {
              issueMap.set(mapKey, {
                type: "malformed_json",
                key: "_global",
                count: 1,
              });
            }
            continue;
          }

          if (jsonData === null || jsonData === undefined) continue;

          let parsed: unknown;
          try {
            parsed =
              typeof jsonData === "string" ? JSON.parse(jsonData) : jsonData;
          } catch (rowError: unknown) {
            const isTooDeep = rowError instanceof Error && rowError.message === "Maximum call stack size exceeded";
            const mapKey = `malformed_json:${isTooDeep ? "_too_deep" : "_parse_error"}`;
            const existing = issueMap.get(mapKey);
            if (existing) {
              existing.count++;
            } else {
              issueMap.set(mapKey, {
                type: "malformed_json",
                key: isTooDeep ? "_too_deep" : "_parse_error",
                count: 1,
              });
            }
            continue;
          }

          const checkString = (
            value: string,
            key: string,
            propKey?: string,
          ): void => {
            // 2. SQL injection pattern detection
            if (
              SQL_INJECTION_PATTERN.test(value) ||
              (propKey !== undefined && SQL_INJECTION_PATTERN.test(propKey))
            ) {
              const mapKey = `sql_injection_pattern:${key}`;
              const existing = issueMap.get(mapKey);
              if (existing) {
                existing.count++;
              } else {
                issueMap.set(mapKey, {
                  type: "sql_injection_pattern",
                  key,
                  count: 1,
                });
              }
            }

            // 3. XSS pattern detection
            if (
              XSS_PATTERN.test(value) ||
              (propKey !== undefined && XSS_PATTERN.test(propKey))
            ) {
              const mapKey = `xss_pattern:${key}`;
              const existing = issueMap.get(mapKey);
              if (existing) {
                existing.count++;
              } else {
                issueMap.set(mapKey, {
                  type: "xss_pattern",
                  key,
                  count: 1,
                });
              }
            }

            // 4. Command injection pattern detection
            if (
              CMD_INJECTION_PATTERN.test(value) ||
              (propKey !== undefined && CMD_INJECTION_PATTERN.test(propKey))
            ) {
              const mapKey = `cmd_injection_pattern:${key}`;
              const existing = issueMap.get(mapKey);
              if (existing) {
                existing.count++;
              } else {
                issueMap.set(mapKey, {
                  type: "cmd_injection_pattern",
                  key,
                  count: 1,
                });
              }
            }
          };

          // Recursive scan function
          const scanObject = (obj: unknown, path: string): void => {
            if (typeof obj === "string") {
              checkString(obj, path);
              return;
            }
            if (typeof obj !== "object" || obj === null) return;
            if (Array.isArray(obj)) {
              for (let i = 0; i < obj.length; i++) {
                const item: unknown = obj[i];
                if (typeof item === "string") {
                  checkString(item, `${path}[${i}]`);
                } else if (typeof item === "object" && item !== null) {
                  scanObject(item, `${path}[${i}]`);
                }
              }
              return;
            }
            if (!isRecord(obj)) return;

            for (const key in obj) {
              if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
              const value = obj[key];
              const currentPath = path === "$" ? `$.${key}` : `${path}.${key}`;

              // 1. Sensitive key detection
              if (SENSITIVE_KEYS.has(key.toLowerCase())) {
                const mapKey = `sensitive_key:${currentPath}`;
                const existing = issueMap.get(mapKey);
                if (existing) {
                  existing.count++;
                } else {
                  issueMap.set(mapKey, {
                    type: "sensitive_key",
                    key: currentPath,
                    count: 1,
                  });
                }
              }

              if (typeof value === "string") {
                checkString(value, currentPath, key);
              } else {
                checkString(key, currentPath);
                if (typeof value === "object" && value !== null) {
                  // Recurse into nested objects and arrays
                  scanObject(value, currentPath);
                }
              }
            }
          };

          // Initiate scan
          try {
            scanObject(parsed, "$");
          } catch (rowError: unknown) {
            const isTooDeep = rowError instanceof Error && rowError.message === "Maximum call stack size exceeded";
            const mapKey = `malformed_json:${isTooDeep ? "_too_deep" : "_scan_error"}`;
            const existing = issueMap.get(mapKey);
            if (existing) {
              existing.count++;
            } else {
              issueMap.set(mapKey, {
                type: "malformed_json",
                key: isTooDeep ? "_too_deep" : "_scan_error",
                count: 1,
              });
            }
          }
        }

        const issues = [...issueMap.values()];

        const hasCriticalIssue = issues.some(
          (i) =>
            i.type === "sql_injection_pattern" ||
            i.type === "cmd_injection_pattern" ||
            i.type === "xss_pattern",
        );

        const response: {
          success: boolean;
          scannedRows: number;
          issues?: { type: string; key: string; count: number }[];
          riskLevel: "low" | "medium" | "high";
        } = {
          success: true,
          scannedRows: rows.length,
          riskLevel:
            issues.length === 0
              ? "low"
              : hasCriticalIssue || issues.length >= 3
                ? "high"
                : "medium",
        };
        if (issues.length > 0) response.issues = issues;

        return response;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
