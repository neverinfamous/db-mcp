/**
 * JSON Security Scan Tool
 *
 * Scans JSON column data for security issues: PII/sensitive keys,
 * SQL injection patterns, and XSS patterns. Ported from postgres-mcp's
 * pg_jsonb_security_scan with JS-side scanning to work within SQLite's
 * function set (SQLite lacks jsonb_each_text and POSIX regex operators).
 */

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
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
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
import {
  scanSecurityRowsInBatches,
  type SecurityIssueRecord,
} from "./security-helpers.js";

async function parseJsonSecurityParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<JsonSecurityScanInput> {
  if (!isCodeMode) {
    return JsonSecurityScanValidationSchema.parse(params);
  }
  if (
    typeof params === "object" &&
    params !== null &&
    hasForbiddenCoreOwnKeys(params)
  ) {
    return JsonSecurityScanCodeModeValidationSchema.parse(
      INVALID_JSON_CORE_INPUT,
    );
  }
  const unwrapped = unwrapCleanJsonTupleOrMap(
    params,
    "securityScan",
    unwrapJsonTupleOrMapParams,
  );
  if (typeof unwrapped === "symbol") {
    return JsonSecurityScanCodeModeValidationSchema.parse(unwrapped);
  }
  const pre = prepareJsonSecurityScanForShift(unwrapped, true);
  if (typeof pre === "symbol") {
    return JsonSecurityScanCodeModeValidationSchema.parse(pre);
  }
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
  return JsonSecurityScanCodeModeValidationSchema.parse(dotted);
}

async function resolveSecurityValidExpr(
  adapter: SqliteAdapter,
  column: string,
): Promise<string> {
  const health =
    typeof adapter.getHealth === "function"
      ? await adapter.getHealth()
      : { version: "3.46.0" };
  const version = health.version || "0.0.0";
  const match = /^(\d+)\.(\d+)/.exec(version);
  if (match) {
    const major = parseInt(match[1] || "0", 10);
    const minor = parseInt(match[2] || "0", 10);
    if (major > 3 || (major === 3 && minor >= 45)) {
      return `typeof(${column}) IN ('text', 'blob') AND COALESCE(json_valid(${column}, 9), 0) != 0`;
    }
  }
  return `typeof(${column}) IN ('text', 'blob') AND json_valid(${column}) != 0`;
}

async function handleJsonSecurityScan(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: JsonSecurityScanInput;
  try {
    input = await parseJsonSecurityParams(adapter, params, isCodeMode);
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
    const { safeColumn: column, normalizedConditions } =
      await resolveValidatedColumnAndConditions(
        adapter,
        input.table,
        resolvedTarget,
        input.column,
        input.conditions,
        isCodeMode,
      );

    const isValidExpr = await resolveSecurityValidExpr(adapter, column);
    const queryParams: unknown[] = [];
    let sql = `SELECT CASE WHEN ${isValidExpr} THEN json(${column}) ELSE NULL END as json_data, CASE WHEN ${isValidExpr} THEN 1 ELSE 0 END as is_valid, ${column} as raw_data, typeof(${column}) as raw_type FROM ${resolvedTarget.safeTable}`;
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
    const issues = await scanSecurityRowsInBatches(rows);

    const hasCriticalIssue = issues.some(
      (i) =>
        i.type === "sql_injection_pattern" ||
        i.type === "cmd_injection_pattern" ||
        i.type === "xss_pattern",
    );

    const response: {
      success: boolean;
      scannedRows: number;
      issues?: SecurityIssueRecord[];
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
}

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
    handler: (params: unknown, context: RequestContext) =>
      handleJsonSecurityScan(adapter, params, context),
  };
}
