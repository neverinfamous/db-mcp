import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
/**
 * JSON Diff Tool
 *
 * Compares two JSON paths within the same row to identify differences.
 * Useful for before/after comparisons, schema change tracking, and
 * data validation across nested JSON structures.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  getErrorCode,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  quoteSingleIdentifier,
  validateJsonPath,
} from "../../../../utils/index.js";
import { isJsonbSupported } from "../../json-utils.js";
import { resolveAliases } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  resolveConditionsPolymorphism,
  unwrapSingleStringFields,
  resolveDottedTableColumnParam,
  resolveValidatedColumnAndConditions,
} from "./helpers.js";
import {
  preprocessTableParams,
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";

import {
  JsonDiffSchema,
  JsonDiffOutputSchema,
  splitTopLevelCommaPaths,
} from "../../schemas/json.js";

/** Hard cap to prevent OOM on large tables */
const MAX_LIMIT = 100;

function validateJsonDiffPath(path: string, paramName: string): void {
  validateJsonPath(path, paramName);
  const unquotedPath = path.replace(
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\["(?:[^"\\]|\\.)*"\]|\['(?:[^'\\]|\\.)*'\]/g,
    "",
  );
  if (unquotedPath.includes("[*]")) {
    throw new ValidationError(
      "SQLite json_extract does not support wildcard '[*]' paths. Use sqlite_json_each or specify an array index like $[0].",
      "INVALID_JSON_PATH",
    );
  }
  if (/\[-\d+\]/.test(unquotedPath)) {
    throw new ValidationError(
      "SQLite json_extract does not support negative array indices like $[-1]. Use $[#-1] to index from the end of an array.",
      "INVALID_JSON_PATH",
    );
  }
  if (unquotedPath.includes("[#]")) {
    throw new ValidationError(
      "SQLite json_extract does not support '[#]' append paths. Use $[#-1] to reference the last element of an array.",
      "INVALID_JSON_PATH",
    );
  }
}

function parseNumericTokenForDiff(
  rawSource: string,
  numVal: unknown,
): {
  parsed: unknown;
  compareVal: unknown;
  isCustom: boolean;
} {
  const trimmed = rawSource.trim();
  if (/^-?\d+$/.test(trimmed)) {
    if (typeof numVal === "number" && Number.isSafeInteger(numVal)) {
      const norm = Object.is(numVal, -0) ? 0 : numVal;
      return { parsed: norm, compareVal: norm, isCustom: false };
    }
    try {
      return {
        parsed: trimmed,
        compareVal: BigInt(trimmed),
        isCustom: true,
      };
    } catch {
      return { parsed: trimmed, compareVal: trimmed, isCustom: true };
    }
  }
  if (/^-?\d+\.0+$/.test(trimmed)) {
    if (typeof numVal === "number" && Number.isSafeInteger(numVal)) {
      const norm = Object.is(numVal, -0) ? 0 : numVal;
      return { parsed: norm, compareVal: norm, isCustom: false };
    }
    const intPart = trimmed.slice(0, trimmed.indexOf("."));
    try {
      return {
        parsed: trimmed,
        compareVal: BigInt(intPart),
        isCustom: true,
      };
    } catch {
      return { parsed: trimmed, compareVal: trimmed, isCustom: true };
    }
  }
  const sciMatch = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(trimmed);
  if (sciMatch) {
    const sign = sciMatch[1] ?? "";
    const intDigits = sciMatch[2] ?? "";
    const fracDigits = sciMatch[3] ?? "";
    const exp = sciMatch[4] !== undefined ? Number(sciMatch[4]) : 0;
    const allDigits = intDigits + fracDigits;
    if (/^0+$/.test(allDigits)) {
      return { parsed: 0, compareVal: 0, isCustom: false };
    }
    const decPos = intDigits.length + exp;
    const fracAfterShift =
      decPos >= allDigits.length ? "" : allDigits.slice(Math.max(0, decPos));
    if (
      decPos > 0 &&
      decPos - allDigits.length <= 100 &&
      /^0*$/.test(fracAfterShift)
    ) {
      const rawIntDigits = (
        decPos >= allDigits.length
          ? allDigits + "0".repeat(decPos - allDigits.length)
          : allDigits.slice(0, decPos)
      ).replace(/^0+(?=\d)/, "");
      const exactIntStr =
        (sign === "-" && rawIntDigits !== "0" ? "-" : "") + rawIntDigits;
      if (
        typeof numVal === "number" &&
        Number.isSafeInteger(numVal) &&
        String(numVal) === exactIntStr
      ) {
        const norm = Object.is(numVal, -0) ? 0 : numVal;
        return { parsed: norm, compareVal: norm, isCustom: false };
      }
      try {
        return {
          parsed: trimmed,
          compareVal: BigInt(exactIntStr),
          isCustom: true,
        };
      } catch {
        return { parsed: trimmed, compareVal: trimmed, isCustom: true };
      }
    }
    const firstNonZero = allDigits.search(/[1-9]/);
    const sigDigits = allDigits.slice(firstNonZero).replace(/0+$/, "");
    const sciExp = decPos - firstNonZero - 1;
    const canonicalSig =
      sigDigits.length === 1
        ? sigDigits
        : `${sigDigits[0] ?? ""}.${sigDigits.slice(1)}`;
    const canonicalSci = `${sign}${canonicalSig}e${String(sciExp)}`;
    if (
      typeof numVal !== "number" ||
      !Number.isFinite(numVal) ||
      numVal === 0 ||
      sigDigits.length > 15 ||
      !Number.isSafeInteger(Math.trunc(numVal))
    ) {
      return {
        parsed: trimmed,
        compareVal: { __mcp_raw_num__: canonicalSci },
        isCustom: true,
      };
    }
  } else if (typeof numVal !== "number" || !Number.isFinite(numVal)) {
    const canonical = trimmed
      .toLowerCase()
      .replace(/\.0+e/, "e")
      .replace(/(\.\d*?[1-9])0+e/, "$1e")
      .replace(/e\+/, "e");
    return {
      parsed: trimmed,
      compareVal: { __mcp_raw_num__: canonical },
      isCustom: true,
    };
  }
  const norm = Object.is(numVal, -0) ? 0 : numVal;
  return { parsed: norm, compareVal: norm, isCustom: false };
}

function parseJsonForDiff(str: string): {
  parsed: unknown;
  compareVal: unknown;
} {
  let hasCustomNum = false;
  const compareVal: unknown = JSON.parse(
    str,
    (_key: string, val: unknown, context?: { source?: string }) => {
      if (typeof val === "number" && context?.source !== undefined) {
        const token = parseNumericTokenForDiff(context.source, val);
        if (token.isCustom) {
          hasCustomNum = true;
        }
        return token.compareVal;
      }
      return val;
    },
  );
  const parsed: unknown = hasCustomNum
    ? JSON.parse(
        str,
        (_key: string, val: unknown, context?: { source?: string }) => {
          if (typeof val === "number" && context?.source !== undefined) {
            return parseNumericTokenForDiff(context.source, val).parsed;
          }
          return val;
        },
      )
    : compareVal;
  return { parsed, compareVal };
}

function isDeepEqual(a: unknown, b: unknown): boolean {
  const stack = [{ a, b }];

  while (stack.length > 0) {
    const popped = stack.pop();
    if (!popped) continue;
    const { a: currA, b: currB } = popped;

    if (currA === currB) continue;

    if (typeof currA === "bigint" && typeof currB === "number") {
      if (Number.isInteger(currB) && currA === BigInt(currB)) continue;
      return false;
    }
    if (typeof currA === "number" && typeof currB === "bigint") {
      if (Number.isInteger(currA) && BigInt(currA) === currB) continue;
      return false;
    }

    if (
      typeof currA !== "object" ||
      currA === null ||
      typeof currB !== "object" ||
      currB === null
    ) {
      return false;
    }

    if (Array.isArray(currA)) {
      if (!Array.isArray(currB) || currA.length !== currB.length) return false;
      for (let i = 0; i < currA.length; i++) {
        stack.push({ a: currA[i], b: currB[i] });
      }
      continue;
    }

    if (Array.isArray(currB)) return false;

    const entriesA: [string, unknown][] = Object.entries(currA);
    const entriesB: [string, unknown][] = Object.entries(currB);

    if (entriesA.length !== entriesB.length) return false;

    const mapB = new Map(entriesB);
    for (const [key, valueA] of entriesA) {
      if (!mapB.has(key)) return false;
      stack.push({ a: valueA, b: mapB.get(key) });
    }
  }

  return true;
}

export function createJsonDiffTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_diff",
    description:
      "Compare two JSON paths within the same row to find differences. Returns each row's values at both paths and whether they are identical. Useful for before/after comparisons in JSON columns.",
    group: "json",
    inputSchema: JsonDiffSchema,
    outputSchema: JsonDiffOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Diff"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        let aliasedParams = preprocessTableParams(
          resolveConditionsPolymorphism(
            resolveAliases(params, {
              tableName: "table",
              name: "table",
              tbl: "table",
              columnName: "column",
              col: "column",
              jsonColumn: "column",
              dataColumn: "column",
              field: "column",
              firstPath: "path1",
              leftPath: "path1",
              sourcePath: "path1",
              fromPath: "path1",
              pathA: "path1",
              p1: "path1",
              secondPath: "path2",
              rightPath: "path2",
              targetPath: "path2",
              toPath: "path2",
              pathB: "path2",
              p2: "path2",
              path: "paths",
              jsonPath: "paths",
              jsonPaths: "paths",
              comparePaths: "paths",
              condition: "conditions",
              filter: "conditions",
              where: "whereClause",
              diffOnly: "onlyDifferences",
              differencesOnly: "onlyDifferences",
              maxRows: "limit",
              maxResults: "limit",
              topK: "limit",
              skip: "offset",
              pageOffset: "offset",
            }),
          ),
        );
        aliasedParams = await resolveDottedTableColumnParam(
          adapter,
          unwrapSingleStringFields(aliasedParams, [
            "table",
            "column",
            "path1",
            "path2",
          ]),
        );
        if (isRecord(aliasedParams)) {
          const nextParams: Record<string, unknown> = { ...aliasedParams };
          if (
            nextParams["path1"] === undefined &&
            nextParams["path2"] === undefined &&
            nextParams["paths"] !== undefined
          ) {
            let pathsVal: unknown = nextParams["paths"];
            if (
              pathsVal instanceof Set ||
              Object.prototype.toString.call(pathsVal) === "[object Set]"
            ) {
              pathsVal = Array.from(pathsVal as Iterable<unknown>);
            }
            if (typeof pathsVal === "string") {
              const trimmed = pathsVal.trim();
              if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
                try {
                  pathsVal = JSON.parse(trimmed) as unknown;
                } catch {
                  // fall through
                }
              } else if (trimmed.includes(",")) {
                pathsVal = splitTopLevelCommaPaths(trimmed).filter(
                  (s) => s.length > 0,
                );
              }
            }
            if (Array.isArray(pathsVal) && pathsVal.length === 2) {
              nextParams["path1"] = pathsVal[0];
              nextParams["path2"] = pathsVal[1];
            }
          }
          aliasedParams = preprocessTableParams(
            unwrapSingleStringFields(nextParams, [
              "table",
              "column",
              "path1",
              "path2",
            ]),
          );
        }

        const input = JsonDiffSchema.parse(aliasedParams);

        // Enforce hard cap on limit
        const effectiveLimit = Math.min(input.limit, MAX_LIMIT);
        if (effectiveLimit < 1) {
          throw new ValidationError("limit must be at least 1");
        }

        validateJsonDiffPath(input.path1, "path1");
        validateJsonDiffPath(input.path2, "path2");

        const tableError = await validateConvenienceTableExists(
          adapter,
          input.table,
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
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

        const isValidExpr = isJsonbSupported()
          ? `COALESCE(json_valid(${column}, 9), 0) != 0`
          : `COALESCE(json_valid(${column}), 0) = 1`;

        // Build query comparing two JSON paths within each row
        // Do NOT silently filter out malformed JSON. Return 'invalid' type so we can throw an error.
        const safeExtract1 = `CASE WHEN (${isValidExpr} OR ${column} IS NULL) THEN json_extract(${column}, ?) ELSE NULL END`;
        const safeExtract2 = `CASE WHEN (${isValidExpr} OR ${column} IS NULL) THEN json_extract(${column}, ?) ELSE NULL END`;
        const safeType1 = `CASE WHEN ${column} IS NULL THEN NULL WHEN NOT (${isValidExpr}) THEN 'invalid' ELSE json_type(${column}, ?) END`;
        const safeType2 = `CASE WHEN ${column} IS NULL THEN NULL WHEN NOT (${isValidExpr}) THEN 'invalid' ELSE json_type(${column}, ?) END`;
        const safeIntText1 = `CASE WHEN (${isValidExpr} OR ${column} IS NULL) AND json_type(${column}, ?) IN ('integer', 'real') THEN (${column} -> ?) ELSE NULL END`;
        const safeIntText2 = `CASE WHEN (${isValidExpr} OR ${column} IS NULL) AND json_type(${column}, ?) IN ('integer', 'real') THEN (${column} -> ?) ELSE NULL END`;

        const pragmaQuery = resolvedTarget.schema
          ? `PRAGMA ${quoteSingleIdentifier(resolvedTarget.schema)}.table_xinfo(${quoteSingleIdentifier(resolvedTarget.table)})`
          : `PRAGMA table_xinfo(${quoteSingleIdentifier(resolvedTarget.table)})`;
        const pragmaResult = await adapter.executeReadQuery(pragmaQuery);
        const visibleRows = (pragmaResult.rows ?? []).filter(
          (r) => Number(r["hidden"] ?? 0) !== 1,
        );
        const columns = visibleRows.map((r) => String(r["name"]));
        const pkColumns = visibleRows
          .filter((r) => Number(r["pk"]) > 0)
          .sort((a, b) => Number(a["pk"]) - Number(b["pk"]))
          .map((r) => String(r["name"]));

        const safe64IntExpr = (expr: string): string =>
          `CASE WHEN typeof(${expr}) = 'integer' AND (${expr} > 9007199254740991 OR ${expr} < -9007199254740991) THEN CAST(${expr} AS TEXT) ELSE ${expr} END`;

        let idSelect = "";
        const idColumnName =
          columns.find((c) => c.toLowerCase() === "id") ??
          columns.find((c) => /^(?:rowid|_rowid_|oid)$/i.test(c));
        const hasIdColumn = pkColumns.length === 0 && idColumnName !== undefined;
        if (pkColumns.length > 0) {
          idSelect =
            pkColumns
              .map(
                (pk, idx) =>
                  `${safe64IntExpr(quoteSingleIdentifier(pk))} as __mcp_pk_${idx}__`,
              )
              .join(", ") + ", ";
        } else if (hasIdColumn && idColumnName !== undefined) {
          idSelect = `${safe64IntExpr(quoteSingleIdentifier(idColumnName))} as __mcp_id__, `;
        }

        const allColNamesLower = new Set(columns.map((c) => c.toLowerCase()));
        const unshadowedRowid = (["rowid", "_rowid_", "oid"] as const).find(
          (alias) => !allColNamesLower.has(alias),
        );
        const fallbackOrderExpr =
          pkColumns.length > 0
            ? ` ORDER BY ${pkColumns.map((pk) => quoteSingleIdentifier(pk) + " ASC").join(", ")}`
            : hasIdColumn && idColumnName !== undefined
              ? ` ORDER BY ${quoteSingleIdentifier(idColumnName)} ASC`
              : "";
        const rowidSelectExpr =
          unshadowedRowid !== undefined
            ? `${safe64IntExpr(unshadowedRowid)} as __mcp_rowid__`
            : "NULL as __mcp_rowid__";
        const defaultOrderExpr =
          unshadowedRowid !== undefined
            ? ` ORDER BY ${unshadowedRowid} ASC`
            : fallbackOrderExpr;

        let baseSql = `SELECT ${rowidSelectExpr}, ${idSelect}
          ${safeExtract1} as __mcp_path1_value__,
          ${safeType1} as __mcp_path1_type__,
          ${safeIntText1} as __mcp_path1_int_text__,
          ${safeExtract2} as __mcp_path2_value__,
          ${safeType2} as __mcp_path2_type__,
          ${safeIntText2} as __mcp_path2_int_text__
        FROM ${table} WHERE 1=1`;

        const queryParams: unknown[] = [
          input.path1,
          input.path1,
          input.path1,
          input.path1,
          input.path2,
          input.path2,
          input.path2,
          input.path2,
        ];

        if (normalizedConditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            baseSql += ` AND (${whereSql})`;
            queryParams.push(...whereParams);
          }
        }

        if (input.onlyDifferences) {
          // Use SQLite's string-based IS NOT as a bloom filter.
          // We check both value and type to correctly distinguish explicit null from missing paths.
          // We also include rows with malformed JSON so they correctly throw an error rather than being silently filtered.
          baseSql += ` AND (${safeExtract1} IS NOT ${safeExtract2} OR ${safeIntText1} IS NOT ${safeIntText2} OR ${safeType1} IS NOT ${safeType2} OR ${safeType1} = 'invalid' OR ${safeType2} = 'invalid')`;
          queryParams.push(
            input.path1,
            input.path2,
            input.path1,
            input.path1,
            input.path2,
            input.path2,
            input.path1,
            input.path2,
            input.path1,
            input.path2,
          );
        }

        // Add deterministic ordering for reliable pagination
        baseSql += defaultOrderExpr;

        const diffs: {
          rowid?: number | string;
          path1Value: unknown;
          path2Value: unknown;
          identical: boolean;
        }[] = [];
        let offset = input.onlyDifferences ? 0 : input.offset;
        let skippedDiffs = 0;
        const batchSize = Math.max(50, (effectiveLimit + input.offset) * 2);
        let hasMore = true;
        let iterations = 0;
        const MAX_ITERATIONS = 50;

        while (
          diffs.length < effectiveLimit &&
          hasMore &&
          iterations < MAX_ITERATIONS
        ) {
          iterations++;
          const sql = baseSql + ` LIMIT ${batchSize} OFFSET ${offset}`;

          let result;
          try {
            result = await adapter.executeReadQuery(sql, queryParams);
          } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            const errCode = getErrorCode(error);
            if (
              (errCode === "COLUMN_NOT_FOUND" ||
                msg.includes("no such column")) &&
              (msg.toLowerCase().includes("rowid") ||
                msg.toLowerCase().includes("oid"))
            ) {
              baseSql = baseSql.replace(
                `SELECT ${rowidSelectExpr},`,
                "SELECT NULL as __mcp_rowid__,",
              );
              baseSql = baseSql.replace(
                /\s+ORDER BY (?:rowid|_rowid_|oid) ASC$/i,
                fallbackOrderExpr,
              );
              const fallbackSql =
                baseSql + ` LIMIT ${batchSize} OFFSET ${offset}`;
              result = await adapter.executeReadQuery(fallbackSql, queryParams);
            } else {
              throw error;
            }
          }

          const rows = result.rows ?? [];
          if (rows.length < batchSize) {
            hasMore = false;
          }
          offset += rows.length;

          for (const row of rows) {
            if (diffs.length >= effectiveLimit) break;
            if (row !== null && row !== undefined) {
              const p1Type = row["__mcp_path1_type__"];
              const p2Type = row["__mcp_path2_type__"];

              if (p1Type === "invalid" || p2Type === "invalid") {
                throw new ValidationError(
                  "Malformed JSON detected in column",
                  "MALFORMED_JSON",
                  {
                    suggestion:
                      "Ensure all rows matching the conditions contain valid JSON data",
                  },
                );
              }

              const p1Val = row["__mcp_path1_value__"];
              const p2Val = row["__mcp_path2_value__"];

              let p1ValParsed: unknown = p1Val;
              let p1Compare: unknown = p1Val;
              if (p1Type === null) {
                p1ValParsed = undefined;
                p1Compare = undefined;
              } else if (p1Type === "null") {
                p1ValParsed = null;
                p1Compare = null;
              } else if (p1Type === "true") {
                p1ValParsed = true;
                p1Compare = true;
              } else if (p1Type === "false") {
                p1ValParsed = false;
                p1Compare = false;
              } else if (p1Type === "integer" || p1Type === "real") {
                const intText = row["__mcp_path1_int_text__"];
                if (typeof intText === "string") {
                  const token = parseNumericTokenForDiff(intText, p1Val);
                  p1ValParsed = token.parsed;
                  p1Compare = token.compareVal;
                } else {
                  const norm =
                    typeof p1Val === "number" && Object.is(p1Val, -0)
                      ? 0
                      : p1Val;
                  p1ValParsed = norm;
                  p1Compare = norm;
                }
              } else if (p1Type === "object" || p1Type === "array") {
                if (typeof p1Val === "string") {
                  try {
                    const parsedObj = parseJsonForDiff(p1Val);
                    p1ValParsed = parsedObj.parsed;
                    p1Compare = parsedObj.compareVal;
                  } catch {
                    p1ValParsed = p1Val;
                    p1Compare = p1Val;
                  }
                } else {
                  p1Compare = p1ValParsed;
                }
              }

              let p2ValParsed: unknown = p2Val;
              let p2Compare: unknown = p2Val;
              if (p2Type === null) {
                p2ValParsed = undefined;
                p2Compare = undefined;
              } else if (p2Type === "null") {
                p2ValParsed = null;
                p2Compare = null;
              } else if (p2Type === "true") {
                p2ValParsed = true;
                p2Compare = true;
              } else if (p2Type === "false") {
                p2ValParsed = false;
                p2Compare = false;
              } else if (p2Type === "integer" || p2Type === "real") {
                const intText = row["__mcp_path2_int_text__"];
                if (typeof intText === "string") {
                  const token = parseNumericTokenForDiff(intText, p2Val);
                  p2ValParsed = token.parsed;
                  p2Compare = token.compareVal;
                } else {
                  const norm =
                    typeof p2Val === "number" && Object.is(p2Val, -0)
                      ? 0
                      : p2Val;
                  p2ValParsed = norm;
                  p2Compare = norm;
                }
              } else if (p2Type === "object" || p2Type === "array") {
                if (typeof p2Val === "string") {
                  try {
                    const parsedObj = parseJsonForDiff(p2Val);
                    p2ValParsed = parsedObj.parsed;
                    p2Compare = parsedObj.compareVal;
                  } catch {
                    p2ValParsed = p2Val;
                    p2Compare = p2Val;
                  }
                } else {
                  p2Compare = p2ValParsed;
                }
              }

              const typesCompatible =
                p1Type === p2Type ||
                ((p1Type === "integer" || p1Type === "real") &&
                  (p2Type === "integer" || p2Type === "real"));
              const identical =
                typesCompatible && isDeepEqual(p1Compare, p2Compare);

              if (input.onlyDifferences) {
                if (identical) {
                  continue; // Skip semantic false positives from the bloom filter
                }
                if (skippedDiffs < input.offset) {
                  skippedDiffs++;
                  continue;
                }
              }

              const obj: {
                rowid?: number | string;
                path1Value: unknown;
                path2Value: unknown;
                identical: boolean;
              } = {
                path1Value: p1ValParsed,
                path2Value: p2ValParsed,
                identical,
              };
              const rawRowid = row["__mcp_rowid__"];
              if (
                rawRowid !== undefined &&
                rawRowid !== null &&
                ((typeof rawRowid === "number" && Number.isFinite(rawRowid)) ||
                  typeof rawRowid === "bigint" ||
                  typeof rawRowid === "string")
              ) {
                obj.rowid =
                  typeof rawRowid === "number"
                    ? rawRowid
                    : typeof rawRowid === "bigint"
                      ? rawRowid > BigInt(Number.MAX_SAFE_INTEGER) ||
                        rawRowid < BigInt(Number.MIN_SAFE_INTEGER)
                        ? String(rawRowid)
                        : Number(rawRowid)
                      : rawRowid;
              } else if (pkColumns.length > 0) {
                if (pkColumns.length === 1) {
                  const pkVal = row["__mcp_pk_0__"];
                  if (pkVal !== null && pkVal !== undefined) {
                    obj.rowid =
                      typeof pkVal === "number" || typeof pkVal === "string"
                        ? pkVal
                        : typeof pkVal === "bigint" ||
                            typeof pkVal === "boolean"
                          ? String(pkVal)
                          : JSON.stringify(pkVal);
                  }
                } else {
                  const parts = pkColumns.map(
                    (_, idx) => row[`__mcp_pk_${idx}__`],
                  );
                  if (parts.some((p) => p !== null && p !== undefined)) {
                    obj.rowid = parts
                      .map((p) =>
                        p === null || p === undefined
                          ? ""
                          : typeof p === "string" ||
                              typeof p === "number" ||
                              typeof p === "bigint" ||
                              typeof p === "boolean"
                            ? String(p)
                            : JSON.stringify(p),
                      )
                      .join("-");
                  }
                }
              } else if (
                row["__mcp_id__"] !== undefined &&
                row["__mcp_id__"] !== null
              ) {
                const rawId = row["__mcp_id__"];
                obj.rowid =
                  typeof rawId === "number" || typeof rawId === "string"
                    ? rawId
                    : typeof rawId === "bigint" || typeof rawId === "boolean"
                      ? String(rawId)
                      : JSON.stringify(rawId);
              }
              diffs.push(obj);
            }
          }
        }

        return {
          success: true,
          rowCount: diffs.length,
          diffs,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
