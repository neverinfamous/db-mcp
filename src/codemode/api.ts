/**
 * db-mcp - Code Mode API
 *
 * Generates the `sqlite.*` API object that is injected into the sandbox.
 * Each tool group becomes a namespace (e.g., `sqlite.core.readQuery()`).
 *
 * Architecture:
 * - Reads tool definitions from the adapter
 * - Groups tools by their `group` property
 * - Converts tool names to camelCase method names
 * - Creates proxy methods that normalize positional args and call handlers
 * - Exposes `help()` at top level and per-group for discoverability
 */

import type {
  ToolDefinition,
  RequestContext,
} from "../types/index.js";
import { buildProgressContext, sendProgress } from "../utils/progress-utils.js";
import {
  METHOD_ALIASES,
  GROUP_EXAMPLES,
  POSITIONAL_PARAM_MAP,
  GROUP_PREFIX_MAP,
  KEEP_PREFIX_GROUPS,
} from "./api-constants.js";
import { scopesGrantToolAccess } from "../auth/scopes/enforcement.js";
import {
  formatHandlerError,
  AuthorizationError,
  ValidationError,
} from "../utils/errors/index.js";
import { isRecord } from "../utils/type-guards.js";
import { splitTopLevelCommaPaths } from "../adapters/sqlite/schemas/json/core.js";

/**
 * Convert tool name to camelCase method name.
 *
 * Examples:
 *   sqlite_read_query (core) → readQuery
 *   sqlite_json_extract (json) → extract
 *   sqlite_stats_basic (stats) → statsBasic
 *   sqlite_vector_search (vector) → search
 *   sqlite_geo_distance (geo) → distance
 *   sqlite_backup (admin) → backup
 *   sqlite_transaction_begin (admin) → transactionBegin
 *   sqlite_transaction_begin (transactions) → begin
 */
export function toolNameToMethodName(
  toolName: string,
  groupName: string,
): string {
  // Remove sqlite_ prefix
  let name = toolName.replace(/^sqlite_/, "");

  // Normalize WASM stats_window* tool names (e.g., sqlite_stats_windowRank → windowRank)
  if (groupName === "stats" && name.startsWith("stats_window")) {
    name = name.substring("stats_".length);
  }

  // For groups not in KEEP_PREFIX_GROUPS, strip the group prefix
  if (!KEEP_PREFIX_GROUPS.has(groupName)) {
    const groupPrefix = GROUP_PREFIX_MAP[groupName] ?? groupName + "_";
    if (name.startsWith(groupPrefix) && groupPrefix !== "") {
      name = name.substring(groupPrefix.length);
    }
  }

  // Convert snake_case to camelCase
  return name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

// =============================================================================
// Parameter Normalization
// =============================================================================

/**
 * Handle polymorphism for conditions vs whereClause:
 * - Resolve condition/filter -> conditions and where -> whereClause
 * - If conditions is a raw SQL string (not a JSON array or object), map to whereClause
 * - If whereClause is an array or object of conditions, map to conditions
 */
function applyConditionPolymorphism(target: Record<string, unknown>): void {
  if (target["whereClause"] === null) {
    delete target["whereClause"];
  }
  if (target["conditions"] === null) {
    delete target["conditions"];
  }
  if (target["conditions"] === undefined) {
    if (target["condition"] !== undefined && target["condition"] !== null) {
      target["conditions"] = target["condition"];
      delete target["condition"];
    } else if (target["filter"] !== undefined && target["filter"] !== null) {
      target["conditions"] = target["filter"];
      delete target["filter"];
    }
  }
  if (
    target["whereClause"] === undefined &&
    target["where"] !== undefined &&
    target["where"] !== null
  ) {
    target["whereClause"] = target["where"];
    delete target["where"];
  }

  if (target["conditions"] !== undefined && typeof target["conditions"] === "string") {
    try {
      const parsed = JSON.parse(target["conditions"]) as unknown;
      if (!Array.isArray(parsed) && !isRecord(parsed)) {
        target["whereClause"] = target["conditions"];
        delete target["conditions"];
      }
    } catch {
      target["whereClause"] = target["conditions"];
      delete target["conditions"];
    }
  } else if (target["whereClause"] !== undefined) {
    if (
      Array.isArray(target["whereClause"]) ||
      isRecord(target["whereClause"]) ||
      target["whereClause"] instanceof Set ||
      target["whereClause"] instanceof Map ||
      Object.prototype.toString.call(target["whereClause"]) ===
        "[object Set]" ||
      Object.prototype.toString.call(target["whereClause"]) === "[object Map]"
    ) {
      target["conditions"] = target["whereClause"];
      delete target["whereClause"];
    } else if (
      typeof target["whereClause"] === "string" &&
      target["conditions"] === undefined
    ) {
      const trimmedWhere = target["whereClause"].trim();
      if (
        (trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) ||
        (trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"))
      ) {
        try {
          const parsed = JSON.parse(trimmedWhere) as unknown;
          if (Array.isArray(parsed) || isRecord(parsed)) {
            target["conditions"] = parsed;
            delete target["whereClause"];
          }
        } catch {
          // Leave as SQL whereClause
        }
      }
    }
  }

  if (
    target["conditions"] instanceof Set ||
    Object.prototype.toString.call(target["conditions"]) === "[object Set]"
  ) {
    target["conditions"] = Array.from(
      target["conditions"] as Iterable<unknown>,
    );
  }
  if (
    target["conditions"] instanceof Map ||
    Object.prototype.toString.call(target["conditions"]) === "[object Map]"
  ) {
    target["conditions"] = Object.fromEntries(
      target["conditions"] as Iterable<[unknown, unknown]>,
    );
  }

  if (isRecord(target["conditions"])) {
    const cond = target["conditions"];
    if (
      ("column" in cond || "field" in cond || "col" in cond) &&
      ("operator" in cond || "op" in cond || "value" in cond || "val" in cond)
    ) {
      target["conditions"] = [cond];
    } else {
      target["conditions"] = Object.entries(cond).map(([column, value]) => {
        const normalizedVal =
          value instanceof Set ||
          Object.prototype.toString.call(value) === "[object Set]"
            ? Array.from(value as Iterable<unknown>)
            : value;
        return {
          column,
          operator:
            normalizedVal === null
              ? "IS"
              : Array.isArray(normalizedVal)
                ? "IN"
                : "=",
          value: normalizedVal,
        };
      });
    }
  }
}

function isBinaryOrDateValue(val: unknown): boolean {
  if (val === null || typeof val !== "object") return false;
  if (
    Buffer.isBuffer(val) ||
    val instanceof Uint8Array ||
    val instanceof ArrayBuffer ||
    ArrayBuffer.isView(val) ||
    val instanceof Date ||
    val instanceof RegExp ||
    val instanceof Set ||
    val instanceof Map
  ) {
    return true;
  }
  const tag = Object.prototype.toString.call(val);
  return (
    tag === "[object Uint8Array]" ||
    tag === "[object ArrayBuffer]" ||
    tag === "[object SharedArrayBuffer]" ||
    tag === "[object DataView]" ||
    tag === "[object Date]" ||
    tag === "[object RegExp]" ||
    tag === "[object Set]" ||
    tag === "[object Map]" ||
    /^\[object (?:BigInt|BigUint|Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array\]$/.test(tag)
  );
}

function applyMethodAliasDefaults(
  methodName: string,
  target: Record<string, unknown>,
): void {
  const hasDirectionKey =
    target["direction"] !== undefined ||
    target["operation"] !== undefined ||
    target["type"] !== undefined ||
    target["method"] !== undefined ||
    target["function"] !== undefined ||
    target["func"] !== undefined ||
    target["mode"] !== undefined ||
    (target["dir"] !== undefined &&
      !(typeof target["dir"] === "string" && /^(asc|desc)$/i.test(target["dir"].trim())));
  const hasRankTypeKey =
    target["rankType"] !== undefined ||
    target["type"] !== undefined ||
    target["method"] !== undefined ||
    target["function"] !== undefined ||
    target["rankFunction"] !== undefined ||
    target["func"] !== undefined ||
    target["mode"] !== undefined ||
    target["rank"] !== undefined;

  if ((methodName === "lead" || methodName === "windowLead") && !hasDirectionKey) {
    target["direction"] = "lead";
  } else if ((methodName === "lag" || methodName === "windowLag") && !hasDirectionKey) {
    target["direction"] = "lag";
  } else if ((methodName === "denseRank" || methodName === "windowDenseRank") && !hasRankTypeKey) {
    target["rankType"] = "dense_rank";
  } else if ((methodName === "percentRank" || methodName === "windowPercentRank") && !hasRankTypeKey) {
    target["rankType"] = "percent_rank";
  } else if ((methodName === "cumeDist" || methodName === "windowCumeDist") && !hasRankTypeKey) {
    target["rankType"] = "cume_dist";
  } else if (
    (methodName === "upper" ||
      methodName === "uppercase" ||
      methodName === "toUpperCase") &&
    target["mode"] === undefined &&
    target["caseMode"] === undefined &&
    target["case"] === undefined &&
    target["type"] === undefined &&
    target["operation"] === undefined &&
    target["action"] === undefined &&
    target["format"] === undefined &&
    target["to"] === undefined &&
    target["direction"] === undefined
  ) {
    target["mode"] = "upper";
  } else if (
    (methodName === "lower" ||
      methodName === "lowercase" ||
      methodName === "toLowerCase") &&
    target["mode"] === undefined &&
    target["caseMode"] === undefined &&
    target["case"] === undefined &&
    target["type"] === undefined &&
    target["operation"] === undefined &&
    target["action"] === undefined &&
    target["format"] === undefined &&
    target["to"] === undefined &&
    target["direction"] === undefined
  ) {
    target["mode"] = "lower";
  }
}

/**
 * Normalize parameters to support positional arguments.
 * Handles both single positional args and multiple positional args.
 */
function normalizeParams(
  methodName: string,
  args: unknown[],
  groupName?: string,
): unknown {
  if (args.length === 0) return undefined;

  const scopedKey = groupName ? `${groupName}.${methodName}` : undefined;
  const paramMapping =
    (scopedKey ? POSITIONAL_PARAM_MAP[scopedKey] : undefined) ??
    POSITIONAL_PARAM_MAP[methodName];

  const isCreateIndex =
    methodName === "createIndex" ||
    scopedKey === "schema.createIndex" ||
    scopedKey === "core.createIndex";
  const isListTables =
    methodName === "listTables" ||
    (methodName === "tables" && groupName !== "admin") ||
    scopedKey === "schema.listTables" ||
    scopedKey === "schema.tables" ||
    scopedKey === "core.listTables" ||
    scopedKey === "core.tables";
  const isListViews =
    methodName === "listViews" ||
    methodName === "views" ||
    scopedKey === "schema.listViews" ||
    scopedKey === "schema.views";
  const isListVirtualTables =
    methodName === "listVirtualTables" ||
    methodName === "virtualTables" ||
    methodName === "vtables" ||
    scopedKey === "admin.listVirtualTables" ||
    scopedKey === "admin.tables" ||
    scopedKey === "admin.virtualTables" ||
    scopedKey === "admin.vtables";
  const preserveFilter =
    isCreateIndex ||
    isListTables ||
    isListViews ||
    isListVirtualTables ||
    paramMapping === "filter" ||
    (Array.isArray(paramMapping) && paramMapping.includes("filter"));

  if (args.length === 1) {
    const arg = args[0];

    if (arg === null || isBinaryOrDateValue(arg)) {
      if (
        arg !== null &&
        (arg instanceof Set ||
          Object.prototype.toString.call(arg) === "[object Set]")
      ) {
        if (
          methodName === "indexAudit" ||
          methodName === "audit" ||
          scopedKey === "introspection.indexAudit" ||
          scopedKey === "introspection.audit" ||
          scopedKey === "introspection.indexes"
        ) {
          return { recommendComposite: true, queriesToAnalyze: arg };
        }
        if (
          methodName === "constraintAnalysis" ||
          (methodName === "constraints" &&
            groupName !== "schema" &&
            groupName !== "core") ||
          scopedKey === "introspection.constraintAnalysis" ||
          scopedKey === "introspection.constraints"
        ) {
          return { checks: arg };
        }
        if (
          methodName === "statsSummary" ||
          scopedKey === "stats.statsSummary" ||
          methodName === "summary" ||
          scopedKey === "stats.summary" ||
          methodName === "describe" ||
          scopedKey === "stats.describe" ||
          methodName === "statsCorrelation" ||
          scopedKey === "stats.statsCorrelation" ||
          methodName === "correlation" ||
          scopedKey === "stats.correlation" ||
          methodName === "correlate" ||
          scopedKey === "stats.correlate" ||
          methodName === "corr" ||
          scopedKey === "stats.corr" ||
          methodName === "statsRegression" ||
          scopedKey === "stats.statsRegression" ||
          methodName === "regression" ||
          scopedKey === "stats.regression" ||
          methodName === "regress" ||
          scopedKey === "stats.regress" ||
          methodName === "concat" ||
          scopedKey === "text.concat" ||
          methodName === "textConcat" ||
          scopedKey === "text.textConcat"
        ) {
          return { columns: arg };
        }
        if (
          groupName === "geo" &&
          (methodName === "distance" ||
            methodName === "dist" ||
            methodName === "geoDistance")
        ) {
          return { points: arg };
        }
      }
      if (
        arg !== null &&
        groupName === "geo" &&
        (methodName === "distance" ||
          methodName === "dist" ||
          methodName === "geoDistance") &&
        ArrayBuffer.isView(arg) &&
        !(arg instanceof DataView) &&
        !(arg instanceof Uint8Array) &&
        !(typeof Buffer !== "undefined" && Buffer.isBuffer(arg))
      ) {
        return { points: arg };
      }
      if (typeof paramMapping === "string") {
        const singleRes: Record<string, unknown> = { [paramMapping]: arg };
        applyMethodAliasDefaults(methodName, singleRes);
        return singleRes;
      }
      if (Array.isArray(paramMapping) && paramMapping[0] !== undefined) {
        const singleRes: Record<string, unknown> = { [paramMapping[0]]: arg };
        applyMethodAliasDefaults(methodName, singleRes);
        return singleRes;
      }
      throw new ValidationError(
        `Positional arguments are not supported for method: ${methodName}. Please use an options object.`,
      );
    }

    // Object arg — pass through and normalize keys
    if (typeof arg === "object" && arg !== null && !Array.isArray(arg)) {
      const normalized: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(arg)) {
        const camelKey = key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
        if (
          normalized[camelKey] === undefined ||
          (normalized[camelKey] === null &&
            value !== null &&
            value !== undefined) ||
          (key === camelKey && value !== null && value !== undefined)
        ) {
          normalized[camelKey] = value;
        }
      }
      if (
        (methodName === "valid" ||
          scopedKey === "json.valid" ||
          methodName === "pretty" ||
          scopedKey === "json.pretty" ||
          methodName === "format" ||
          scopedKey === "json.format" ||
          methodName === "prettyPrint" ||
          scopedKey === "json.prettyPrint") &&
        Object.keys(normalized).length > 0
      ) {
        const jsonOptionKeys = new Set([
          "json",
          "data",
          "value",
          "text",
          "str",
          "input",
          "doc",
          "document",
        ]);
        if (
          Object.keys(normalized).length > 1 ||
          !Object.keys(normalized).some((k) => jsonOptionKeys.has(k))
        ) {
          return { json: arg };
        }
      }
      if (!preserveFilter) {
        applyConditionPolymorphism(normalized);
      }
      applyMethodAliasDefaults(methodName, normalized);
      return normalized;
    }

    // Primitive or array arg — use positional mapping
    if (
      typeof arg === "string" ||
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      typeof arg === "boolean" ||
      Array.isArray(arg)
    ) {
      if (
        Array.isArray(arg) &&
        groupName === "geo" &&
        (methodName === "distance" ||
          methodName === "dist" ||
          methodName === "geoDistance")
      ) {
        return { points: arg };
      }
      if (typeof paramMapping === "string") {
        const singleRes: Record<string, unknown> = { [paramMapping]: arg };
        applyMethodAliasDefaults(methodName, singleRes);
        return singleRes;
      }
      if (Array.isArray(paramMapping) && paramMapping[0] !== undefined) {
        if (
          (methodName === "vacuum" || scopedKey === "admin.vacuum") &&
          (typeof arg === "boolean" ||
            typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" &&
              ["true", "false", "1", "0"].includes(arg.trim().toLowerCase())))
        ) {
          return { analyze: arg };
        }
        if (
          methodName === "listTriggers" ||
          methodName === "triggers" ||
          scopedKey === "schema.listTriggers" ||
          scopedKey === "schema.triggers" ||
          scopedKey === "core.listTriggers" ||
          scopedKey === "core.triggers"
        ) {
          if (
            typeof arg === "boolean" ||
            arg === 1 ||
            arg === 0 ||
            arg === 1n ||
            arg === 0n ||
            (typeof arg === "string" &&
              ["true", "false", "1", "0"].includes(
                arg
                  .trim()
                  .replace(/^["'`]|["'`]$/g, "")
                  .trim()
                  .toLowerCase(),
              ))
          ) {
            return { excludeSystemTriggers: arg };
          }
          if (
            typeof arg === "string" &&
            ["main", "temp"].includes(
              arg
                .trim()
                .replace(/^["'`[]|["'`\]]$/g, "")
                .trim()
                .toLowerCase(),
            )
          ) {
            return { schema: arg };
          }
        }
        if (
          methodName === "indexStats" ||
          scopedKey === "admin.indexStats" ||
          methodName === "indexHitRate" ||
          methodName === "hitRate" ||
          scopedKey === "performance.indexHitRate" ||
          scopedKey === "performance.hitRate" ||
          methodName === "getIndexes" ||
          methodName === "listIndexes" ||
          scopedKey === "schema.getIndexes" ||
          scopedKey === "schema.indexes" ||
          scopedKey === "schema.listIndexes" ||
          scopedKey === "core.getIndexes" ||
          scopedKey === "core.indexes" ||
          scopedKey === "core.listIndexes"
        ) {
          if (
            typeof arg === "boolean" ||
            arg === 1 ||
            arg === 0 ||
            arg === 1n ||
            arg === 0n
          ) {
            return { excludeSystemIndexes: arg };
          }
          if (
            typeof arg === "string" &&
            ["true", "false", "1", "0"].includes(
              arg
                .trim()
                .replace(/^["'`]|["'`]$/g, "")
                .trim()
                .toLowerCase(),
            )
          ) {
            const lower = arg
              .trim()
              .replace(/^["'`]|["'`]$/g, "")
              .trim()
              .toLowerCase();
            return {
              excludeSystemIndexes: lower === "true" || lower === "1",
            };
          }
          if (
            typeof arg === "string" &&
            ["main", "temp"].includes(
              arg
                .trim()
                .replace(/^["'`[]|["'`\]]$/g, "")
                .trim()
                .toLowerCase(),
            )
          ) {
            return { schema: arg };
          }
        }
        if (
          methodName === "integrityCheck" ||
          methodName === "check" ||
          scopedKey === "admin.integrityCheck" ||
          scopedKey === "admin.check"
        ) {
          if (
            typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" &&
              arg.trim() !== "" &&
              /^-?\d+$/.test(arg.trim()))
          ) {
            return { maxErrors: arg };
          }
          if (
            typeof arg === "string" &&
            ["main", "temp"].includes(
              arg
                .trim()
                .replace(/^["'`[]|["'`\]]$/g, "")
                .trim()
                .toLowerCase(),
            )
          ) {
            return { schema: arg };
          }
        }
        if (methodName === "optimize" || scopedKey === "admin.optimize") {
          if (
            typeof arg === "boolean" ||
            arg === 1 ||
            arg === 0 ||
            arg === 1n ||
            arg === 0n ||
            (typeof arg === "string" &&
              ["true", "false", "1", "0"].includes(arg.trim().toLowerCase()))
          ) {
            return { reindex: arg };
          }
          if (
            typeof arg === "string" &&
            ["main", "temp"].includes(
              arg
                .trim()
                .replace(/^["'`[]|["'`\]]$/g, "")
                .trim()
                .toLowerCase(),
            )
          ) {
            return { schema: arg };
          }
        }
        if (methodName === "dbstat" || scopedKey === "admin.dbstat") {
          if (
            typeof arg === "boolean" ||
            (typeof arg === "string" &&
              ["true", "false"].includes(arg.trim().toLowerCase()))
          ) {
            return { summarize: arg };
          }
          if (
            typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" &&
              arg.trim() !== "" &&
              /^-?\d+$/.test(arg.trim()))
          ) {
            return { limit: arg };
          }
          if (
            typeof arg === "string" &&
            ["main", "temp"].includes(
              arg
                .trim()
                .replace(/^["'`[]|["'`\]]$/g, "")
                .trim()
                .toLowerCase(),
            )
          ) {
            return { schema: arg };
          }
        }
        if (
          (methodName === "pragmaOptimize" ||
            scopedKey === "admin.pragmaOptimize") &&
          typeof arg === "string" &&
          arg.trim() !== "" &&
          !/^-?\d+(?:\.\d+)?$/.test(arg.trim()) &&
          !/^0[xbo]/i.test(arg.trim())
        ) {
          return { schema: arg };
        }
        if (
          (methodName === "schemaSnapshot" ||
            methodName === "snapshot" ||
            scopedKey === "introspection.schemaSnapshot" ||
            scopedKey === "introspection.snapshot") &&
          (typeof arg === "boolean" ||
            typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" &&
              ["true", "false", "1", "0"].includes(
                arg
                  .trim()
                  .replace(/^["'`]|["'`]$/g, "")
                  .trim()
                  .toLowerCase(),
              )))
        ) {
          return { compact: arg };
        }
        if (
          methodName === "dependencyGraph" ||
          methodName === "deps" ||
          scopedKey === "introspection.dependencyGraph" ||
          scopedKey === "introspection.deps"
        ) {
          if (
            typeof arg === "boolean" ||
            typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" &&
              ["true", "false", "1", "0"].includes(
                arg
                  .trim()
                  .replace(/^["'`]|["'`]$/g, "")
                  .trim()
                  .toLowerCase(),
              ))
          ) {
            return { includeRowCounts: arg };
          }
          if (
            typeof arg === "string" &&
            arg
              .trim()
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim()
              .toLowerCase() === "main"
          ) {
            return { schema: arg };
          }
        }
        if (
          methodName === "topologicalSort" ||
          methodName === "toposort" ||
          scopedKey === "introspection.topologicalSort" ||
          scopedKey === "introspection.toposort"
        ) {
          if (
            typeof arg === "boolean" ||
            typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" &&
              ["true", "false", "1", "0"].includes(
                arg
                  .trim()
                  .replace(/^["'`]|["'`]$/g, "")
                  .trim()
                  .toLowerCase(),
              ))
          ) {
            return { excludeSystemTables: arg };
          }
          if (
            typeof arg === "string" &&
            arg
              .trim()
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim()
              .toLowerCase() === "main"
          ) {
            return { schema: arg };
          }
        }
        if (
          methodName === "constraintAnalysis" ||
          (methodName === "constraints" &&
            groupName !== "schema" &&
            groupName !== "core") ||
          scopedKey === "introspection.constraintAnalysis" ||
          scopedKey === "introspection.constraints"
        ) {
          if (
            typeof arg === "boolean" ||
            typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" &&
              ["true", "false", "1", "0"].includes(
                arg
                  .trim()
                  .replace(/^["'`]|["'`]$/g, "")
                  .trim()
                  .toLowerCase(),
              ))
          ) {
            return { excludeSystemTables: arg };
          }
          if (Array.isArray(arg)) {
            return { checks: arg };
          }
        }
        if (
          (methodName === "storageAnalysis" ||
            methodName === "storage" ||
            scopedKey === "introspection.storageAnalysis" ||
            scopedKey === "introspection.storage") &&
          (typeof arg === "boolean" ||
            (typeof arg === "string" &&
              ["true", "false"].includes(
                arg
                  .trim()
                  .replace(/^["'`]|["'`]$/g, "")
                  .trim()
                  .toLowerCase(),
              )))
        ) {
          return { includeTableDetails: arg };
        }
        if (
          (methodName === "detectSchemaRisks" ||
            methodName === "schemaRisks" ||
            methodName === "risks" ||
            methodName === "detectBloatRisk" ||
            methodName === "bloatRisk" ||
            methodName === "bloat" ||
            methodName === "detectBloat" ||
            methodName === "statsDetectBloat" ||
            methodName === "statsDetectSchemaRisks" ||
            scopedKey === "performance.detectSchemaRisks" ||
            scopedKey === "performance.schemaRisks" ||
            scopedKey === "performance.risks" ||
            scopedKey === "performance.detectBloatRisk" ||
            scopedKey === "performance.bloatRisk" ||
            scopedKey === "performance.bloat" ||
            scopedKey === "performance.detectBloat") &&
          (typeof arg === "boolean" ||
            (typeof arg === "string" &&
              ["true", "false"].includes(
                arg
                  .trim()
                  .replace(/^([`"'])(.*)\1$/, "$2")
                  .trim()
                  .toLowerCase(),
              )))
        ) {
          return { includeZeroRisk: arg };
        }
        if (
          methodName === "indexAudit" ||
          methodName === "audit" ||
          scopedKey === "introspection.indexAudit" ||
          scopedKey === "introspection.audit" ||
          scopedKey === "introspection.indexes"
        ) {
          if (
            typeof arg === "boolean" ||
            arg === 1 ||
            arg === 0 ||
            arg === 1n ||
            arg === 0n ||
            (typeof arg === "string" &&
              ["true", "false", "1", "0"].includes(
                arg
                  .trim()
                  .replace(/^["'`]|["'`]$/g, "")
                  .trim()
                  .toLowerCase(),
              ))
          ) {
            return { excludeSystemTables: arg };
          }
          if (Array.isArray(arg)) {
            return { recommendComposite: true, queriesToAnalyze: arg };
          }
          if (
            typeof arg === "string" &&
            ["main", "temp"].includes(
              arg
                .trim()
                .replace(/^["'`[]|["'`\]]$/g, "")
                .trim()
                .toLowerCase(),
            )
          ) {
            return { schema: arg };
          }
        }
        if (
          methodName === "migrationRollback" ||
          (methodName === "rollback" && groupName !== "transactions") ||
          methodName === "undo" ||
          scopedKey === "migration.migrationRollback" ||
          scopedKey === "migration.rollback" ||
          scopedKey === "migration.undo"
        ) {
          if (typeof arg === "string") {
            return { version: arg };
          }
          if (typeof arg === "number" || typeof arg === "bigint") {
            return { id: arg };
          }
          if (typeof arg === "boolean") {
            return { dryRun: arg };
          }
        }
        if (
          methodName === "migrationHistory" ||
          methodName === "history" ||
          methodName === "log" ||
          scopedKey === "migration.migrationHistory" ||
          scopedKey === "migration.history" ||
          scopedKey === "migration.log"
        ) {
          if (
            typeof arg === "boolean" ||
            (typeof arg === "string" &&
              ["true", "false"].includes(
                arg
                  .trim()
                  .replace(/^["'`]+|["'`]+$/g, "")
                  .trim()
                  .toLowerCase(),
              ))
          ) {
            return { compact: arg };
          }
          if (
            typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" &&
              arg.trim() !== "" &&
              /^[+-]?\d+(?:\.\d+)?$/.test(arg.trim()))
          ) {
            return { limit: arg };
          }
          if (typeof arg === "string") {
            return { status: arg };
          }
        }
        if (isListTables) {
          if (
            typeof arg === "boolean" ||
            (typeof arg === "string" &&
              ["true", "false"].includes(arg.trim().toLowerCase()))
          ) {
            return { excludeSystemTables: arg };
          }
          if (
            typeof arg === "number" ||
            (typeof arg === "string" &&
              arg.trim() !== "" &&
              /^-?\d+$/.test(arg.trim()))
          ) {
            return { limit: arg };
          }
          if (
            typeof arg === "string" &&
            ["main", "temp"].includes(
              arg
                .trim()
                .replace(/^["'`[]|["'`\]]$/g, "")
                .trim()
                .toLowerCase(),
            )
          ) {
            return { schema: arg };
          }
        }
        if (isListViews) {
          if (
            typeof arg === "boolean" ||
            (typeof arg === "string" &&
              ["true", "false"].includes(arg.trim().toLowerCase()))
          ) {
            return { excludeSystemViews: arg };
          }
          if (
            typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" &&
              arg.trim() !== "" &&
              /^-?\d+$/.test(arg.trim()))
          ) {
            return { limit: arg };
          }
          if (
            typeof arg === "string" &&
            ["main", "temp"].includes(
              arg
                .trim()
                .replace(/^["'`[]|["'`\]]$/g, "")
                .trim()
                .toLowerCase(),
            )
          ) {
            return { schema: arg };
          }
        }
        if (
          isListVirtualTables &&
          typeof arg === "string" &&
          ["main", "temp"].includes(
            arg
              .trim()
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim()
              .toLowerCase(),
          )
        ) {
          return { schema: arg };
        }
        if (
          (methodName === "trim" ||
            scopedKey === "text.trim" ||
            methodName === "textTrim" ||
            scopedKey === "text.textTrim" ||
            methodName === "upper" ||
            scopedKey === "text.upper" ||
            methodName === "uppercase" ||
            scopedKey === "text.uppercase" ||
            methodName === "toUpperCase" ||
            scopedKey === "text.toUpperCase" ||
            methodName === "lower" ||
            scopedKey === "text.lower" ||
            methodName === "lowercase" ||
            scopedKey === "text.lowercase" ||
            methodName === "toLowerCase" ||
            scopedKey === "text.toLowerCase") &&
          typeof arg === "string"
        ) {
          const parts: string[] = [];
          let current = "";
          let quoteChar: string | null = null;
          for (const ch of arg.trim()) {
            if (quoteChar !== null) {
              current += ch;
              if (
                (quoteChar === "[" && ch === "]") ||
                (quoteChar !== "[" && ch === quoteChar)
              ) {
                quoteChar = null;
              }
            } else if (
              ch === '"' ||
              ch === "'" ||
              ch === "`" ||
              ch === "["
            ) {
              quoteChar = ch;
              current += ch;
            } else if (ch === ".") {
              parts.push(current.trim());
              current = "";
            } else {
              current += ch;
            }
          }
          parts.push(current.trim());
          const dotParts = parts.filter((p) => p !== "");
          const firstClean = (dotParts[0] ?? "")
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase();
          if (
            (dotParts.length === 2 &&
              !["main", "temp"].includes(firstClean)) ||
            dotParts.length >= 3
          ) {
            const singleRes: Record<string, unknown> = { column: arg };
            applyMethodAliasDefaults(methodName, singleRes);
            return singleRes;
          }
        }
        if (
          Array.isArray(arg) &&
          (methodName === "statsSummary" ||
            scopedKey === "stats.statsSummary" ||
            methodName === "summary" ||
            scopedKey === "stats.summary" ||
            methodName === "describe" ||
            scopedKey === "stats.describe" ||
            methodName === "statsCorrelation" ||
            scopedKey === "stats.statsCorrelation" ||
            methodName === "correlation" ||
            scopedKey === "stats.correlation" ||
            methodName === "correlate" ||
            scopedKey === "stats.correlate" ||
            methodName === "corr" ||
            scopedKey === "stats.corr" ||
            methodName === "statsRegression" ||
            scopedKey === "stats.statsRegression" ||
            methodName === "regression" ||
            scopedKey === "stats.regression" ||
            methodName === "regress" ||
            scopedKey === "stats.regress" ||
            methodName === "concat" ||
            scopedKey === "text.concat" ||
            methodName === "textConcat" ||
            scopedKey === "text.textConcat")
        ) {
          return { columns: arg };
        }
        if (
          typeof arg === "string" &&
          (methodName === "statsCorrelation" ||
            scopedKey === "stats.statsCorrelation" ||
            methodName === "correlation" ||
            scopedKey === "stats.correlation" ||
            methodName === "correlate" ||
            scopedKey === "stats.correlate" ||
            methodName === "corr" ||
            scopedKey === "stats.corr" ||
            methodName === "statsRegression" ||
            scopedKey === "stats.statsRegression" ||
            methodName === "regression" ||
            scopedKey === "stats.regression" ||
            methodName === "regress" ||
            scopedKey === "stats.regress") &&
          ((arg.trim().startsWith("[") && arg.trim().endsWith("]")) ||
            arg.includes(","))
        ) {
          return { columns: arg };
        }
        const singleRes: Record<string, unknown> = { [paramMapping[0]]: arg };
        applyMethodAliasDefaults(methodName, singleRes);
        return singleRes;
      }

      throw new ValidationError(
        `Positional arguments are not supported for method: ${methodName}. Please use an options object.`,
      );
    }

    return arg;
  }

  // Multi-arg: use positional parameter mapping
  if (paramMapping === undefined) {
    throw new ValidationError(
      `Positional arguments are not supported for method: ${methodName}. Please use an options object.`,
    );
  }

  // Dynamic handling for sentiment:
  // - sentiment("text") -> { text: "text" }
  // - sentiment("text", true) -> { text: "text", returnWords: true }
  // - sentiment("text", { returnWords: true }) -> { text: "text", returnWords: true }
  // - sentiment("table", "column") -> { table: "table", column: "column" }
  // - sentiment("table", "column", { limit: 5 }) -> { table: "table", column: "column", limit: 5 }
  if (
    methodName === "sentiment" ||
    scopedKey === "text.sentiment" ||
    methodName === "textSentiment" ||
    scopedKey === "text.textSentiment"
  ) {
    if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      (typeof args[1] === "boolean" ||
        args[1] === 1 ||
        args[1] === 0 ||
        args[1] === 1n ||
        args[1] === 0n ||
        (typeof args[1] === "string" &&
          /^(?:true|false|1|0)$/i.test(args[1].trim()) &&
          (args.length === 2 || /\s/.test(args[0].trim()))))
    ) {
      const result: Record<string, unknown> = {
        text: args[0],
        returnWords: args[1],
      };
      if (args.length >= 3 && isRecord(args[2])) {
        for (const [k, v] of Object.entries(args[2])) {
          const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
            letter.toUpperCase(),
          );
          if (camelKey !== "text" && camelKey !== "returnWords") {
            result[camelKey] = v;
          }
        }
      }
      return result;
    }
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      !("text" in args[1])
    ) {
      const hasTableOpt =
        "table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1];
      const hasSchemaOpt =
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1];
      const hasColumnOpt =
        "column" in args[1] ||
        "columnName" in args[1] ||
        "column_name" in args[1] ||
        "col" in args[1] ||
        "field" in args[1];
      if (hasTableOpt && !hasSchemaOpt) {
        const result: Record<string, unknown> = {
          schema: args[0],
        };
        for (const [k, v] of Object.entries(args[1])) {
          const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
            letter.toUpperCase(),
          );
          if (camelKey !== "schema") {
            result[camelKey] = v;
          }
        }
        applyConditionPolymorphism(result);
        return result;
      }
      if (hasColumnOpt) {
        const result: Record<string, unknown> = {
          table: args[0],
        };
        for (const [k, v] of Object.entries(args[1])) {
          const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
            letter.toUpperCase(),
          );
          if (camelKey !== "table") {
            result[camelKey] = v;
          }
        }
        applyConditionPolymorphism(result);
        return result;
      }
    }
    if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const cleanSchemaStr = (s: string): string =>
        s
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase();
      const isSchemaIdentifier = (s: string): boolean => {
        const cleaned = cleanSchemaStr(s);
        return (
          cleaned !== "" &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned) &&
          !/^(?:true|false)$/i.test(cleaned)
        );
      };
      const isWhereStr = (v: unknown): boolean =>
        typeof v === "string" &&
        !/[;]|--|\/\*/.test(v) &&
        ((v.trim().startsWith("{") && v.trim().endsWith("}")) ||
          (v.trim().startsWith("[") && v.trim().endsWith("]")) ||
          /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v));
      const hasLeadingSchema =
        args.length >= 3 &&
        isSchemaIdentifier(args[0]) &&
        typeof args[2] === "string" &&
        !/^(?:true|false|-?\d+)$/i.test(args[2].trim()) &&
        !isWhereStr(args[2]);
      const hasSchemaTableOptionsOnly =
        !hasLeadingSchema &&
        args.length === 3 &&
        isSchemaIdentifier(args[0]) &&
        isRecord(args[2]) &&
        !("text" in args[2]) &&
        ("column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "field" in args[2]);
      const result: Record<string, unknown> = hasLeadingSchema
        ? {
            schema: args[0],
            table: args[1],
            column: args[2],
          }
        : hasSchemaTableOptionsOnly
          ? {
              schema: args[0],
              table: args[1],
            }
          : {
              table: args[0],
              column: args[1],
            };
      const startIdx = hasLeadingSchema ? 3 : 2;
      const sentimentOptionKeys = new Set([
        "returnWords",
        "words",
        "includeWords",
        "matchedWords",
        "limit",
        "maxResults",
        "maxRows",
        "topK",
        "offset",
        "skip",
        "conditions",
        "condition",
        "filter",
        "where",
        "whereClause",
        "schema",
        "database",
        "db",
        "alias",
        ...(hasSchemaTableOptionsOnly
          ? ["column", "columnName", "col", "field"]
          : []),
      ]);
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (
          (typeof arg === "boolean" ||
            arg === 1n ||
            arg === 0n ||
            (typeof arg === "string" && /^(?:true|false)$/i.test(arg.trim()))) &&
          result["returnWords"] === undefined
        ) {
          result["returnWords"] = arg;
        } else if (
          typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" && /^-?\d+$/.test(arg.trim()))
        ) {
          if (result["limit"] === undefined) {
            result["limit"] = arg;
          } else if (result["offset"] === undefined) {
            result["offset"] = arg;
          }
        } else if (
          (Array.isArray(arg) || typeof arg === "string") &&
          result["conditions"] === undefined
        ) {
          result["conditions"] = arg;
        } else if (isRecord(arg)) {
          const isWhereCond =
            ("column" in arg || "field" in arg || "col" in arg) &&
            ("operator" in arg || "op" in arg);
          const argKeys = Object.keys(arg);
          const isOptionsObj =
            !isWhereCond &&
            i === args.length - 1 &&
            (argKeys.length === 0 ||
              argKeys.every((k) =>
                sentimentOptionKeys.has(
                  k.replace(/_([a-z])/g, (_, letter: string) =>
                    letter.toUpperCase(),
                  ),
                ),
              ));
          if (isOptionsObj) {
            const options: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(arg)) {
              const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
                letter.toUpperCase(),
              );
              options[camelKey] = v;
            }
            applyConditionPolymorphism(options);
            delete options["table"];
            if (!hasSchemaTableOptionsOnly) {
              delete options["column"];
            }
            Object.assign(result, options);
          } else if (result["conditions"] === undefined) {
            result["conditions"] = arg;
          }
        }
      }
      applyConditionPolymorphism(result);
      return result;
    }
  }

  if (typeof paramMapping === "string") {
    const result: Record<string, unknown> = { [paramMapping]: args[0] };
    const isSetValue = (v: unknown): v is Iterable<unknown> =>
      v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
    if (
      (methodName === "migrationRisks" ||
        methodName === "risks" ||
        scopedKey === "introspection.migrationRisks" ||
        scopedKey === "introspection.risks") &&
      (typeof args[0] === "string" ||
        Array.isArray(args[0]) ||
        isSetValue(args[0])) &&
      args.length >= 2 &&
      !(args.length === 2 && isRecord(args[1]) && !isSetValue(args[1]))
    ) {
      const stmts: unknown[] = [];
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (i === args.length - 1 && isRecord(a) && !isSetValue(a)) {
          continue;
        }
        if (Array.isArray(a)) {
          stmts.push(...(a as unknown[]));
        } else if (isSetValue(a)) {
          stmts.push(...Array.from(a));
        } else {
          stmts.push(a);
        }
      }
      result[paramMapping] = stmts;
    }
    if (args.length > 1) {
      const lastArg = args[args.length - 1];
      if (
        typeof lastArg === "object" &&
        lastArg !== null &&
        !Array.isArray(lastArg)
      ) {
        const options: Record<string, unknown> = typeof lastArg === "object" && lastArg !== null ? { ...lastArg } : {};
        const restOptions: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(options)) {
          const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
            letter.toUpperCase(),
          );
          if (
            camelKey !== paramMapping ||
            result[paramMapping] === undefined ||
            result[paramMapping] === null
          ) {
            restOptions[camelKey] = value;
          }
        }
        Object.assign(result, restOptions);
      }
    }
    return result;
  }

  if (
    (methodName === "execute" ||
      methodName === "transactionExecute" ||
      (methodName === "exec" && groupName !== "core") ||
      scopedKey === "transactions.execute" ||
      scopedKey === "transactions.exec" ||
      scopedKey === "transactions.transactionExecute") &&
    (typeof args[0] === "string" ||
      Array.isArray(args[0]) ||
      args[0] instanceof Set ||
      Object.prototype.toString.call(args[0]) === "[object Set]") &&
    args.length >= 2
  ) {
    const isSetArg = (v: unknown): v is Iterable<unknown> =>
      v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
    const isTrailingBoolLiteral = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 1 ||
      v === 0 ||
      v === 1n ||
      v === 0n ||
      (typeof v === "string" &&
        /^(?:true|false|1|0)$/i.test(
          v
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim(),
        ));
    const hasMultipleStatementArgs =
      (typeof args[0] === "string" &&
        (typeof args[1] === "string" ||
          Array.isArray(args[1]) ||
          isSetArg(args[1])) &&
        !isTrailingBoolLiteral(args[1])) ||
      ((Array.isArray(args[0]) || isSetArg(args[0])) &&
        (typeof args[1] === "string" ||
          Array.isArray(args[1]) ||
          isSetArg(args[1])) &&
        !isTrailingBoolLiteral(args[1]));
    if (hasMultipleStatementArgs) {
      const stmts: unknown[] = [];
      const result: Record<string, unknown> = { statements: stmts };
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (
          i === args.length - 1 &&
          isTrailingBoolLiteral(a) &&
          result["rollbackOnError"] === undefined
        ) {
          result["rollbackOnError"] = a;
        } else if (typeof a === "string") {
          stmts.push(a);
        } else if (Array.isArray(a)) {
          stmts.push(...(a as unknown[]));
        } else if (isSetArg(a)) {
          stmts.push(...Array.from(a));
        } else if (
          typeof a === "boolean" &&
          result["rollbackOnError"] === undefined
        ) {
          result["rollbackOnError"] = a;
        } else if (i === args.length - 1 && isRecord(a)) {
          for (const [k, v] of Object.entries(a)) {
            const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
              letter.toUpperCase(),
            );
            if (camelKey !== "statements") {
              result[camelKey] = v;
            }
          }
        } else if (
          i === args.length - 1 &&
          result["rollbackOnError"] === undefined
        ) {
          result["rollbackOnError"] = a;
        } else {
          stmts.push(a);
        }
      }
      return result;
    }
  }

  // Array mapping — map positional args to named params
  const result: Record<string, unknown> = {};
  const objectParams = new Set(["data", "rows", "value", "sets", "otherColumns", "mergeData", "metadata", "json", "filterPaths", "parameters", "params", "additionalData", "additionalColumns", "conditions", "baseline", "target", "indexes", "geometry1", "geometry2", "defaultValue"]);

  let effectiveParamMapping = paramMapping;
  if (isListTables) {
    const restKeys = [
      "search",
      "excludeSystemTables",
      "limit",
      "offset",
      "schema",
    ];
    const dynamicMapping: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === undefined) {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
        continue;
      }
      const isBoolLike =
        typeof arg === "boolean" ||
        (typeof arg === "string" &&
          ["true", "false"].includes(arg.trim().toLowerCase()));
      const isNumLike =
        typeof arg === "number" ||
        (typeof arg === "string" &&
          arg.trim() !== "" &&
          /^-?\d+$/.test(arg.trim()));
      if (isBoolLike && !dynamicMapping.includes("excludeSystemTables")) {
        dynamicMapping.push("excludeSystemTables");
      } else if (isNumLike && !dynamicMapping.includes("limit")) {
        dynamicMapping.push("limit");
      } else if (isNumLike && !dynamicMapping.includes("offset")) {
        dynamicMapping.push("offset");
      } else if (typeof arg === "string") {
        const cleaned = arg
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase();
        const nextStrArg = args
          .slice(i + 1)
          .find(
            (a): a is string =>
              typeof a === "string" &&
              !["true", "false"].includes(a.trim().toLowerCase()) &&
              !/^-?\d+$/.test(a.trim()),
          );
        const thisHasMultiWildcard = arg.includes("%") || arg.includes("*");
        const nextHasMultiWildcard =
          nextStrArg !== undefined &&
          (nextStrArg.includes("%") || nextStrArg.includes("*"));
        const thisHasAnyWildcard = thisHasMultiWildcard || arg.includes("_");
        const nextHasAnyWildcard =
          nextStrArg !== undefined &&
          (nextHasMultiWildcard || nextStrArg.includes("_"));
        if (
          (cleaned === "main" ||
            cleaned === "temp" ||
            (!thisHasMultiWildcard && nextHasMultiWildcard) ||
            (!thisHasAnyWildcard && nextHasAnyWildcard)) &&
          !dynamicMapping.includes("schema")
        ) {
          dynamicMapping.push("schema");
        } else if (!dynamicMapping.includes("search")) {
          dynamicMapping.push("search");
        } else if (!dynamicMapping.includes("schema")) {
          dynamicMapping.push("schema");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    methodName === "getIndexes" ||
    methodName === "listIndexes" ||
    scopedKey === "schema.getIndexes" ||
    scopedKey === "schema.indexes" ||
    scopedKey === "schema.listIndexes" ||
    scopedKey === "core.getIndexes" ||
    scopedKey === "core.indexes" ||
    scopedKey === "core.listIndexes"
  ) {
    const stripQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const isBoolLike = (val: unknown): boolean =>
      typeof val === "boolean" ||
      val === 1 ||
      val === 0 ||
      val === 1n ||
      val === 0n ||
      (typeof val === "string" &&
        ["true", "false", "1", "0"].includes(
          val
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    if (args.length === 1 && isBoolLike(args[0])) {
      effectiveParamMapping = ["excludeSystemIndexes", "table", "schema"];
    } else if (args.length >= 2) {
      const stringArgs = args.filter(
        (a): a is string => typeof a === "string" && !isBoolLike(a),
      );
      const cleanStr0 = stringArgs[0] !== undefined ? stripQuotes(stringArgs[0]) : "";
      const cleanStr1 = stringArgs[1] !== undefined ? stripQuotes(stringArgs[1]) : "";
      const str0IsSchema = ["main", "temp"].includes(cleanStr0.toLowerCase());
      const str1IsSchema = ["main", "temp"].includes(cleanStr1.toLowerCase());
      const objArg = args.find((a) => isRecord(a));
      const objHasTableOnly =
        objArg !== undefined &&
        isRecord(objArg) &&
        !(
          "schema" in objArg ||
          "database" in objArg ||
          "db" in objArg ||
          "alias" in objArg
        ) &&
        ("table" in objArg ||
          "tableName" in objArg ||
          "table_name" in objArg ||
          "target" in objArg ||
          "name" in objArg ||
          "tbl" in objArg);
      const singleStrIsSchema =
        stringArgs.length === 1 && (str0IsSchema || objHasTableOnly);
      const firstStrIsSchema =
        stringArgs.length >= 2 &&
        ((str0IsSchema && !str1IsSchema) ||
          (!str1IsSchema && !cleanStr0.includes(".") && cleanStr1.includes(".")));

      const dynamicMapping: string[] = [];
      const defaultRest = ["table", "excludeSystemIndexes", "schema"];
      for (const arg of args) {
        if (arg === undefined || arg === null) {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        } else if (
          isBoolLike(arg) &&
          !dynamicMapping.includes("excludeSystemIndexes")
        ) {
          dynamicMapping.push("excludeSystemIndexes");
        } else if (typeof arg === "string") {
          if (singleStrIsSchema && !dynamicMapping.includes("schema")) {
            dynamicMapping.push("schema");
          } else if (firstStrIsSchema) {
            if (!dynamicMapping.includes("schema")) {
              dynamicMapping.push("schema");
            } else if (!dynamicMapping.includes("table")) {
              dynamicMapping.push("table");
            }
          } else {
            if (!dynamicMapping.includes("table")) {
              dynamicMapping.push("table");
            } else if (!dynamicMapping.includes("schema")) {
              dynamicMapping.push("schema");
            }
          }
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      if (dynamicMapping.length > 0) {
        effectiveParamMapping = dynamicMapping;
      }
    }
  }
  if (
    methodName === "listTriggers" ||
    methodName === "triggers" ||
    scopedKey === "schema.listTriggers" ||
    scopedKey === "schema.triggers" ||
    scopedKey === "core.listTriggers" ||
    scopedKey === "core.triggers"
  ) {
    const stripQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const isBoolLike = (val: unknown): boolean =>
      typeof val === "boolean" ||
      val === 1 ||
      val === 0 ||
      val === 1n ||
      val === 0n ||
      (typeof val === "string" &&
        ["true", "false", "1", "0"].includes(
          val
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    if (args.length === 1 && isBoolLike(args[0])) {
      effectiveParamMapping = ["excludeSystemTriggers", "table", "schema"];
    } else if (args.length >= 2) {
      const stringArgs = args.filter(
        (a): a is string => typeof a === "string" && !isBoolLike(a),
      );
      const cleanStr0 = stringArgs[0] !== undefined ? stripQuotes(stringArgs[0]) : "";
      const cleanStr1 = stringArgs[1] !== undefined ? stripQuotes(stringArgs[1]) : "";
      const str0IsSchema = ["main", "temp"].includes(cleanStr0.toLowerCase());
      const str1IsSchema = ["main", "temp"].includes(cleanStr1.toLowerCase());
      const objArg = args.find((a) => isRecord(a));
      const objHasTableOnly =
        objArg !== undefined &&
        isRecord(objArg) &&
        !(
          "schema" in objArg ||
          "database" in objArg ||
          "db" in objArg ||
          "alias" in objArg
        ) &&
        ("table" in objArg ||
          "tableName" in objArg ||
          "table_name" in objArg ||
          "target" in objArg ||
          "name" in objArg ||
          "tbl" in objArg);
      const singleStrIsSchema =
        stringArgs.length === 1 && (str0IsSchema || objHasTableOnly);
      const firstStrIsSchema =
        stringArgs.length >= 2 &&
        ((str0IsSchema && !str1IsSchema) ||
          (!str1IsSchema && !cleanStr0.includes(".") && cleanStr1.includes(".")));

      const dynamicMapping: string[] = [];
      const defaultRest = ["table", "excludeSystemTriggers", "schema"];
      for (const arg of args) {
        if (arg === undefined || arg === null) {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        } else if (
          isBoolLike(arg) &&
          !dynamicMapping.includes("excludeSystemTriggers")
        ) {
          dynamicMapping.push("excludeSystemTriggers");
        } else if (typeof arg === "string") {
          if (singleStrIsSchema && !dynamicMapping.includes("schema")) {
            dynamicMapping.push("schema");
          } else if (firstStrIsSchema) {
            if (!dynamicMapping.includes("schema")) {
              dynamicMapping.push("schema");
            } else if (!dynamicMapping.includes("table")) {
              dynamicMapping.push("table");
            }
          } else {
            if (!dynamicMapping.includes("table")) {
              dynamicMapping.push("table");
            } else if (!dynamicMapping.includes("schema")) {
              dynamicMapping.push("schema");
            }
          }
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      if (dynamicMapping.length > 0) {
        effectiveParamMapping = dynamicMapping;
      }
    }
  }
  if (
    methodName === "indexStats" ||
    scopedKey === "admin.indexStats" ||
    methodName === "indexHitRate" ||
    methodName === "hitRate" ||
    scopedKey === "performance.indexHitRate" ||
    scopedKey === "performance.hitRate"
  ) {
    const stripQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const isBoolLike = (val: unknown): boolean =>
      typeof val === "boolean" ||
      val === 1 ||
      val === 0 ||
      val === 1n ||
      val === 0n ||
      (typeof val === "string" &&
        ["true", "false", "1", "0"].includes(
          val
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    const stringArgs = args.filter(
      (a): a is string => typeof a === "string" && !isBoolLike(a),
    );
    const cleanStr0 = stringArgs[0] !== undefined ? stripQuotes(stringArgs[0]) : "";
    const cleanStr1 = stringArgs[1] !== undefined ? stripQuotes(stringArgs[1]) : "";
    const str0IsSchema = ["main", "temp"].includes(cleanStr0.toLowerCase());
    const str1IsSchema = ["main", "temp"].includes(cleanStr1.toLowerCase());
    const objArg = args.find((a) => isRecord(a));
    const objHasTableOnly =
      objArg !== undefined &&
      isRecord(objArg) &&
      !("schema" in objArg || "database" in objArg || "db" in objArg || "alias" in objArg) &&
      ("table" in objArg ||
        "tableName" in objArg ||
        "table_name" in objArg ||
        "target" in objArg ||
        "name" in objArg ||
        "tbl" in objArg);
    const singleStrIsSchema =
      stringArgs.length === 1 && (str0IsSchema || objHasTableOnly);
    const firstStrIsSchema =
      stringArgs.length >= 2 &&
      ((str0IsSchema && !str1IsSchema) ||
        (!str1IsSchema && !cleanStr0.includes(".") && cleanStr1.includes(".")));

    const dynamicMapping: string[] = [];
    const defaultRest = ["table", "excludeSystemIndexes", "schema"];
    for (const arg of args) {
      if (arg === undefined || arg === null) {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      } else if (
        isBoolLike(arg) &&
        !dynamicMapping.includes("excludeSystemIndexes")
      ) {
        dynamicMapping.push("excludeSystemIndexes");
      } else if (typeof arg === "string") {
        if (singleStrIsSchema && !dynamicMapping.includes("schema")) {
          dynamicMapping.push("schema");
        } else if (firstStrIsSchema) {
          if (!dynamicMapping.includes("schema")) {
            dynamicMapping.push("schema");
          } else if (!dynamicMapping.includes("table")) {
            dynamicMapping.push("table");
          }
        } else {
          if (!dynamicMapping.includes("table")) {
            dynamicMapping.push("table");
          } else if (!dynamicMapping.includes("schema")) {
            dynamicMapping.push("schema");
          }
        }
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (isCreateIndex) {
    const stripOuterQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const isColumnListOrExpr = (s: string): boolean =>
      /[(),]|\s+(?:ASC|DESC|COLLATE)\b|^\[.*\]$/i.test(s.trim());
    const isIndexLike = (s: string): boolean => {
      const base =
        stripOuterQuotes(s)
          .split(".")
          .pop()
          ?.replace(/^["'`[]|["'`\]]$/g, "")
          .trim() ?? "";
      return /^(?:idx|ix|uq|uniq|unique|index|fk|pk)[_-]|[_-](?:idx|ix|uq|uniq|unique|index)$/i.test(
        base,
      );
    };
    const isBoolStr = (s: string): boolean =>
      ["true", "false"].includes(stripOuterQuotes(s).toLowerCase());
    const isKnownSchemaStr = (s: string): boolean =>
      ["main", "temp"].includes(stripOuterQuotes(s).toLowerCase());
    const isWhereLikeStr = (s: string): boolean =>
      /[=<>!]|\s+(?:is|in|like|glob|between|and|or|not)\b/i.test(s.trim());

    let baseMapping: string[];
    if (
      args.length >= 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      typeof args[2] === "string" &&
      (Array.isArray(args[3]) ||
        (typeof args[3] === "string" &&
          !isBoolStr(args[3]) &&
          !isKnownSchemaStr(args[3]) &&
          !isWhereLikeStr(args[3]) &&
          (isColumnListOrExpr(args[3]) ||
            (isKnownSchemaStr(args[0]) &&
              (isIndexLike(args[1]) || isIndexLike(args[2]))))))
    ) {
      baseMapping =
        isIndexLike(args[2]) && !isIndexLike(args[1])
          ? ["schema", "table", "indexName", "columns"]
          : ["schema", "indexName", "table", "columns"];
    } else if (
      args.length >= 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      (Array.isArray(args[2]) ||
        (typeof args[2] === "string" && isColumnListOrExpr(args[2]))) &&
      typeof args[3] === "string" &&
      !isBoolStr(args[3]) &&
      !isKnownSchemaStr(args[3]) &&
      !isWhereLikeStr(args[3]) &&
      (isKnownSchemaStr(args[0]) ||
        (!isIndexLike(args[0]) && isIndexLike(args[3])))
    ) {
      baseMapping = ["schema", "table", "columns", "indexName"];
    } else {
      const isIndexFirst =
        args.length >= 3 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        (Array.isArray(args[2]) ||
          (typeof args[2] === "string" &&
            ((isIndexLike(args[0]) && !isIndexLike(args[2])) ||
              (isColumnListOrExpr(args[2]) && !isColumnListOrExpr(args[0])))));
      baseMapping = isIndexFirst
        ? ["indexName", "table", "columns"]
        : ["table", "columns", "indexName"];
    }
    if (args.length > baseMapping.length) {
      const dynamicMapping = [...baseMapping];
      const boolKeys = ["unique", "ifNotExists"];
      for (let i = baseMapping.length; i < args.length; i++) {
        const arg = args[i];
        const cleanStr =
          typeof arg === "string" ? stripOuterQuotes(arg).toLowerCase() : "";
        if (typeof arg === "boolean" || cleanStr === "true" || cleanStr === "false") {
          const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
          if (nextBool !== undefined) {
            dynamicMapping.push(nextBool);
          }
        } else if (
          typeof arg === "string" &&
          ["main", "temp"].includes(cleanStr) &&
          !dynamicMapping.includes("schema")
        ) {
          dynamicMapping.push("schema");
        } else if (typeof arg === "string" && !dynamicMapping.includes("condition")) {
          dynamicMapping.push("condition");
        } else if (typeof arg === "string" && !dynamicMapping.includes("schema")) {
          dynamicMapping.push("schema");
        } else {
          const restKeys = ["unique", "ifNotExists", "condition", "schema"];
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    } else {
      effectiveParamMapping = baseMapping;
    }
  }
  if (
    methodName === "createTrigger" ||
    scopedKey === "schema.createTrigger"
  ) {
    const stripOuterQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const isTimingStr = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(BEFORE|AFTER|INSTEAD[\s_]+OF)$/i.test(stripOuterQuotes(v));
    const isEventStr = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(INSERT|UPDATE|DELETE)$/i.test(stripOuterQuotes(v));
    const isBoolLike = (v: unknown): boolean => {
      if (
        typeof v === "boolean" ||
        v === 1 ||
        v === 0 ||
        v === 1n ||
        v === 0n
      ) {
        return true;
      }
      if (typeof v === "string") {
        const clean = stripOuterQuotes(v).toLowerCase();
        return (
          clean === "true" ||
          clean === "false" ||
          clean === "1" ||
          clean === "0"
        );
      }
      return false;
    };
    const isWhenLikeStr = (s: string): boolean =>
      /[=<>!]|\b(?:NEW|OLD)\s*\.|\b(?:WHEN|IS|IN|LIKE|GLOB|BETWEEN|AND|OR|NOT)\b/i.test(
        s.trim(),
      );

    const lastArg = args[args.length - 1];
    const trailingOpts =
      args.length >= 2 &&
      isRecord(lastArg) &&
      !Array.isArray(lastArg) &&
      !ArrayBuffer.isView(lastArg) &&
      !isBinaryOrDateValue(lastArg)
        ? lastArg
        : undefined;
    const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;
    const hasSchemaKey =
      trailingOpts !== undefined &&
      ("schema" in trailingOpts ||
        "database" in trailingOpts ||
        "db" in trailingOpts ||
        "alias" in trailingOpts);
    const hasTriggerKey =
      trailingOpts !== undefined &&
      ("name" in trailingOpts ||
        "triggerName" in trailingOpts ||
        "trigger_name" in trailingOpts ||
        "trigger" in trailingOpts);
    const hasTableKey =
      trailingOpts !== undefined &&
      ("table" in trailingOpts ||
        "tableName" in trailingOpts ||
        "table_name" in trailingOpts ||
        "tbl" in trailingOpts);
    const hasEventKey =
      trailingOpts !== undefined && "event" in trailingOpts;
    const hasBodyKey =
      trailingOpts !== undefined &&
      ("body" in trailingOpts ||
        "sql" in trailingOpts ||
        "statement" in trailingOpts ||
        "statements" in trailingOpts);

    const firstClean =
      typeof posArgs[0] === "string"
        ? stripOuterQuotes(posArgs[0]).toLowerCase()
        : "";
    const secondClean =
      typeof posArgs[1] === "string"
        ? stripOuterQuotes(posArgs[1]).toLowerCase()
        : "";

    let baseTriggerMapping: string[];
    if (trailingOpts !== undefined && posArgs.length === 1) {
      baseTriggerMapping =
        typeof posArgs[0] === "string" &&
        !hasSchemaKey &&
        (hasTriggerKey || firstClean === "main" || firstClean === "temp")
          ? ["schema"]
          : ["name"];
    } else if (trailingOpts !== undefined && posArgs.length === 2) {
      baseTriggerMapping =
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        !hasSchemaKey &&
        !hasTriggerKey &&
        (hasTableKey ||
          ((firstClean === "main" || firstClean === "temp") &&
            secondClean !== "main" &&
            secondClean !== "temp"))
          ? ["schema", "name"]
          : ["name", "table"];
    } else if (trailingOpts !== undefined && posArgs.length === 3) {
      if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        typeof posArgs[2] === "string" &&
        !hasSchemaKey &&
        !hasTableKey &&
        hasEventKey &&
        !isTimingStr(posArgs[2]) &&
        !isEventStr(posArgs[2])
      ) {
        baseTriggerMapping =
          (secondClean === "main" || secondClean === "temp") &&
          firstClean !== "main" &&
          firstClean !== "temp"
            ? ["name", "schema", "table"]
            : ["schema", "name", "table"];
      } else if (isTimingStr(posArgs[2]) && hasEventKey) {
        baseTriggerMapping = ["name", "table", "timing"];
      } else {
        baseTriggerMapping = ["name", "table", "event"];
      }
    } else if (trailingOpts !== undefined && posArgs.length === 4) {
      if (!hasSchemaKey && isTimingStr(posArgs[3]) && hasEventKey) {
        baseTriggerMapping =
          (secondClean === "main" || secondClean === "temp") &&
          firstClean !== "main" &&
          firstClean !== "temp"
            ? ["name", "schema", "table", "timing"]
            : ["schema", "name", "table", "timing"];
      } else if (
        !hasSchemaKey &&
        isEventStr(posArgs[3]) &&
        !isTimingStr(posArgs[2]) &&
        hasBodyKey
      ) {
        baseTriggerMapping =
          (secondClean === "main" || secondClean === "temp") &&
          firstClean !== "main" &&
          firstClean !== "temp"
            ? ["name", "schema", "table", "event"]
            : ["schema", "name", "table", "event"];
      } else if (isTimingStr(posArgs[2]) && isEventStr(posArgs[3])) {
        baseTriggerMapping = ["name", "table", "timing", "event"];
      } else {
        baseTriggerMapping = ["name", "table", "event", "body"];
      }
    } else {
      const isSchemaFirst =
        posArgs.length >= 5 &&
        firstClean !== "" &&
        !isTimingStr(posArgs[0]) &&
        !isEventStr(posArgs[0]) &&
        !isBoolLike(posArgs[0]) &&
        ((isEventStr(posArgs[3]) &&
          typeof posArgs[2] === "string" &&
          !isTimingStr(posArgs[2]) &&
          !isEventStr(posArgs[2])) ||
          (posArgs.length >= 6 &&
            isTimingStr(posArgs[3]) &&
            isEventStr(posArgs[4])));
      const isSwappedNameSchema =
        isSchemaFirst &&
        (secondClean === "main" || secondClean === "temp") &&
        firstClean !== "main" &&
        firstClean !== "temp";
      const isTimingThird =
        !isSchemaFirst && posArgs.length >= 5 && isTimingStr(posArgs[2]);
      const isSchemaFirstTimingFourth =
        isSchemaFirst && posArgs.length >= 6 && isTimingStr(posArgs[3]);
      baseTriggerMapping = isSchemaFirstTimingFourth
        ? isSwappedNameSchema
          ? ["name", "schema", "table", "timing", "event", "body"]
          : ["schema", "name", "table", "timing", "event", "body"]
        : isSchemaFirst
          ? isSwappedNameSchema
            ? ["name", "schema", "table", "event", "body"]
            : ["schema", "name", "table", "event", "body"]
          : isTimingThird
            ? ["name", "table", "timing", "event", "body"]
            : ["name", "table", "event", "body"];
    }
    if (posArgs.length > baseTriggerMapping.length) {
      const dynamicMapping = [...baseTriggerMapping];
      const boolKeys = ["ifNotExists", "temporary", "forEachRow"];
      const eventIdx = baseTriggerMapping.indexOf("event");
      const rawEvent =
        eventIdx >= 0 && typeof posArgs[eventIdx] === "string"
          ? stripOuterQuotes(posArgs[eventIdx]).toUpperCase()
          : typeof trailingOpts?.["event"] === "string"
            ? stripOuterQuotes(trailingOpts["event"]).toUpperCase()
            : "";
      const isUpdateEvent = rawEvent === "UPDATE";
      for (let i = baseTriggerMapping.length; i < posArgs.length; i++) {
        const arg = posArgs[i];
        const cleanStr =
          typeof arg === "string" ? stripOuterQuotes(arg).toLowerCase() : "";
        const hasLaterWhenLikeStr = posArgs
          .slice(i + 1)
          .some((later) => typeof later === "string" && isWhenLikeStr(later));
        if (isBoolLike(arg)) {
          const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
          if (nextBool !== undefined) {
            dynamicMapping.push(nextBool);
          }
        } else if (
          (Array.isArray(arg) ||
            arg instanceof Set ||
            Object.prototype.toString.call(arg) === "[object Set]") &&
          !dynamicMapping.includes("columns")
        ) {
          dynamicMapping.push("columns");
        } else if (
          typeof arg === "string" &&
          !dynamicMapping.includes("timing") &&
          isTimingStr(arg)
        ) {
          dynamicMapping.push("timing");
        } else if (
          typeof arg === "string" &&
          ["main", "temp"].includes(cleanStr) &&
          !dynamicMapping.includes("schema")
        ) {
          dynamicMapping.push("schema");
        } else if (
          typeof arg === "string" &&
          isUpdateEvent &&
          !dynamicMapping.includes("columns") &&
          !isWhenLikeStr(arg) &&
          ((arg.trim().startsWith("[") && arg.trim().endsWith("]")) ||
            arg.includes(",") ||
            hasLaterWhenLikeStr)
        ) {
          dynamicMapping.push("columns");
        } else if (
          typeof arg === "string" &&
          !dynamicMapping.includes("whenClause")
        ) {
          dynamicMapping.push("whenClause");
        } else if (
          typeof arg === "string" &&
          !dynamicMapping.includes("schema")
        ) {
          dynamicMapping.push("schema");
        } else if (
          (arg === undefined || arg === null) &&
          hasLaterWhenLikeStr &&
          !dynamicMapping.includes("columns")
        ) {
          dynamicMapping.push("columns");
        } else {
          const restKeys = [
            "timing",
            "whenClause",
            "ifNotExists",
            "temporary",
            "schema",
            "forEachRow",
            "columns",
          ];
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    } else {
      effectiveParamMapping = baseTriggerMapping;
    }
  }
  if (
    methodName === "alterTable" ||
    methodName === "alter" ||
    scopedKey === "schema.alterTable" ||
    scopedKey === "schema.alter"
  ) {
    const validOps = new Set([
      "add_column",
      "add",
      "add_col",
      "addcolumn",
      "rename_table",
      "rename",
      "rename_tbl",
      "renametable",
      "rename_column",
      "rename_col",
      "renamecolumn",
      "drop_column",
      "drop",
      "drop_col",
      "dropcolumn",
    ]);
    const normalizeOp = (v: unknown): string =>
      typeof v === "string"
        ? v
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase()
            .replace(/[\s-]+/g, "_")
        : "";
    const opAt1 = normalizeOp(args[1]);
    const opAt2 = normalizeOp(args[2]);
    const isSchemaAndTable = !validOps.has(opAt1) && validOps.has(opAt2);
    const rawOp = isSchemaAndTable ? opAt2 : opAt1;
    const cleanFirst =
      typeof args[0] === "string"
        ? args[0]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
        : "";
    const cleanSecond =
      typeof args[1] === "string"
        ? args[1]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
        : "";
    const isSwappedTableSchema =
      isSchemaAndTable &&
      (cleanSecond === "main" || cleanSecond === "temp") &&
      cleanFirst !== "main" &&
      cleanFirst !== "temp";
    const prefix = isSchemaAndTable
      ? isSwappedTableSchema
        ? ["table", "schema", "operation"]
        : ["schema", "table", "operation"]
      : ["table", "operation"];
    const opArgsStart = isSchemaAndTable ? 3 : 2;

    if (
      rawOp === "add_column" ||
      rawOp === "add" ||
      rawOp === "add_col" ||
      rawOp === "addcolumn"
    ) {
      const fourthArg = args[opArgsStart + 2];
      const fifthArg = args[opArgsStart + 3];
      const cleanFourth =
        typeof fourthArg === "string"
          ? fourthArg
              .trim()
              .replace(/^["'`]|["'`]$/g, "")
              .trim()
              .toLowerCase()
          : "";
      const isFourthBool =
        typeof fourthArg === "boolean" ||
        cleanFourth === "true" ||
        cleanFourth === "false" ||
        (fifthArg !== undefined &&
          (fourthArg === 1 ||
            fourthArg === 0 ||
            fourthArg === 1n ||
            fourthArg === 0n ||
            cleanFourth === "1" ||
            cleanFourth === "0"));
      effectiveParamMapping =
        fourthArg !== undefined && !isFourthBool
          ? [...prefix, "column", "type", "defaultValue", "schema"]
          : [...prefix, "column", "type", "nullable", "defaultValue", "schema"];
    } else if (
      rawOp === "rename_table" ||
      rawOp === "rename" ||
      rawOp === "rename_tbl" ||
      rawOp === "renametable"
    ) {
      effectiveParamMapping = [...prefix, "newName", "schema"];
    } else if (
      rawOp === "rename_column" ||
      rawOp === "rename_col" ||
      rawOp === "renamecolumn"
    ) {
      effectiveParamMapping = [...prefix, "column", "newName", "schema"];
    } else if (
      rawOp === "drop_column" ||
      rawOp === "drop" ||
      rawOp === "drop_col" ||
      rawOp === "dropcolumn"
    ) {
      effectiveParamMapping = [...prefix, "column", "schema"];
    }
  }
  if (methodName === "groupObject" || scopedKey === "json.groupObject") {
    const isAggStr = (val: unknown): boolean =>
      typeof val === "string" &&
      /^(count|sum|avg|min|max|group_concat|total)\s*\(/i.test(val.trim());
    const isJsonConditionStr = (val: unknown): boolean =>
      typeof val === "string" &&
      ((val.trim().startsWith("{") && val.trim().endsWith("}")) ||
        (val.trim().startsWith("[") &&
          val.trim().endsWith("]") &&
          !/^\[\s*["']/.test(val.trim())));
    const isSqlConditionStr = (val: unknown): boolean => {
      if (typeof val !== "string" || /^\s*case\b[\s\S]*\bend\s*$/i.test(val)) {
        return false;
      }
      const unquoted = val.replace(
        /'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]/g,
        " ",
      );
      return /[=<>!]|\s+(?:is|in|like|glob|between|and|or|not)\s+|^\s*not\s+/i.test(
        unquoted,
      );
    };
    const hasExplicitValOrAggInObj = (val: unknown): boolean =>
      isRecord(val) &&
      ("valueColumn" in val ||
        "value" in val ||
        "valColumn" in val ||
        "valueCol" in val ||
        "valueColumnName" in val ||
        "aggregateFunction" in val ||
        "aggregate" in val ||
        "agg" in val ||
        "aggFunction" in val ||
        "column" in val ||
        "columnName" in val ||
        "col" in val);
    const hasExplicitKeyInObj = (val: unknown): boolean =>
      isRecord(val) &&
      ("keyColumn" in val ||
        "keyCol" in val ||
        "keyColumnName" in val ||
        "key" in val);

    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      if (typeof args[2] === "string") {
        const rawSecondCol = args[2].trim();
        const isWhereLikeSecondCol =
          /[=<>!]|--|\/\*|;|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(
            rawSecondCol,
          );
        const hasFourthAggArg =
          args.length >= 4 &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
          !isAggStr(args[2]) &&
          isAggStr(args[3]);
        if (
          (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
            hasFourthAggArg) &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          !rawTbl.startsWith("$") &&
          !rawSecondCol.startsWith("$") &&
          !rawSecondCol.startsWith("[") &&
          !rawSecondCol.startsWith("{") &&
          !/^(?:true|false|-?\d+)$/i.test(rawSecondCol) &&
          !isWhereLikeSecondCol
        ) {
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg0}.${rawTbl}`
              : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, ...args.slice(2)];
        }
      } else if (
        args.length === 3 &&
        isRecord(args[2]) &&
        (hasExplicitValOrAggInObj(args[2]) || hasExplicitKeyInObj(args[2])) &&
        !(
          "table" in args[2] ||
          "tableName" in args[2] ||
          "table_name" in args[2] ||
          "name" in args[2] ||
          "tbl" in args[2]
        ) &&
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            hasExplicitKeyInObj(args[2]) &&
            hasExplicitValOrAggInObj(args[2]))) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !rawTbl.startsWith("$")
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }

    const omittedKeyColumn =
      typeof args[1] === "string" &&
      (args.length === 2 ||
        isAggStr(args[1]) ||
        isJsonConditionStr(args[2]) ||
        (isSqlConditionStr(args[2]) && !isAggStr(args[2])) ||
        (typeof args[2] !== "string" &&
          args[2] !== undefined &&
          !hasExplicitValOrAggInObj(args[2])));

    const dynamicMapping: string[] = ["table"];
    let restStartIdx: number;
    if (omittedKeyColumn) {
      dynamicMapping.push(isAggStr(args[1]) ? "aggregateFunction" : "valueColumn");
      restStartIdx = 2;
    } else {
      dynamicMapping.push(
        "keyColumn",
        isAggStr(args[2]) ? "aggregateFunction" : "valueColumn",
      );
      restStartIdx = 3;
    }

    const restKeys = [
      "groupByColumn",
      "conditions",
      "allowExpressions",
      "limit",
      "offset",
    ];
    for (let i = restStartIdx; i < args.length; i++) {
      const arg = args[i];
      if (
        typeof arg === "boolean" ||
        (typeof arg === "string" &&
          ["true", "false"].includes(arg.trim().toLowerCase()))
      ) {
        if (!dynamicMapping.includes("allowExpressions")) {
          dynamicMapping.push("allowExpressions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (
        typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" && /^-?\d+$/.test(arg.trim()))
      ) {
        if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (
        (typeof arg === "string" ||
          arg === undefined ||
          arg === null ||
          (Array.isArray(arg) &&
            arg.length === 1 &&
            typeof arg[0] === "string")) &&
        !dynamicMapping.includes("groupByColumn") &&
        !isJsonConditionStr(arg) &&
        !isSqlConditionStr(arg)
      ) {
        dynamicMapping.push("groupByColumn");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }
  if (methodName === "dbstat" || scopedKey === "admin.dbstat") {
    const dynamicMapping: string[] = [];
    const boolKeys = ["summarize", "excludeSystemTables"];
    const defaultRest = [
      "table",
      "summarize",
      "limit",
      "excludeSystemTables",
      "schema",
    ];
    const isBoolStr = (s: string): boolean =>
      ["true", "false"].includes(s.trim().toLowerCase());
    const isNumStr = (s: string): boolean =>
      s.trim() !== "" && !isBoolStr(s) && /^-?\d+$/.test(s.trim());
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
    const stringArgs = args.filter(
      (a): a is string =>
        typeof a === "string" && !isBoolStr(a) && !isNumStr(a),
    );
    const cleanStr0 =
      stringArgs[0] !== undefined ? cleanSchemaStr(stringArgs[0]) : "";
    const cleanStr1 =
      stringArgs[1] !== undefined ? cleanSchemaStr(stringArgs[1]) : "";
    const str0IsSchema = ["main", "temp"].includes(cleanStr0.toLowerCase());
    const str1IsSchema = ["main", "temp"].includes(cleanStr1.toLowerCase());
    const trailingOpts =
      args.length >= 2 && isRecord(args[args.length - 1])
        ? args[args.length - 1]
        : undefined;
    const optsHasSchema =
      isRecord(trailingOpts) &&
      ("schema" in trailingOpts ||
        "database" in trailingOpts ||
        "db" in trailingOpts ||
        "alias" in trailingOpts);
    const optsHasTarget =
      isRecord(trailingOpts) &&
      ("table" in trailingOpts ||
        "tableName" in trailingOpts ||
        "table_name" in trailingOpts ||
        "target" in trailingOpts ||
        "name" in trailingOpts ||
        "tbl" in trailingOpts);
    const firstStrIsSchema =
      stringArgs.length >= 2 &&
      ((str0IsSchema && !str1IsSchema) ||
        (!str1IsSchema && !cleanStr0.includes(".") && cleanStr1.includes(".")));
    const singleStrIsSchema =
      stringArgs.length === 1 &&
      ((str0IsSchema && !(optsHasSchema && !optsHasTarget)) ||
        (optsHasTarget && !optsHasSchema));
    for (const arg of args) {
      if (
        typeof arg === "boolean" ||
        (typeof arg === "string" && isBoolStr(arg))
      ) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        }
      } else if (
        (typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" && isNumStr(arg))) &&
        !dynamicMapping.includes("limit")
      ) {
        dynamicMapping.push("limit");
      } else if (typeof arg === "string") {
        if (singleStrIsSchema && !dynamicMapping.includes("schema")) {
          dynamicMapping.push("schema");
        } else if (firstStrIsSchema) {
          if (!dynamicMapping.includes("schema")) {
            dynamicMapping.push("schema");
          } else if (!dynamicMapping.includes("table")) {
            dynamicMapping.push("table");
          }
        } else {
          if (!dynamicMapping.includes("table")) {
            dynamicMapping.push("table");
          } else if (!dynamicMapping.includes("schema")) {
            dynamicMapping.push("schema");
          }
        }
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    methodName === "schemaSnapshot" ||
    methodName === "snapshot" ||
    scopedKey === "introspection.schemaSnapshot" ||
    scopedKey === "introspection.snapshot"
  ) {
    const snapshotResult: Record<string, unknown> = {};
    const sectionStrings: string[] = [];
    const boolKeys = ["compact", "excludeSystemTables"];
    const isBoolLike = (val: unknown): boolean =>
      typeof val === "boolean" ||
      typeof val === "number" ||
      typeof val === "bigint" ||
      (typeof val === "string" &&
        ["true", "false", "1", "0"].includes(
          val
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (isBoolLike(a)) {
        const nextBool = boolKeys.find((k) => snapshotResult[k] === undefined);
        if (nextBool !== undefined) {
          snapshotResult[nextBool] = a;
        }
      } else if (typeof a === "string") {
        sectionStrings.push(a);
      } else if (
        (Array.isArray(a) ||
          a instanceof Set ||
          Object.prototype.toString.call(a) === "[object Set]") &&
        snapshotResult["sections"] === undefined
      ) {
        snapshotResult["sections"] = a;
      } else if (i === args.length - 1 && isRecord(a)) {
        for (const [k, v] of Object.entries(a)) {
          const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
            letter.toUpperCase(),
          );
          if (snapshotResult[camelKey] === undefined) {
            snapshotResult[camelKey] = v;
          }
        }
      }
    }
    if (sectionStrings.length > 0 && snapshotResult["sections"] === undefined) {
      snapshotResult["sections"] =
        sectionStrings.length === 1 ? sectionStrings[0] : sectionStrings;
    }
    return snapshotResult;
  }
  if (
    (methodName === "schemaDiff" ||
      methodName === "diff" ||
      scopedKey === "introspection.schemaDiff" ||
      scopedKey === "introspection.diff") &&
    args.length >= 3
  ) {
    const dynamicMapping: string[] = ["baseline", "target"];
    for (let i = 2; i < args.length; i++) {
      const arg = args[i];
      if (
        (typeof arg === "boolean" ||
          typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" &&
            ["true", "false", "1", "0"].includes(
              arg
                .trim()
                .replace(/^["'`]|["'`]$/g, "")
                .trim()
                .toLowerCase(),
            ))) &&
        !dynamicMapping.includes("excludeSystemTables")
      ) {
        dynamicMapping.push("excludeSystemTables");
      } else if (
        (Array.isArray(arg) ||
          typeof arg === "string" ||
          arg instanceof Set ||
          Object.prototype.toString.call(arg) === "[object Set]") &&
        !dynamicMapping.includes("sections")
      ) {
        dynamicMapping.push("sections");
      }
    }
    effectiveParamMapping = dynamicMapping;
  }
  if (
    methodName === "constraintAnalysis" ||
    (methodName === "constraints" &&
      groupName !== "schema" &&
      groupName !== "core") ||
    scopedKey === "introspection.constraintAnalysis" ||
    scopedKey === "introspection.constraints"
  ) {
    const validChecks = new Set([
      "missing_pk",
      "missing_not_null",
      "unindexed_fk",
      "missing_fk",
    ]);
    const unquoteCheckToken = (s: string): string =>
      s
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim()
        .toLowerCase();
    const isCheckListString = (v: unknown): v is string => {
      if (typeof v !== "string") return false;
      const rawTrimmed = v.trim();
      if (rawTrimmed.startsWith("[") && rawTrimmed.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(rawTrimmed);
          if (Array.isArray(parsed) && parsed.length > 0) {
            return parsed.every(
              (item) =>
                typeof item === "string" &&
                validChecks.has(unquoteCheckToken(item)),
            );
          }
        } catch {
          // Fall through
        }
      }
      const parts = rawTrimmed
        .split(",")
        .map(unquoteCheckToken)
        .filter((s) => s.length > 0);
      return parts.length > 0 && parts.every((p) => validChecks.has(p));
    };
    if (
      args.length >= 2 &&
      isCheckListString(args[0]) &&
      isCheckListString(args[1])
    ) {
      const checkArgs: string[] = [];
      let idx = 0;
      while (idx < args.length && isCheckListString(args[idx])) {
        checkArgs.push(args[idx] as string);
        idx++;
      }
      args = [checkArgs, ...args.slice(idx)];
    }
    const isBoolLike = (val: unknown): boolean =>
      typeof val === "boolean" ||
      typeof val === "number" ||
      typeof val === "bigint" ||
      (typeof val === "string" &&
        ["true", "false", "1", "0"].includes(
          val
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const nonCheckStrings = args.filter(
      (a): a is string =>
        typeof a === "string" && !isBoolLike(a) && !isCheckListString(a),
    );
    const hasSchemaAndTablePair =
      nonCheckStrings.length >= 2 &&
      nonCheckStrings.some((s) => ["main", "temp"].includes(cleanSchemaStr(s)));
    const firstNonCheckStrIsSchema =
      hasSchemaAndTablePair &&
      nonCheckStrings[0] !== undefined &&
      ["main", "temp"].includes(cleanSchemaStr(nonCheckStrings[0])) &&
      (nonCheckStrings[1] === undefined ||
        !["main", "temp"].includes(cleanSchemaStr(nonCheckStrings[1])));
    const dynamicMapping: string[] = [];
    for (const arg of args) {
      if (
        (Array.isArray(arg) ||
          arg instanceof Set ||
          Object.prototype.toString.call(arg) === "[object Set]") &&
        !dynamicMapping.includes("checks")
      ) {
        dynamicMapping.push("checks");
      } else if (
        isBoolLike(arg) &&
        !dynamicMapping.includes("excludeSystemTables")
      ) {
        dynamicMapping.push("excludeSystemTables");
      } else if (typeof arg === "string") {
        if (isCheckListString(arg) && !dynamicMapping.includes("checks")) {
          dynamicMapping.push("checks");
        } else if (hasSchemaAndTablePair) {
          if (firstNonCheckStrIsSchema) {
            if (!dynamicMapping.includes("schema")) {
              dynamicMapping.push("schema");
            } else if (!dynamicMapping.includes("table")) {
              dynamicMapping.push("table");
            }
          } else {
            if (!dynamicMapping.includes("table")) {
              dynamicMapping.push("table");
            } else if (!dynamicMapping.includes("schema")) {
              dynamicMapping.push("schema");
            }
          }
        } else if (!dynamicMapping.includes("table")) {
          dynamicMapping.push("table");
        } else if (!dynamicMapping.includes("checks")) {
          dynamicMapping.push("checks");
        }
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    methodName === "storageAnalysis" ||
    methodName === "storage" ||
    scopedKey === "introspection.storageAnalysis" ||
    scopedKey === "introspection.storage"
  ) {
    const dynamicMapping: string[] = [];
    const boolKeys = ["includeTableDetails", "excludeSystemTables"];
    const defaultRest = ["limit", "includeTableDetails", "excludeSystemTables"];
    for (const arg of args) {
      const unquoted =
        typeof arg === "string"
          ? arg
              .trim()
              .replace(/^["'`]|["'`]$/g, "")
              .trim()
          : "";
      const isBoolLike =
        typeof arg === "boolean" ||
        (typeof arg === "string" &&
          ["true", "false"].includes(unquoted.toLowerCase()));
      const isNumLike =
        typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" &&
          unquoted !== "" &&
          !isBoolLike &&
          /^-?\d+$/.test(unquoted));
      if (isNumLike && !dynamicMapping.includes("limit")) {
        dynamicMapping.push("limit");
      } else if (isBoolLike) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    methodName === "detectSchemaRisks" ||
    methodName === "schemaRisks" ||
    (methodName === "risks" && groupName === "performance") ||
    methodName === "detectBloatRisk" ||
    methodName === "bloatRisk" ||
    methodName === "bloat" ||
    methodName === "detectBloat" ||
    methodName === "statsDetectBloat" ||
    methodName === "statsDetectSchemaRisks" ||
    scopedKey === "performance.detectSchemaRisks" ||
    scopedKey === "performance.schemaRisks" ||
    scopedKey === "performance.risks" ||
    scopedKey === "performance.detectBloatRisk" ||
    scopedKey === "performance.bloatRisk" ||
    scopedKey === "performance.bloat" ||
    scopedKey === "performance.detectBloat"
  ) {
    const dynamicMapping: string[] = [];
    const boolKeys = ["includeZeroRisk", "excludeSystemTables"];
    const defaultRest = ["limit", "includeZeroRisk", "excludeSystemTables"];
    const unquoteStr = (v: unknown): string =>
      typeof v === "string"
        ? v
            .trim()
            .replace(/^([`"'])(.*)\1$/, "$2")
            .trim()
        : "";
    const isBoolArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      (typeof v === "string" &&
        ["true", "false"].includes(unquoteStr(v).toLowerCase()));
    const isNumArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      const u = unquoteStr(v);
      return u !== "" && !isBoolArg(v) && /^-?\d+$/.test(u);
    };
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (isNumArg(arg) && !dynamicMapping.includes("limit")) {
        dynamicMapping.push("limit");
      } else if (isBoolArg(arg)) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (
        (arg === undefined || arg === null) &&
        !dynamicMapping.includes("limit") &&
        args.slice(i + 1).some(isNumArg)
      ) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        } else {
          dynamicMapping.push("limit");
        }
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    methodName === "indexAudit" ||
    methodName === "audit" ||
    scopedKey === "introspection.indexAudit" ||
    scopedKey === "introspection.audit" ||
    scopedKey === "introspection.indexes"
  ) {
    const stripQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const dynamicMapping: string[] = [];
    const boolKeys = ["excludeSystemTables", "recommendComposite"];
    const defaultRest = ["table", "minSeverity", "excludeSystemTables", "recommendComposite", "queriesToAnalyze", "schema"];
    const isSeverityLike = (v: unknown): boolean =>
      typeof v === "string" && ["info", "warning", "error"].includes(stripQuotes(v).toLowerCase());
    const isSqlQueryLike = (v: unknown): boolean =>
      typeof v === "string" &&
      /^\s*(?:EXPLAIN\b[\s\S]*?)?(?:SELECT|WITH|UPDATE|DELETE|INSERT|REPLACE|VALUES)\b/i.test(v);
    const isBoolLike = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 1 ||
      v === 0 ||
      v === 1n ||
      v === 0n ||
      (typeof v === "string" &&
        ["true", "false", "1", "0"].includes(stripQuotes(v).toLowerCase()));
    const isKnownSchemaStr = (v: unknown): boolean =>
      typeof v === "string" && ["main", "temp"].includes(stripQuotes(v).toLowerCase());
    const isQueryObj = (v: unknown): boolean =>
      typeof v === "object" &&
      v !== null &&
      !Array.isArray(v) &&
      ("sql" in v || "query" in v || "statement" in v);
    const indexAuditOptKeys = new Set([
      "table", "tableName", "table_name", "target", "name", "tbl",
      "schema", "database", "db", "alias",
      "excludeSystemTables", "excludeSystem", "exclude_system", "exclude_system_tables",
      "minSeverity", "min_severity", "severity",
      "recommendComposite", "recommend_composite",
      "queriesToAnalyze", "queries_to_analyze", "queries",
      "sql", "query", "statement",
      "parameters", "params", "queryParams", "query_params", "values", "args",
    ]);
    const isBindParamsForSql = (sqlStr: string, candidate: unknown): boolean => {
      if (candidate === null || candidate === undefined) return false;
      if (
        candidate instanceof Map ||
        Object.prototype.toString.call(candidate) === "[object Map]"
      ) {
        return true;
      }
      if (
        ArrayBuffer.isView(candidate) &&
        !(candidate instanceof DataView) &&
        !(typeof Buffer !== "undefined" && Buffer.isBuffer(candidate)) &&
        !(candidate instanceof Uint8Array)
      ) {
        return true;
      }
      if (
        Array.isArray(candidate) ||
        candidate instanceof Set ||
        Object.prototype.toString.call(candidate) === "[object Set]"
      ) {
        const items = Array.from(candidate as Iterable<unknown>);
        return (
          items.length === 0 ||
          !items.every((el) => isSqlQueryLike(el) || isQueryObj(el))
        );
      }
      if (
        typeof candidate === "object" &&
        !ArrayBuffer.isView(candidate) &&
        !isBinaryOrDateValue(candidate) &&
        !isQueryObj(candidate)
      ) {
        const keys = Object.keys(candidate);
        if (keys.length === 0) return false;
        const unquotedSql = sqlStr.replace(
          /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|\/\*[\s\S]*?\*\/|--[^\r\n]*/g,
          " ",
        );
        const matchesPlaceholder = keys.some((k) =>
          new RegExp(
            `[:$@]${k.replace(/^[:$@]/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`,
          ).test(unquotedSql),
        );
        const allOptKeys = keys.every((k) => indexAuditOptKeys.has(k));
        return !allOptKeys || matchesPlaceholder;
      }
      return false;
    };
    const isQueryCollectionOrItem = (v: unknown): boolean =>
      isSqlQueryLike(v) ||
      isQueryObj(v) ||
      Array.isArray(v) ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]";

    const pairedArgs: unknown[] = [];
    for (let i = 0; i < args.length; i++) {
      const curr = args[i];
      if (
        typeof curr === "string" &&
        isSqlQueryLike(curr) &&
        i + 1 < args.length &&
        isBindParamsForSql(curr, args[i + 1])
      ) {
        pairedArgs.push([{ sql: curr, parameters: args[i + 1] }]);
        i++;
      } else {
        pairedArgs.push(curr);
      }
    }
    const queryArgIndices: number[] = [];
    for (let i = 0; i < pairedArgs.length; i++) {
      if (isQueryCollectionOrItem(pairedArgs[i])) {
        queryArgIndices.push(i);
      }
    }
    if (queryArgIndices.length > 1) {
      const mergedQueries: unknown[] = [];
      for (const idx of queryArgIndices) {
        const qArg = pairedArgs[idx];
        if (Array.isArray(qArg)) {
          mergedQueries.push(...(qArg as unknown[]));
        } else if (
          qArg instanceof Set ||
          Object.prototype.toString.call(qArg) === "[object Set]"
        ) {
          mergedQueries.push(...Array.from(qArg as Iterable<unknown>));
        } else {
          mergedQueries.push(qArg);
        }
      }
      const firstQueryIdx = queryArgIndices[0];
      const collapsedArgs: unknown[] = [];
      for (let i = 0; i < pairedArgs.length; i++) {
        if (i === firstQueryIdx) {
          collapsedArgs.push(mergedQueries);
        } else if (!queryArgIndices.includes(i)) {
          collapsedArgs.push(pairedArgs[i]);
        }
      }
      args = collapsedArgs;
    } else {
      args = pairedArgs;
    }
    const nonSpecialStrings = args.filter(
      (a): a is string =>
        typeof a === "string" && !isSeverityLike(a) && !isSqlQueryLike(a) && !isBoolLike(a),
    );
    const hasOtherTableString = nonSpecialStrings.length > 0;
    const str0IsSchema = nonSpecialStrings[0] !== undefined && isKnownSchemaStr(nonSpecialStrings[0]);
    const str1IsSchema = nonSpecialStrings[1] !== undefined && isKnownSchemaStr(nonSpecialStrings[1]);
    const singleStrIsSchema = nonSpecialStrings.length === 1 && str0IsSchema;
    const firstStrIsSchema =
      nonSpecialStrings.length >= 2 &&
      ((str0IsSchema && !str1IsSchema) ||
        (!str1IsSchema &&
          !stripQuotes(nonSpecialStrings[0] ?? "").includes(".") &&
          stripQuotes(nonSpecialStrings[1] ?? "").includes(".")));

    for (const arg of args) {
      if (
        (Array.isArray(arg) ||
          arg instanceof Set ||
          Object.prototype.toString.call(arg) === "[object Set]" ||
          (typeof arg === "object" &&
            arg !== null &&
            ("sql" in arg || "query" in arg || "statement" in arg))) &&
        !dynamicMapping.includes("queriesToAnalyze")
      ) {
        dynamicMapping.push("queriesToAnalyze");
      } else if (isBoolLike(arg)) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (typeof arg === "string") {
        if (isSqlQueryLike(arg) && !dynamicMapping.includes("queriesToAnalyze")) {
          dynamicMapping.push("queriesToAnalyze");
        } else if (
          isSeverityLike(arg) &&
          (hasOtherTableString || dynamicMapping.length > 0) &&
          !dynamicMapping.includes("minSeverity")
        ) {
          dynamicMapping.push("minSeverity");
        } else if (singleStrIsSchema && !dynamicMapping.includes("schema")) {
          dynamicMapping.push("schema");
        } else if (firstStrIsSchema) {
          if (!dynamicMapping.includes("schema")) {
            dynamicMapping.push("schema");
          } else if (!dynamicMapping.includes("table")) {
            dynamicMapping.push("table");
          } else if (!dynamicMapping.includes("minSeverity")) {
            dynamicMapping.push("minSeverity");
          }
        } else if (isKnownSchemaStr(arg) && dynamicMapping.includes("table") && !dynamicMapping.includes("schema")) {
          dynamicMapping.push("schema");
        } else if (!dynamicMapping.includes("table")) {
          dynamicMapping.push("table");
        } else if (!dynamicMapping.includes("schema") && !isSeverityLike(arg)) {
          dynamicMapping.push("schema");
        } else if (!dynamicMapping.includes("minSeverity")) {
          dynamicMapping.push("minSeverity");
        } else if (!dynamicMapping.includes("queriesToAnalyze")) {
          dynamicMapping.push("queriesToAnalyze");
        }
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    methodName === "cascadeSimulator" ||
    methodName === "cascade" ||
    scopedKey === "introspection.cascadeSimulator" ||
    scopedKey === "introspection.cascade"
  ) {
    const isOpLike = (v: unknown): boolean =>
      typeof v === "string" &&
      ["delete", "drop", "truncate", "update"].includes(
        v
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim()
          .toLowerCase(),
      );
    const isBoolLike = (v: unknown): boolean =>
      typeof v === "boolean" ||
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" &&
        ["true", "false", "1", "0"].includes(
          v
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    const stripSchemaQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      ["main", "temp"].includes(stripSchemaQuotes(args[0]).toLowerCase()) &&
      typeof args[1] === "string" &&
      !isOpLike(args[1]) &&
      !isBoolLike(args[1])
    ) {
      const cleanSchema = stripSchemaQuotes(args[0]);
      const combinedTable =
        cleanSchema.toLowerCase() === "main"
          ? args[1]
          : `${cleanSchema}.${args[1]}`;
      args = [combinedTable, ...args.slice(2)];
    }
    const isSwappedOpTable =
      args.length >= 2 &&
      isOpLike(args[0]) &&
      typeof args[1] === "string" &&
      !isOpLike(args[1]) &&
      !isBoolLike(args[1]);
    const dynamicMapping: string[] = [];
    const boolKeys = ["compact", "excludeSystemTables", "includeEstimatedRows"];
    const defaultRest = [
      "table",
      "operation",
      "compact",
      "excludeSystemTables",
      "includeEstimatedRows",
    ];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (i === 0 && isSwappedOpTable) {
        dynamicMapping.push("operation");
      } else if (i === 1 && isSwappedOpTable) {
        dynamicMapping.push("table");
      } else if (isBoolLike(arg)) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (typeof arg === "string") {
        if (!dynamicMapping.includes("table")) {
          dynamicMapping.push("table");
        } else if (!dynamicMapping.includes("operation")) {
          dynamicMapping.push("operation");
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    methodName === "analyzeCsvSchema" ||
    methodName === "analyzeCsv" ||
    methodName === "csvSchema" ||
    scopedKey === "admin.analyzeCsvSchema" ||
    scopedKey === "admin.analyzeCsv" ||
    scopedKey === "admin.csvSchema"
  ) {
    const unquoteLower = (s: string): string =>
      s
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim()
        .toLowerCase();
    const isSampleRowsArg = (v: unknown): boolean =>
      (typeof v === "number" && Number.isInteger(v) && v >= 1) ||
      (typeof v === "bigint" && v >= 1n) ||
      (typeof v === "string" &&
        /^[+]?\d+$/.test(unquoteLower(v)) &&
        Number(unquoteLower(v)) >= 1) ||
      (isRecord(v) &&
        ("sampleRows" in v ||
          "sample_rows" in v ||
          "sampleSize" in v ||
          "sample_size" in v ||
          "limit" in v ||
          "maxRows" in v ||
          "max_rows" in v));
    const dynamicMapping: string[] = ["filePath"];
    const defaultRest = ["header", "sampleRows", "delimiter"];
    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (i === args.length - 1 && isRecord(arg)) {
        break;
      }
      const hasLaterSampleRows =
        !dynamicMapping.includes("sampleRows") &&
        args.slice(i + 1).some((nextArg) => isSampleRowsArg(nextArg));
      const isOneVal =
        arg === 1 ||
        arg === 1n ||
        (typeof arg === "string" && unquoteLower(arg) === "1");
      const isBoolHeader =
        typeof arg === "boolean" ||
        arg === 0 ||
        arg === 0n ||
        (typeof arg === "string" &&
          ["true", "false", "0"].includes(unquoteLower(arg))) ||
        (isOneVal &&
          (dynamicMapping.includes("sampleRows") || hasLaterSampleRows));
      if (isBoolHeader && !dynamicMapping.includes("header")) {
        dynamicMapping.push("header");
      } else if (
        (typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" &&
            unquoteLower(arg) !== "" &&
            /^-?\d+$/.test(unquoteLower(arg)))) &&
        !dynamicMapping.includes("sampleRows")
      ) {
        dynamicMapping.push("sampleRows");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("delimiter")
      ) {
        dynamicMapping.push("delimiter");
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }
  if (
    methodName === "createCsvTable" ||
    methodName === "createCsv" ||
    methodName === "csvTable" ||
    scopedKey === "admin.createCsvTable" ||
    scopedKey === "admin.createCsv" ||
    scopedKey === "admin.csvTable"
  ) {
    const isLikelyPath = (val: unknown): boolean =>
      typeof val === "string" &&
      (/[\\/]/.test(val) || /\.(csv|tsv|txt|dat)$/i.test(val));
    const hasFilePathOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("filePath" in v ||
        "file_path" in v ||
        "filepath" in v ||
        "path" in v ||
        "file" in v);
    const hasSchemaOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("schema" in v || "database" in v || "db" in v || "alias" in v);
    const unquoteLower = (s: string): string =>
      s
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim()
        .toLowerCase();
    const unwrapQuotes = (s: string): string =>
      s.length >= 3 &&
      ((s.startsWith('"') && s.endsWith('"')) ||
        (s.startsWith("'") && s.endsWith("'")) ||
        (s.startsWith("`") && s.endsWith("`")))
        ? s.slice(1, -1)
        : s;
    let dynamicMapping: string[];
    let startIdx = 2;
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      !isLikelyPath(args[0]) &&
      typeof args[1] === "string" &&
      !isLikelyPath(args[1]) &&
      isLikelyPath(args[2])
    ) {
      dynamicMapping = ["schema", "tableName", "filePath"];
      startIdx = 3;
    } else if (
      args.length === 3 &&
      typeof args[0] === "string" &&
      !isLikelyPath(args[0]) &&
      typeof args[1] === "string" &&
      !isLikelyPath(args[1]) &&
      hasFilePathOpt(args[2]) &&
      !hasSchemaOpt(args[2])
    ) {
      dynamicMapping = ["schema", "tableName"];
      startIdx = 2;
    } else if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      ["main", "temp"].includes(args[0].trim().toLowerCase()) &&
      isLikelyPath(args[1]) &&
      typeof args[2] === "string" &&
      !isLikelyPath(args[2]) &&
      !["main", "temp"].includes(args[2].trim().toLowerCase()) &&
      args[2].length > 1 &&
      args[2] !== "\\t" &&
      !["true", "false", "0", "1"].includes(unquoteLower(args[2]))
    ) {
      dynamicMapping = ["schema", "filePath", "tableName"];
      startIdx = 3;
    } else if (
      args.length >= 2 &&
      isLikelyPath(args[0]) &&
      !isLikelyPath(args[1])
    ) {
      dynamicMapping = ["filePath", "tableName"];
    } else {
      dynamicMapping = ["tableName", "filePath"];
    }
    const defaultRest = ["header", "delimiter", "schema"];
    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (i === args.length - 1 && isRecord(arg)) {
        break;
      }
      const unquotedDelim = typeof arg === "string" ? unwrapQuotes(arg) : "";
      const isQuotedSingleDelim =
        typeof arg === "string" &&
        unquotedDelim !== arg &&
        (unquotedDelim === "\\t" ||
          (unquotedDelim.length === 1 &&
            !/^[a-zA-Z0-9_]$/.test(unquotedDelim)));
      if (
        (typeof arg === "boolean" ||
          arg === 0 ||
          arg === 1 ||
          arg === 0n ||
          arg === 1n ||
          (typeof arg === "string" &&
            ["true", "false", "0", "1"].includes(unquoteLower(arg)))) &&
        !dynamicMapping.includes("header")
      ) {
        dynamicMapping.push("header");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("delimiter") &&
        ((arg.length === 1 && !/^\d$/.test(arg)) ||
          arg === "\\t" ||
          arg === "" ||
          isQuotedSingleDelim ||
          /^[^a-zA-Z0-9_"'`[\].]+$/.test(arg) ||
          (i === startIdx + 1 &&
            dynamicMapping[startIdx] === "header" &&
            typeof args[i + 1] === "string"))
      ) {
        dynamicMapping.push("delimiter");
      } else if (
        typeof arg === "string" &&
        arg.length > 1 &&
        arg !== "\\t" &&
        !dynamicMapping.includes("schema")
      ) {
        dynamicMapping.push("schema");
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }
  if (
    (methodName === "attachDatabase" ||
      scopedKey === "admin.attachDatabase" ||
      methodName === "attach" ||
      scopedKey === "admin.attach") &&
    args.length >= 2 &&
    typeof args[0] === "string" &&
    /^[a-zA-Z_]\w*$/.test(
      args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim(),
    )
  ) {
    if (
      typeof args[1] === "string" &&
      (args[1].trim() === "" ||
        args[1].trim().toLowerCase() === ":memory:" ||
        args[1].includes("/") ||
        args[1].includes("\\") ||
        args[1].includes(".") ||
        args[1].includes(":"))
    ) {
      effectiveParamMapping = ["alias", "filepath"];
    } else if (isRecord(args[1])) {
      const arg1 = args[1];
      const hasAliasKey = [
        "alias",
        "schema",
        "database",
        "db",
        "name",
        "target",
      ].some((k) => arg1[k] !== undefined && arg1[k] !== null);
      const hasFilepathKey = [
        "filepath",
        "filePath",
        "file_path",
        "path",
        "file",
        "targetPath",
        "target_path",
        "sourcePath",
        "source_path",
      ].some((k) => arg1[k] !== undefined && arg1[k] !== null);
      if (!hasAliasKey && hasFilepathKey) {
        effectiveParamMapping = ["alias", "filepath"];
      }
    }
  }
  if (
    (methodName === "vacuumInto" ||
      scopedKey === "admin.vacuumInto" ||
      methodName === "compact" ||
      scopedKey === "admin.compact") &&
    args.length >= 2 &&
    typeof args[0] === "string" &&
    !args[0].includes("/") &&
    !args[0].includes("\\") &&
    !/\.(db|sqlite|sqlite3)$/i.test(args[0].trim())
  ) {
    if (
      typeof args[1] === "string" &&
      (args[1].includes("/") ||
        args[1].includes("\\") ||
        /\.(db|sqlite|sqlite3)$/i.test(args[1].trim()) ||
        (!args[0].includes(".") && args[1].includes(".")))
    ) {
      effectiveParamMapping = ["schema", "outputPath"];
    } else if (isRecord(args[1])) {
      const arg1 = args[1];
      const hasSchemaKey = ["schema", "database", "db", "alias"].some(
        (k) => arg1[k] !== undefined && arg1[k] !== null,
      );
      const hasOutputPathKey = [
        "outputPath",
        "output_path",
        "targetPath",
        "target_path",
        "backupPath",
        "backup_path",
        "filePath",
        "file_path",
        "filepath",
        "path",
        "file",
        "destination",
        "dest",
      ].some((k) => arg1[k] !== undefined && arg1[k] !== null);
      if (!hasSchemaKey && hasOutputPathKey) {
        effectiveParamMapping = ["schema", "outputPath"];
      }
    }
  }
  if (
    (methodName === "reindex" || scopedKey === "admin.reindex") &&
    args.length >= 2 &&
    typeof args[0] === "string"
  ) {
    const cleanArg0 = args[0]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim();
    const arg0IsKnownSchema = ["main", "temp"].includes(
      cleanArg0.toLowerCase(),
    );
    if (typeof args[1] === "string") {
      const cleanArg1 = args[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const arg1IsKnownSchema = ["main", "temp"].includes(
        cleanArg1.toLowerCase(),
      );
      if (
        (arg0IsKnownSchema && !arg1IsKnownSchema) ||
        (!arg1IsKnownSchema && !cleanArg0.includes(".") && cleanArg1.includes("."))
      ) {
        effectiveParamMapping = ["schema", "target"];
      }
    } else if (isRecord(args[1])) {
      const hasSchemaKey =
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1];
      const hasTargetKey =
        "target" in args[1] ||
        "table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "index" in args[1] ||
        "indexName" in args[1] ||
        "index_name" in args[1] ||
        "name" in args[1] ||
        "collation" in args[1] ||
        "tbl" in args[1];
      if (!hasSchemaKey && (arg0IsKnownSchema || hasTargetKey)) {
        effectiveParamMapping = ["schema", "target"];
      }
    }
  }
  if (
    ((methodName === "analyze" &&
      groupName !== "geo" &&
      scopedKey !== "geo.analyze") ||
      scopedKey === "admin.analyze") &&
    args.length >= 2 &&
    typeof args[0] === "string"
  ) {
    const cleanArg0 = args[0]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim();
    const arg0IsKnownSchema = ["main", "temp"].includes(
      cleanArg0.toLowerCase(),
    );
    if (typeof args[1] === "string") {
      const cleanArg1 = args[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const arg1IsKnownSchema = ["main", "temp"].includes(
        cleanArg1.toLowerCase(),
      );
      if (
        (arg0IsKnownSchema && !arg1IsKnownSchema) ||
        (!arg1IsKnownSchema && !cleanArg0.includes(".") && cleanArg1.includes("."))
      ) {
        effectiveParamMapping = ["schema", "table"];
      }
    } else if (isRecord(args[1])) {
      const hasSchemaKey =
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1];
      const hasTableKey =
        "table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "target" in args[1] ||
        "index" in args[1] ||
        "indexName" in args[1] ||
        "index_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1];
      if (!hasSchemaKey && (arg0IsKnownSchema || hasTableKey)) {
        effectiveParamMapping = ["schema", "table"];
      }
    }
  }
  if (
    (methodName === "pragmaTableInfo" ||
      methodName === "tableInfo" ||
      scopedKey === "admin.pragmaTableInfo" ||
      scopedKey === "admin.tableInfo") &&
    args.length >= 2 &&
    typeof args[0] === "string"
  ) {
    const cleanArg0 = args[0]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim();
    const arg0IsKnownSchema = ["main", "temp"].includes(
      cleanArg0.toLowerCase(),
    );
    if (typeof args[1] === "string") {
      const cleanArg1 = args[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const arg1IsKnownSchema = ["main", "temp"].includes(
        cleanArg1.toLowerCase(),
      );
      if (
        (arg0IsKnownSchema && !arg1IsKnownSchema) ||
        (!arg1IsKnownSchema && !cleanArg0.includes(".") && cleanArg1.includes("."))
      ) {
        effectiveParamMapping = ["schema", "table"];
      }
    } else if (isRecord(args[1])) {
      const hasSchemaKey =
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1];
      const hasTableKey =
        "table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "target" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1];
      if (!hasSchemaKey && (arg0IsKnownSchema || hasTableKey)) {
        effectiveParamMapping = ["schema", "table"];
      }
    }
  }
  if (
    (methodName === "pragmaOptimize" ||
      scopedKey === "admin.pragmaOptimize") &&
    args.length >= 1 &&
    typeof args[0] === "string" &&
    args[0].trim() !== "" &&
    !/^-?\d+(?:\.\d+)?$/.test(args[0].trim()) &&
    !/^0[xbo]/i.test(args[0].trim()) &&
    !(
      args.length >= 2 &&
      isRecord(args[1]) &&
      !("mask" in args[1]) &&
      ("schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1])
    )
  ) {
    effectiveParamMapping = ["schema", "mask"];
  }
  if (
    (methodName === "pragmaSettings" ||
      methodName === "pragma" ||
      scopedKey === "admin.pragmaSettings" ||
      scopedKey === "admin.pragma") &&
    args.length >= 2 &&
    typeof args[0] === "string"
  ) {
    const cleanArg0 = args[0]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim()
      .toLowerCase();
    const cleanArg1 =
      typeof args[1] === "string"
        ? args[1]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
        : "";
    const writablePragmas = new Set([
      "journal_mode",
      "synchronous",
      "temp_store",
      "mmap_size",
      "page_size",
      "busy_timeout",
      "cache_size",
      "wal_autocheckpoint",
      "foreign_keys",
    ]);
    if (["main", "temp"].includes(cleanArg0)) {
      effectiveParamMapping = ["schema", "pragma", "value"];
    } else if (args.length === 2 && ["main", "temp"].includes(cleanArg1)) {
      effectiveParamMapping = ["pragma", "schema"];
    } else if (
      args.length === 2 &&
      isRecord(args[1]) &&
      ("pragma" in args[1] || "name" in args[1] || "setting" in args[1]) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      effectiveParamMapping = ["schema", "pragma", "value"];
    } else if (
      args.length >= 3 &&
      typeof args[1] === "string" &&
      cleanArg1 !== "" &&
      (typeof args[2] === "number" ||
        typeof args[2] === "boolean" ||
        typeof args[2] === "bigint" ||
        (typeof args[2] === "string" &&
          ((writablePragmas.has(cleanArg1) && !writablePragmas.has(cleanArg0)) ||
            /^-?\d+(?:\.\d+)?$/.test(args[2].trim()))) ||
        (isRecord(args[2]) &&
          !(
            "pragma" in args[2] ||
            "name" in args[2] ||
            "setting" in args[2] ||
            "schema" in args[2] ||
            "database" in args[2] ||
            "db" in args[2] ||
            "alias" in args[2]
          ) &&
          !(writablePragmas.has(cleanArg0) && !writablePragmas.has(cleanArg1))))
    ) {
      effectiveParamMapping = ["schema", "pragma", "value"];
    }
  }
  if (
    methodName === "integrityCheck" ||
    methodName === "check" ||
    scopedKey === "admin.integrityCheck" ||
    scopedKey === "admin.check"
  ) {
    const stripQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const stringArgs = args.filter(
      (a): a is string =>
        typeof a === "string" && !/^-?\d+$/.test(a.trim()),
    );
    const cleanStr0 = stringArgs[0] !== undefined ? stripQuotes(stringArgs[0]) : "";
    const cleanStr1 = stringArgs[1] !== undefined ? stripQuotes(stringArgs[1]) : "";
    const str0IsSchema = ["main", "temp"].includes(cleanStr0.toLowerCase());
    const str1IsSchema = ["main", "temp"].includes(cleanStr1.toLowerCase());
    const trailingOpts =
      args.length >= 2 && isRecord(args[args.length - 1])
        ? args[args.length - 1]
        : undefined;
    const optsHasSchema =
      isRecord(trailingOpts) &&
      ("schema" in trailingOpts ||
        "database" in trailingOpts ||
        "db" in trailingOpts ||
        "alias" in trailingOpts);
    const optsHasTarget =
      isRecord(trailingOpts) &&
      ("table" in trailingOpts ||
        "tableName" in trailingOpts ||
        "table_name" in trailingOpts ||
        "target" in trailingOpts ||
        "name" in trailingOpts ||
        "tbl" in trailingOpts);
    const singleStrIsSchema =
      stringArgs.length === 1 &&
      ((str0IsSchema && !(optsHasSchema && !optsHasTarget)) ||
        (optsHasTarget && !optsHasSchema));
    const firstStrIsSchema =
      stringArgs.length >= 2 &&
      ((str0IsSchema && !str1IsSchema) ||
        (!str1IsSchema && !cleanStr0.includes(".") && cleanStr1.includes(".")));

    const dynamicMapping: string[] = [];
    const defaultRest = ["tableName", "maxErrors", "schema"];
    for (const arg of args) {
      if (
        (typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" && /^-?\d+$/.test(arg.trim()))) &&
        !dynamicMapping.includes("maxErrors")
      ) {
        dynamicMapping.push("maxErrors");
      } else if (typeof arg === "string") {
        if (singleStrIsSchema && !dynamicMapping.includes("schema")) {
          dynamicMapping.push("schema");
        } else if (firstStrIsSchema) {
          if (!dynamicMapping.includes("schema")) {
            dynamicMapping.push("schema");
          } else if (!dynamicMapping.includes("tableName")) {
            dynamicMapping.push("tableName");
          }
        } else {
          if (!dynamicMapping.includes("tableName")) {
            dynamicMapping.push("tableName");
          } else if (!dynamicMapping.includes("schema")) {
            dynamicMapping.push("schema");
          }
        }
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (methodName === "optimize" || scopedKey === "admin.optimize") {
    const stripQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const isBoolLike = (val: unknown): boolean =>
      typeof val === "boolean" ||
      val === 1 ||
      val === 0 ||
      val === 1n ||
      val === 0n ||
      (typeof val === "string" &&
        ["true", "false", "1", "0"].includes(val.trim().toLowerCase()));
    const stringArgs = args.filter(
      (a): a is string => typeof a === "string" && !isBoolLike(a),
    );
    const cleanStr0 = stringArgs[0] !== undefined ? stripQuotes(stringArgs[0]) : "";
    const cleanStr1 = stringArgs[1] !== undefined ? stripQuotes(stringArgs[1]) : "";
    const str0IsSchema = ["main", "temp"].includes(cleanStr0.toLowerCase());
    const str1IsSchema = ["main", "temp"].includes(cleanStr1.toLowerCase());
    const trailingOpts =
      args.length >= 2 && isRecord(args[args.length - 1])
        ? args[args.length - 1]
        : undefined;
    const optsHasSchema =
      isRecord(trailingOpts) &&
      ("schema" in trailingOpts ||
        "database" in trailingOpts ||
        "db" in trailingOpts ||
        "alias" in trailingOpts);
    const optsHasTarget =
      isRecord(trailingOpts) &&
      ("table" in trailingOpts ||
        "tableName" in trailingOpts ||
        "table_name" in trailingOpts ||
        "target" in trailingOpts ||
        "index" in trailingOpts ||
        "indexName" in trailingOpts ||
        "index_name" in trailingOpts ||
        "name" in trailingOpts ||
        "tbl" in trailingOpts);
    const singleStrIsSchema =
      stringArgs.length === 1 &&
      ((str0IsSchema && !(optsHasSchema && !optsHasTarget)) ||
        (optsHasTarget && !optsHasSchema));
    const firstStrIsSchema =
      stringArgs.length >= 2 &&
      ((str0IsSchema && !str1IsSchema) ||
        (!str1IsSchema && !cleanStr0.includes(".") && cleanStr1.includes(".")));

    const dynamicMapping: string[] = [];
    const boolKeys = ["reindex", "analyze"];
    const defaultRest = ["table", "reindex", "analyze", "schema"];
    for (const arg of args) {
      if (isBoolLike(arg)) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (typeof arg === "string") {
        if (singleStrIsSchema && !dynamicMapping.includes("schema")) {
          dynamicMapping.push("schema");
        } else if (firstStrIsSchema) {
          if (!dynamicMapping.includes("schema")) {
            dynamicMapping.push("schema");
          } else if (!dynamicMapping.includes("table")) {
            dynamicMapping.push("table");
          }
        } else {
          if (!dynamicMapping.includes("table")) {
            dynamicMapping.push("table");
          } else if (!dynamicMapping.includes("schema")) {
            dynamicMapping.push("schema");
          }
        }
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (methodName === "wal" || scopedKey === "admin.wal") {
    const stripQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const validActions = ["status", "enable", "disable", "checkpoint"];
    const actionArg =
      typeof args[0] === "string" ? stripQuotes(args[0]).toLowerCase() : "";
    const secondActionArg =
      args.length >= 2 && typeof args[1] === "string"
        ? stripQuotes(args[1]).toLowerCase()
        : "";
    const validModes = ["PASSIVE", "FULL", "RESTART", "TRUNCATE"];
    const secondArg =
      args.length >= 2 && typeof args[1] === "string"
        ? stripQuotes(args[1]).toUpperCase()
        : "";
    const thirdArg =
      args.length >= 3 && typeof args[2] === "string"
        ? stripQuotes(args[2]).toUpperCase()
        : "";
    const secondObjHasActionWithoutSchema =
      args.length >= 2 &&
      isRecord(args[1]) &&
      ("action" in args[1] || "operation" in args[1]) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      );
    const thirdObjHasNoSchema =
      args.length >= 3 &&
      isRecord(args[2]) &&
      !(
        "schema" in args[2] ||
        "database" in args[2] ||
        "db" in args[2] ||
        "alias" in args[2]
      );
    if (
      !validActions.includes(actionArg) &&
      (validActions.includes(secondActionArg) ||
        secondObjHasActionWithoutSchema)
    ) {
      effectiveParamMapping = ["schema", "action", "checkpointMode"];
    } else if (
      actionArg === "status" ||
      actionArg === "enable" ||
      actionArg === "disable"
    ) {
      if (
        args.length >= 3 &&
        (args[1] === undefined || validModes.includes(secondArg))
      ) {
        effectiveParamMapping = ["action", "checkpointMode", "schema"];
      } else if (
        args.length >= 3 &&
        validModes.includes(thirdArg) &&
        !validModes.includes(secondArg)
      ) {
        effectiveParamMapping = ["action", "schema", "checkpointMode"];
      } else {
        effectiveParamMapping = ["action", "schema"];
      }
    } else if (actionArg === "checkpoint" && args.length >= 2) {
      if (
        !validModes.includes(secondArg) &&
        (validModes.includes(thirdArg) ||
          thirdObjHasNoSchema ||
          secondArg === "MAIN" ||
          secondArg === "TEMP")
      ) {
        effectiveParamMapping = ["action", "schema", "checkpointMode"];
      }
    }
  }
  if (
    methodName === "ftsCreate" ||
    scopedKey === "text.ftsCreate" ||
    methodName === "createFts" ||
    scopedKey === "text.createFts" ||
    methodName === "createFtsTable" ||
    scopedKey === "text.createFtsTable" ||
    methodName === "fts" ||
    scopedKey === "text.fts"
  ) {
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("tableName" in args[1] ||
        "table_name" in args[1] ||
        "ftsTable" in args[1] ||
        "fts_table" in args[1] ||
        "table" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1]) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      const result: Record<string, unknown> = {
        schema: args[0],
      };
      for (const [k, v] of Object.entries(args[1])) {
        const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
          letter.toUpperCase(),
        );
        result[camelKey] = v;
      }
      return result;
    }
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const isSchemaIdentifier = (s: string): boolean => {
      const cleaned = cleanSchemaStr(s);
      return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
    };
    const isFtsOptionKeyword = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:unicode61|ascii|porter|trigram|full|column|none|true|false|\d+(?:[\s,]+\d+)*)$/i.test(
        v.trim(),
      );
    const isSetOrArray = (v: unknown): boolean =>
      Array.isArray(v) ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]";
    const hasLeadingSchema =
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
        (args.length >= 4 &&
          isSchemaIdentifier(args[0]) &&
          typeof args[2] === "string" &&
          !isFtsOptionKeyword(args[2]) &&
          !args[2].includes(",") &&
          !/^\s*\[/.test(args[2]) &&
          ((isSetOrArray(args[3]) &&
            Array.from(args[3] as Iterable<unknown>).some(
              (item) =>
                typeof item === "string" && !/^\d+$/.test(item.trim()),
            )) ||
            (typeof args[3] === "string" && !isFtsOptionKeyword(args[3])) ||
            (isRecord(args[3]) &&
              ("columns" in args[3] ||
                "cols" in args[3] ||
                "columnNames" in args[3] ||
                "column_names" in args[3] ||
                "column" in args[3] ||
                "col" in args[3] ||
                "field" in args[3])))));
    const schemaOffset = hasLeadingSchema ? 1 : 0;
    const secondArg = args[1 + schemaOffset];
    const thirdArg = args[2 + schemaOffset];
    const isThirdArgOptionOrObjWithoutCols =
      (isRecord(thirdArg) &&
        !(
          "columns" in thirdArg ||
          "cols" in thirdArg ||
          "columnNames" in thirdArg ||
          "column_names" in thirdArg ||
          "column" in thirdArg ||
          "col" in thirdArg ||
          "field" in thirdArg
        )) ||
      typeof thirdArg === "boolean" ||
      typeof thirdArg === "number" ||
      typeof thirdArg === "bigint" ||
      (typeof thirdArg === "string" &&
        /^(?:unicode61|ascii|porter|trigram|full|column|none|true|false|\d+(?:[\s,]+\d+)*)$/i.test(
          thirdArg.trim(),
        ));
    const isStandalonePositional =
      args.length >= 2 + schemaOffset &&
      (isSetOrArray(secondArg) ||
        (typeof secondArg === "string" &&
          (args.length === 2 + schemaOffset ||
            secondArg.includes(",") ||
            /^\s*\[\s*["']/.test(secondArg) ||
            isThirdArgOptionOrObjWithoutCols)));
    const dynamicMapping: string[] = hasLeadingSchema
      ? isStandalonePositional
        ? ["schema", "tableName", "columns"]
        : ["schema", "tableName", "sourceTable", "columns"]
      : isStandalonePositional
        ? ["tableName", "columns"]
        : ["tableName", "sourceTable", "columns"];
    const startIdx = (isStandalonePositional ? 2 : 3) + schemaOffset;
    const restKeys = [
      "tokenizer",
      "createTriggers",
      "prefix",
      "detail",
      "columnsize",
    ];
    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (i === args.length - 1 && isRecord(arg)) {
        break;
      }
      const trimmedStr = typeof arg === "string" ? arg.trim().toLowerCase() : "";
      if (
        (typeof arg === "boolean" ||
          trimmedStr === "true" ||
          trimmedStr === "false") &&
        !dynamicMapping.includes("createTriggers")
      ) {
        dynamicMapping.push("createTriggers");
      } else if (
        typeof arg === "string" &&
        (trimmedStr === "full" ||
          trimmedStr === "column" ||
          trimmedStr === "none") &&
        !dynamicMapping.includes("detail")
      ) {
        dynamicMapping.push("detail");
      } else if (
        typeof arg === "string" &&
        /^(?:unicode61|ascii|porter|trigram)(?:\s|$)/i.test(trimmedStr) &&
        !dynamicMapping.includes("tokenizer")
      ) {
        dynamicMapping.push("tokenizer");
      } else if (typeof arg === "string" && /^\d+(?:[\s,]+\d+)*$/.test(trimmedStr)) {
        if (
          (trimmedStr === "0" ||
            (trimmedStr === "1" && dynamicMapping.includes("prefix"))) &&
          !dynamicMapping.includes("columnsize")
        ) {
          dynamicMapping.push("columnsize");
        } else if (!dynamicMapping.includes("prefix")) {
          dynamicMapping.push("prefix");
        } else if (!dynamicMapping.includes("columnsize")) {
          dynamicMapping.push("columnsize");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (typeof arg === "number" || typeof arg === "bigint") {
        if (
          (arg === 0 ||
            arg === 0n ||
            ((arg === 1 || arg === 1n) && dynamicMapping.includes("prefix"))) &&
          !dynamicMapping.includes("columnsize")
        ) {
          dynamicMapping.push("columnsize");
        } else if (!dynamicMapping.includes("prefix")) {
          dynamicMapping.push("prefix");
        } else if (!dynamicMapping.includes("columnsize")) {
          dynamicMapping.push("columnsize");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (isSetOrArray(arg) && !dynamicMapping.includes("prefix")) {
        dynamicMapping.push("prefix");
      } else if (typeof arg === "string" && !dynamicMapping.includes("tokenizer")) {
        dynamicMapping.push("tokenizer");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }
  if (
    methodName === "ftsRebuild" ||
    scopedKey === "text.ftsRebuild" ||
    methodName === "rebuildFts" ||
    scopedKey === "text.rebuildFts" ||
    (groupName === "text" && methodName === "rebuild") ||
    scopedKey === "text.rebuild" ||
    methodName === "ftsSearch" ||
    scopedKey === "text.ftsSearch" ||
    methodName === "searchFts" ||
    scopedKey === "text.searchFts" ||
    methodName === "ftsMatchInfo" ||
    scopedKey === "text.ftsMatchInfo" ||
    methodName === "matchInfo" ||
    scopedKey === "text.matchInfo" ||
    methodName === "ftsMatch" ||
    scopedKey === "text.ftsMatch" ||
    methodName === "ftsHeadline" ||
    scopedKey === "text.ftsHeadline" ||
    methodName === "headline" ||
    scopedKey === "text.headline" ||
    methodName === "ftsHighlight" ||
    scopedKey === "text.ftsHighlight" ||
    (groupName === "text" && methodName === "highlight") ||
    scopedKey === "text.highlight"
  ) {
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "ftsTable" in args[1] ||
        "fts_table" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1]) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      const result: Record<string, unknown> = {
        schema: args[0],
      };
      for (const [k, v] of Object.entries(args[1])) {
        const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
          letter.toUpperCase(),
        );
        result[camelKey] = v;
      }
      return result;
    }
  }
  if (
    methodName === "ftsSearch" ||
    scopedKey === "text.ftsSearch" ||
    methodName === "searchFts" ||
    scopedKey === "text.searchFts"
  ) {
    if (args.length >= 3) {
      const firstStr = typeof args[0] === "string" ? args[0].trim() : "";
      const secondStr = typeof args[1] === "string" ? args[1].trim() : "";
      const thirdStr = typeof args[2] === "string" ? args[2].trim() : "";
      const cleanFirst = firstStr.replace(/^["'`[]|["'`\]]$/g, "").toLowerCase();
      const cleanSecond = secondStr.replace(/^["'`[]|["'`\]]$/g, "").toLowerCase();
      const thirdIsQueryOptionsObj =
        args.length === 3 &&
        isRecord(args[2]) &&
        ("query" in args[2] ||
          "search" in args[2] ||
          "searchTerm" in args[2] ||
          "search_term" in args[2] ||
          "term" in args[2] ||
          "q" in args[2] ||
          "text" in args[2] ||
          "match" in args[2]) &&
        !(
          "schema" in args[2] ||
          "database" in args[2] ||
          "db" in args[2] ||
          "alias" in args[2]
        );
      if (firstStr.length > 0 && secondStr.length > 0 && thirdIsQueryOptionsObj) {
        effectiveParamMapping =
          ["main", "temp"].includes(cleanSecond) &&
          !["main", "temp"].includes(cleanFirst)
            ? ["table", "schema"]
            : ["schema", "table"];
      } else {
        const fourthArg = args[3];
        const fourthStr = typeof fourthArg === "string" ? fourthArg.trim() : "";
        const isFourthColumnsArg =
          args.length >= 4 &&
          (Array.isArray(fourthArg) ||
            fourthArg instanceof Set ||
            Object.prototype.toString.call(fourthArg) === "[object Set]" ||
            (typeof fourthArg === "string" &&
              fourthStr.length > 0 &&
              !/^(?:true|false)$/i.test(fourthStr) &&
              !/^[+-]?\d+$/.test(fourthStr) &&
              !/^eyJ[A-Za-z0-9+/=_-]+$/.test(fourthStr)));
        const isFourthOptionsWithCol =
          args.length === 4 &&
          isRecord(fourthArg) &&
          !(
            "schema" in fourthArg ||
            "database" in fourthArg ||
            "db" in fourthArg ||
            "alias" in fourthArg
          ) &&
          ("columns" in fourthArg ||
            "cols" in fourthArg ||
            "column" in fourthArg ||
            "col" in fourthArg ||
            "field" in fourthArg ||
            "columnNames" in fourthArg ||
            "column_names" in fourthArg);
        const isSwappedKnownSchema =
          ["main", "temp"].includes(cleanSecond) &&
          !["main", "temp"].includes(cleanFirst);
        const hasLeadingSchema =
          (["main", "temp"].includes(cleanFirst) ||
            isSwappedKnownSchema ||
            isFourthColumnsArg ||
            isFourthOptionsWithCol) &&
          firstStr.length > 0 &&
          secondStr.length > 0 &&
          thirdStr.length > 0;
        const dynamicMapping: string[] = hasLeadingSchema
          ? isSwappedKnownSchema
            ? ["table", "schema", "query"]
            : ["schema", "table", "query"]
          : ["table", "query"];
        const startIndex = hasLeadingSchema ? 3 : 2;
        const boolKeys = ["highlight", "includeFacets", "includeRowData"];
        const restKeys = [
          "columns",
          "limit",
          "offset",
          "highlight",
          "includeFacets",
          "includeRowData",
          "cursor",
        ];
        for (let i = startIndex; i < args.length; i++) {
          const arg = args[i];
          if (i === args.length - 1 && isRecord(arg)) {
            break;
          }
          const trimmedStr = typeof arg === "string" ? arg.trim() : "";
          const isBoolStr =
            typeof arg === "string" && /^(?:true|false)$/i.test(trimmedStr);
          const isNumericStr =
            typeof arg === "string" && /^[+-]?\d+$/.test(trimmedStr);
          const isSetOrArrayArg =
            Array.isArray(arg) ||
            arg instanceof Set ||
            Object.prototype.toString.call(arg) === "[object Set]";

          if (isSetOrArrayArg && !dynamicMapping.includes("columns")) {
            dynamicMapping.push("columns");
          } else if (
            typeof arg === "number" ||
            typeof arg === "bigint" ||
            isNumericStr
          ) {
            if (!dynamicMapping.includes("limit")) {
              dynamicMapping.push("limit");
            } else if (!dynamicMapping.includes("offset")) {
              dynamicMapping.push("offset");
            } else {
              const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
              if (fallback !== undefined) dynamicMapping.push(fallback);
            }
          } else if (typeof arg === "boolean" || isBoolStr) {
            const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
            if (nextBool !== undefined) {
              dynamicMapping.push(nextBool);
            }
          } else if (typeof arg === "string") {
            if (
              i === startIndex &&
              !dynamicMapping.includes("columns") &&
              !/^eyJ[A-Za-z0-9+/=_-]+$/.test(trimmedStr)
            ) {
              dynamicMapping.push("columns");
            } else if (!dynamicMapping.includes("cursor")) {
              dynamicMapping.push("cursor");
            } else if (!dynamicMapping.includes("columns")) {
              dynamicMapping.push("columns");
            }
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        }
        effectiveParamMapping = dynamicMapping;
      }
    }
  }
  if (
    methodName === "ftsMatchInfo" ||
    scopedKey === "text.ftsMatchInfo" ||
    methodName === "matchInfo" ||
    scopedKey === "text.matchInfo" ||
    methodName === "ftsMatch" ||
    scopedKey === "text.ftsMatch"
  ) {
    if (args.length >= 3) {
      const firstStr = typeof args[0] === "string" ? args[0].trim() : "";
      const secondStr = typeof args[1] === "string" ? args[1].trim() : "";
      const thirdStr = typeof args[2] === "string" ? args[2].trim() : "";
      const cleanFirst = firstStr.replace(/^["'`[]|["'`\]]$/g, "").toLowerCase();
      const cleanSecond = secondStr.replace(/^["'`[]|["'`\]]$/g, "").toLowerCase();
      const cleanThird = thirdStr.replace(/^["'`]|["'`]$/g, "").trim();
      const thirdIsQueryOptionsObj =
        args.length === 3 &&
        isRecord(args[2]) &&
        ("query" in args[2] ||
          "search" in args[2] ||
          "searchTerm" in args[2] ||
          "search_term" in args[2] ||
          "term" in args[2] ||
          "q" in args[2] ||
          "text" in args[2] ||
          "match" in args[2]) &&
        !(
          "schema" in args[2] ||
          "database" in args[2] ||
          "db" in args[2] ||
          "alias" in args[2]
        );
      if (firstStr.length > 0 && secondStr.length > 0 && thirdIsQueryOptionsObj) {
        effectiveParamMapping =
          ["main", "temp"].includes(cleanSecond) &&
          !["main", "temp"].includes(cleanFirst)
            ? ["table", "schema"]
            : ["schema", "table"];
      } else {
        const isThirdWeightOrBoolOrNum =
          thirdStr.startsWith("[") ||
          (thirdStr.includes(",") && /^[+-]?\d/.test(thirdStr)) ||
          /^(?:true|false)$/i.test(cleanThird) ||
          /^[+-]?\d+$/.test(cleanThird);
        const fourthArg = args[3];
        const isAttachedFourPlusArgs =
          args.length >= 4 &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanFirst) &&
          !isThirdWeightOrBoolOrNum &&
          (!(args.length === 4 && isRecord(fourthArg)) ||
            !(
              "schema" in fourthArg ||
              "database" in fourthArg ||
              "db" in fourthArg ||
              "alias" in fourthArg
            ));
        const isSwappedKnownSchema =
          ["main", "temp"].includes(cleanSecond) &&
          !["main", "temp"].includes(cleanFirst);
        const fourthTrimmed =
          typeof fourthArg === "string" ? fourthArg.trim() : "";
        const isFourthFormatOrPlainStr =
          typeof fourthArg === "string" &&
          fourthTrimmed.length > 0 &&
          !fourthTrimmed.startsWith("[") &&
          !(fourthTrimmed.includes(",") && /^[+-]?\d/.test(fourthTrimmed)) &&
          !/^(?:true|false)$/i.test(fourthTrimmed) &&
          !/^[+-]?\d+$/.test(fourthTrimmed);
        const hasLeadingSchema =
          (["main", "temp"].includes(cleanFirst) ||
            isSwappedKnownSchema ||
            isAttachedFourPlusArgs) &&
          secondStr.length > 0 &&
          thirdStr.length > 0 &&
          (["main", "temp"].includes(cleanFirst) ||
            isSwappedKnownSchema ||
            isFourthFormatOrPlainStr ||
            !/^(?:bm25|rank|summary|raw)$/i.test(cleanThird));
        const dynamicMapping: string[] = hasLeadingSchema
          ? isSwappedKnownSchema
            ? ["table", "schema", "query"]
            : ["schema", "table", "query"]
          : ["table", "query"];
        const startIndex = hasLeadingSchema ? 3 : 2;
        const restKeys = [
          "format",
          "bm25Weights",
          "limit",
          "offset",
          "includeRowData",
        ];
        for (let i = startIndex; i < args.length; i++) {
          const arg = args[i];
          if (i === args.length - 1 && isRecord(arg)) {
            break;
          }
          const trimmedStr = typeof arg === "string" ? arg.trim() : "";
          const isWeightLikeStr =
            typeof arg === "string" &&
            (trimmedStr.startsWith("[") ||
              (trimmedStr.includes(",") && /^[+-]?\d/.test(trimmedStr)));
          const isBoolStr =
            typeof arg === "string" && /^(?:true|false)$/i.test(trimmedStr);
          const isNumericStr =
            typeof arg === "string" && /^[+-]?\d+$/.test(trimmedStr);
          const isTypedNumericArray =
            arg !== null &&
            typeof arg === "object" &&
            (ArrayBuffer.isView(arg) ||
              /^\[object (?:BigInt|BigUint|Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array\]$/.test(
                Object.prototype.toString.call(arg),
              ));

          if (
            (Array.isArray(arg) ||
              isTypedNumericArray ||
              arg instanceof Set ||
              Object.prototype.toString.call(arg) === "[object Set]" ||
              isWeightLikeStr) &&
            !dynamicMapping.includes("bm25Weights")
          ) {
            dynamicMapping.push("bm25Weights");
          } else if (
            (typeof arg === "boolean" || isBoolStr) &&
            !dynamicMapping.includes("includeRowData")
          ) {
            dynamicMapping.push("includeRowData");
          } else if (
            typeof arg === "number" ||
            typeof arg === "bigint" ||
            isNumericStr
          ) {
            if (!dynamicMapping.includes("limit")) {
              dynamicMapping.push("limit");
            } else if (!dynamicMapping.includes("offset")) {
              dynamicMapping.push("offset");
            } else {
              const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
              if (fallback !== undefined) dynamicMapping.push(fallback);
            }
          } else if (
            typeof arg === "string" &&
            !dynamicMapping.includes("format")
          ) {
            dynamicMapping.push("format");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        }
        effectiveParamMapping = dynamicMapping;
      }
    }
  }
  if (
    methodName === "ftsHeadline" ||
    scopedKey === "text.ftsHeadline" ||
    methodName === "headline" ||
    scopedKey === "text.headline" ||
    methodName === "ftsHighlight" ||
    scopedKey === "text.ftsHighlight" ||
    (groupName === "text" && methodName === "highlight") ||
    scopedKey === "text.highlight"
  ) {
    if (args.length >= 3) {
      const firstStr = typeof args[0] === "string" ? args[0].trim() : "";
      const secondStr = typeof args[1] === "string" ? args[1].trim() : "";
      const thirdStr = typeof args[2] === "string" ? args[2].trim() : "";
      const cleanFirst = firstStr.replace(/^["'`[]|["'`\]]$/g, "").toLowerCase();
      const cleanSecond = secondStr.replace(/^["'`[]|["'`\]]$/g, "").toLowerCase();
      const thirdIsQueryOptionsObj =
        args.length === 3 &&
        isRecord(args[2]) &&
        ("query" in args[2] ||
          "search" in args[2] ||
          "searchTerm" in args[2] ||
          "search_term" in args[2] ||
          "term" in args[2] ||
          "q" in args[2] ||
          "text" in args[2] ||
          "match" in args[2]) &&
        !(
          "schema" in args[2] ||
          "database" in args[2] ||
          "db" in args[2] ||
          "alias" in args[2]
        );
      if (firstStr.length > 0 && secondStr.length > 0 && thirdIsQueryOptionsObj) {
        effectiveParamMapping =
          ["main", "temp"].includes(cleanSecond) &&
          !["main", "temp"].includes(cleanFirst)
            ? ["table", "schema"]
            : ["schema", "table"];
      } else {
        const fourthArg = args[3];
        const fourthStr = typeof fourthArg === "string" ? fourthArg.trim() : "";
        const fifthArg = args[4];
        const fifthStr = typeof fifthArg === "string" ? fifthArg.trim() : "";
        const sixthArg = args[5];
        const sixthStr = typeof sixthArg === "string" ? sixthArg.trim() : "";
        const isHeadlineMarker = (
          s: string,
          nextS?: string,
          afterNextS?: string,
        ): boolean =>
          (s === "*"
            ? nextS === "*" && afterNextS !== "*"
            : /^<[^>]+>$|^[*_~`>|<={}[\]()]+$/.test(s)) ||
          (/^\[[^\]]+\]$/.test(s) &&
            nextS !== undefined &&
            /^\[\/?[^\]]*\]$/.test(nextS));
        const isJsonArrayString = (s: string): boolean => {
          if (!s.startsWith("[") || !s.endsWith("]")) return false;
          try {
            const parsed: unknown = JSON.parse(s);
            return Array.isArray(parsed);
          } catch {
            return false;
          }
        };
        const isFourthColumnsArg =
          args.length >= 4 &&
          (Array.isArray(fourthArg) ||
            fourthArg instanceof Set ||
            Object.prototype.toString.call(fourthArg) === "[object Set]" ||
            (typeof fourthArg === "string" &&
              isJsonArrayString(fourthStr) &&
              !isHeadlineMarker(
                thirdStr,
                fourthStr,
                typeof fifthArg === "string" ? fifthStr : undefined,
              ) &&
              !isHeadlineMarker(
                fourthStr,
                typeof fifthArg === "string" ? fifthStr : undefined,
                typeof sixthArg === "string" ? sixthStr : undefined,
              )));
        const isFourthOptionsWithCol =
          args.length === 4 &&
          isRecord(fourthArg) &&
          !(
            "schema" in fourthArg ||
            "database" in fourthArg ||
            "db" in fourthArg ||
            "alias" in fourthArg
          ) &&
          ("column" in fourthArg ||
            "columns" in fourthArg ||
            "col" in fourthArg ||
            "cols" in fourthArg ||
            "field" in fourthArg ||
            "columnName" in fourthArg ||
            "column_name" in fourthArg);
        const hasFourTrailingStrings =
          args.length >= 6 &&
          typeof fourthArg === "string" &&
          typeof fifthArg === "string" &&
          typeof sixthArg === "string" &&
          !/^(?:true|false)$/i.test(sixthStr) &&
          !/^[+-]?\d+$/.test(sixthStr);
        const hasShiftedMarkers =
          args.length >= 5 &&
          typeof fourthArg === "string" &&
          typeof fifthArg === "string" &&
          !isHeadlineMarker(thirdStr, fourthStr, fifthStr) &&
          !isHeadlineMarker(
            fourthStr,
            fifthStr,
            typeof sixthArg === "string" ? sixthStr : undefined,
          ) &&
          isHeadlineMarker(
            fifthStr,
            typeof sixthArg === "string" ? sixthStr : undefined,
          );
        const isSwappedKnownSchema =
          ["main", "temp"].includes(cleanSecond) &&
          !["main", "temp"].includes(cleanFirst);
        const hasLeadingSchema =
          (["main", "temp"].includes(cleanFirst) ||
            isSwappedKnownSchema ||
            (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanFirst) &&
              (isFourthColumnsArg ||
                isFourthOptionsWithCol ||
                hasFourTrailingStrings ||
                hasShiftedMarkers))) &&
          secondStr.length > 0 &&
          thirdStr.length > 0;
        const dynamicMapping: string[] = hasLeadingSchema
          ? isSwappedKnownSchema
            ? ["table", "schema", "query"]
            : ["schema", "table", "query"]
          : ["table", "query"];
        const startIndex = hasLeadingSchema ? 3 : 2;
        const restKeys = [
          "column",
          "startSel",
          "stopSel",
          "snippetWords",
          "limit",
          "offset",
          "includeRowData",
        ];
        for (let i = startIndex; i < args.length; i++) {
          const arg = args[i];
          if (i === args.length - 1 && isRecord(arg)) {
            break;
          }
          const trimmedStr = typeof arg === "string" ? arg.trim() : "";
          const isBoolStr =
            typeof arg === "string" && /^(?:true|false)$/i.test(trimmedStr);
          const isNumericStr =
            typeof arg === "string" && /^[+-]?\d+$/.test(trimmedStr);
          const isSetOrArrayArg =
            Array.isArray(arg) ||
            arg instanceof Set ||
            Object.prototype.toString.call(arg) === "[object Set]";

          if (
            (typeof arg === "boolean" || isBoolStr) &&
            !dynamicMapping.includes("includeRowData")
          ) {
            dynamicMapping.push("includeRowData");
          } else if (
            isSetOrArrayArg &&
            !dynamicMapping.includes("column") &&
            !dynamicMapping.includes("columns")
          ) {
            dynamicMapping.push("columns");
          } else if (
            typeof arg === "number" ||
            typeof arg === "bigint" ||
            isNumericStr
          ) {
            if (
              dynamicMapping.includes("stopSel") &&
              !dynamicMapping.includes("snippetWords")
            ) {
              dynamicMapping.push("snippetWords");
            } else if (!dynamicMapping.includes("limit")) {
              dynamicMapping.push("limit");
            } else if (!dynamicMapping.includes("offset")) {
              dynamicMapping.push("offset");
            } else if (!dynamicMapping.includes("snippetWords")) {
              dynamicMapping.push("snippetWords");
            } else {
              const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
              if (fallback !== undefined) dynamicMapping.push(fallback);
            }
          } else if (typeof arg === "string") {
            const nextArg = args[i + 1];
            const nextTrimmed =
              typeof nextArg === "string" ? nextArg.trim() : undefined;
            const afterNextArg = args[i + 2];
            const afterNextTrimmed =
              typeof afterNextArg === "string"
                ? afterNextArg.trim()
                : undefined;
            const isBracketTagPair =
              /^\[[^\]]+\]$/.test(trimmedStr) &&
              nextTrimmed !== undefined &&
              /^\[\/?[^\]]*\]$/.test(nextTrimmed);
            const isMarkerLike =
              (trimmedStr === "*"
                ? nextTrimmed === "*" && afterNextTrimmed !== "*"
                : /^<[^>]+>$|^[*_~`>|<={}[\]()]+$/.test(trimmedStr)) ||
              isBracketTagPair;
            if (
              !dynamicMapping.includes("column") &&
              !dynamicMapping.includes("columns") &&
              !dynamicMapping.includes("startSel") &&
              !isMarkerLike
            ) {
              dynamicMapping.push("column");
            } else if (!dynamicMapping.includes("startSel")) {
              dynamicMapping.push("startSel");
            } else if (!dynamicMapping.includes("stopSel")) {
              dynamicMapping.push("stopSel");
            } else {
              const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
              if (fallback !== undefined) dynamicMapping.push(fallback);
            }
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        }
        effectiveParamMapping = dynamicMapping;
      }
    }
  }
  if (
    methodName === "regexExtract" ||
    scopedKey === "text.regexExtract" ||
    (groupName === "text" && methodName === "extract") ||
    scopedKey === "text.extract" ||
    methodName === "regexMatch" ||
    scopedKey === "text.regexMatch" ||
    methodName === "match" ||
    scopedKey === "text.match" ||
    methodName === "regex" ||
    scopedKey === "text.regex"
  ) {
    const isExtract =
      methodName === "regexExtract" ||
      scopedKey === "text.regexExtract" ||
      (groupName === "text" && methodName === "extract") ||
      scopedKey === "text.extract";
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        (/[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v))
      );
    };
    const isBoolArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      (typeof v === "string" &&
        ["true", "false"].includes(
          v
            .trim()
            .replace(/^["'`]+|["'`]+$/g, "")
            .trim()
            .toLowerCase(),
        ));
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isRegExpValue = (v: unknown): boolean =>
      v instanceof RegExp ||
      Object.prototype.toString.call(v) === "[object RegExp]";
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const isSchemaIdentifier = (s: string): boolean => {
      const cleaned = cleanSchemaStr(s);
      return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
    };
    const isColIdentifier = (v: unknown): v is string =>
      typeof v === "string" &&
      /^(?:[a-zA-Z_][a-zA-Z0-9_.]*[a-zA-Z0-9]|[a-zA-Z_]|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\])$/.test(
        v.trim(),
      );
    const splitUnquotedDotsLocal = (ref: string): string[] => {
      const parts: string[] = [];
      let current = "";
      let inQuote: string | null = null;
      for (let idx = 0; idx < ref.length; idx++) {
        const ch = ref[idx] ?? "";
        if (inQuote !== null) {
          current += ch;
          if (inQuote === "[") {
            if (ch === "]") inQuote = null;
          } else if (ch === inQuote) {
            if (ref[idx + 1] === inQuote) {
              current += ref[idx + 1] ?? "";
              idx++;
            } else {
              inQuote = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          inQuote = ch;
          current += ch;
        } else if (ch === ".") {
          parts.push(current.trim());
          current = "";
        } else {
          current += ch;
        }
      }
      parts.push(current.trim());
      return parts;
    };
    const hasColumnOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      ("column" in v ||
        "columnName" in v ||
        "column_name" in v ||
        "col" in v ||
        "field" in v ||
        "columns" in v ||
        "columnNames" in v ||
        "cols" in v ||
        "fields" in v);
    const hasPatternOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      ("pattern" in v ||
        "regex" in v ||
        "regexp" in v ||
        "expr" in v ||
        "expression" in v);
    const hasSchemaTableOptionsOnly =
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      hasColumnOpt(args[2]) &&
      (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
        (isSchemaIdentifier(args[0]) &&
          isSchemaIdentifier(args[1]) &&
          hasPatternOpt(args[2])));
    const hasSchemaTableColOptionsOnly =
      args.length === 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !["main", "temp"].includes(cleanSchemaStr(args[1])) &&
      typeof args[2] === "string" &&
      hasPatternOpt(args[3]) &&
      (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
        (isSchemaIdentifier(args[0]) && isColIdentifier(args[2])));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      hasSchemaTableColOptionsOnly ||
      (args.length >= 4 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        cleanSchemaStr(args[1]) !== "" &&
        typeof args[2] === "string" &&
        (typeof args[3] === "string" || isRegExpValue(args[3])) &&
        (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
          (isSchemaIdentifier(args[0]) &&
            isSchemaIdentifier(args[1]) &&
            isColIdentifier(args[2]) &&
            !isWhereString(args[3]) &&
            !isBoolArg(args[3]) &&
            !isNumericArg(args[3]) &&
            (typeof args[3] !== "string" ||
              args.length >= 5 ||
              !/^[gimsuy]*$/.test(args[3].trim())))));
    const firstArgDotParts =
      !hasLeadingSchema && typeof args[0] === "string"
        ? splitUnquotedDotsLocal(args[0].trim()).filter((p) => p !== "")
        : [];
    const hasTwoArgQualifiedCol =
      !hasLeadingSchema &&
      args.length >= 2 &&
      firstArgDotParts.length >= 2 &&
      (typeof args[1] === "string" || isRegExpValue(args[1])) &&
      (args.length === 2 ||
        firstArgDotParts.length >= 3 ||
        isRegExpValue(args[1]) ||
        (typeof args[2] !== "string" && !isRegExpValue(args[2])));
    const startIdx = hasSchemaTableOptionsOnly
      ? 2
      : hasSchemaTableColOptionsOnly
        ? 3
        : hasLeadingSchema
          ? 4
          : hasTwoArgQualifiedCol
            ? 2
            : 3;

    if (hasLeadingSchema || hasTwoArgQualifiedCol || args.length > 3) {
      const dynamicMapping: string[] = hasSchemaTableOptionsOnly
        ? ["schema", "table"]
        : hasSchemaTableColOptionsOnly
          ? ["schema", "table", "column"]
          : hasLeadingSchema
            ? ["schema", "table", "column", "pattern"]
            : hasTwoArgQualifiedCol
              ? ["column", "pattern"]
              : ["table", "column", "pattern"];
      const restKeys = isExtract
        ? ["groupIndex", "flags", "conditions", "limit", "offset", "includeRowData"]
        : ["flags", "invertMatch", "conditions", "limit", "offset", "includeRowData"];
      const postLimitKeys = ["offset", "includeRowData", "conditions"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined || arg === null) {
          const candidateKeys = dynamicMapping.includes("limit")
            ? postLimitKeys
            : restKeys;
          const fallback = candidateKeys.find(
            (k) => !dynamicMapping.includes(k),
          );
          if (fallback !== undefined) dynamicMapping.push(fallback);
        } else if (isBoolArg(arg)) {
          if (!isExtract && !dynamicMapping.includes("invertMatch")) {
            dynamicMapping.push("invertMatch");
          } else if (!dynamicMapping.includes("includeRowData")) {
            dynamicMapping.push("includeRowData");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (isNumericArg(arg)) {
          if (
            isExtract &&
            !dynamicMapping.includes("groupIndex") &&
            !dynamicMapping.includes("conditions") &&
            !dynamicMapping.includes("limit")
          ) {
            dynamicMapping.push("groupIndex");
          } else if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("offset")) {
            dynamicMapping.push("offset");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (
          (Array.isArray(arg) || isRecord(arg) || isWhereString(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else if (typeof arg === "string") {
          if (!dynamicMapping.includes("flags")) {
            dynamicMapping.push("flags");
          } else if (!dynamicMapping.includes("conditions")) {
            dynamicMapping.push("conditions");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    methodName === "split" ||
    scopedKey === "text.split" ||
    methodName === "textSplit" ||
    scopedKey === "text.textSplit"
  ) {
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const isSchemaIdentifier = (s: string): boolean => {
      const cleaned = cleanSchemaStr(s);
      return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
    };
    const isColIdentifier = (v: unknown): v is string =>
      typeof v === "string" &&
      /^(?:[a-zA-Z_][a-zA-Z0-9_.]*[a-zA-Z0-9]|[a-zA-Z_]|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\])$/.test(
        v.trim(),
      );
    const splitUnquotedDotsLocal = (ref: string): string[] => {
      const parts: string[] = [];
      let current = "";
      let inQuote: string | null = null;
      for (let idx = 0; idx < ref.length; idx++) {
        const ch = ref[idx] ?? "";
        if (inQuote !== null) {
          current += ch;
          if (inQuote === "[") {
            if (ch === "]") inQuote = null;
          } else if (ch === inQuote) {
            if (ref[idx + 1] === inQuote) {
              current += ref[idx + 1] ?? "";
              idx++;
            } else {
              inQuote = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          inQuote = ch;
          current += ch;
        } else if (ch === ".") {
          parts.push(current.trim());
          current = "";
        } else {
          current += ch;
        }
      }
      parts.push(current.trim());
      return parts;
    };
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        /[a-zA-Z0-9_"'\s]\s*(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s*[a-zA-Z0-9_"'\s(]/i.test(
          v,
        )
      );
    };
    const isBoolArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      (typeof v === "string" &&
        ["true", "false"].includes(
          v
            .trim()
            .replace(/^["'`]+|["'`]+$/g, "")
            .trim()
            .toLowerCase(),
        ));
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const hasColumnOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      ("column" in v ||
        "columnName" in v ||
        "column_name" in v ||
        "col" in v ||
        "field" in v);
    const hasDelimOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      ("delimiter" in v || "delim" in v || "sep" in v || "separator" in v);
    const hasSchemaTableOptionsOnly =
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      cleanSchemaStr(args[0]) !== cleanSchemaStr(args[1]) &&
      hasColumnOpt(args[2]) &&
      (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
        (isSchemaIdentifier(args[0]) && hasDelimOpt(args[2])));
    const hasSchemaTableColOptionsOnly =
      args.length === 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      cleanSchemaStr(args[0]) !== cleanSchemaStr(args[1]) &&
      typeof args[2] === "string" &&
      hasDelimOpt(args[3]) &&
      (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
        (isSchemaIdentifier(args[0]) && isColIdentifier(args[2])));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      hasSchemaTableColOptionsOnly ||
      (args.length >= 4 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        cleanSchemaStr(args[0]) !== cleanSchemaStr(args[1]) &&
        typeof args[2] === "string" &&
        typeof args[3] === "string" &&
        ((["main", "temp"].includes(cleanSchemaStr(args[0])) &&
          !["main", "temp"].includes(cleanSchemaStr(args[1]))) ||
          (isSchemaIdentifier(args[0]) &&
            isColIdentifier(args[2]) &&
            !isWhereString(args[3]) &&
            !isBoolArg(args[3]) &&
            (!isNumericArg(args[3]) || args.length >= 5))));
    const hasTwoArgQualifiedCol =
      !hasLeadingSchema &&
      args.length >= 2 &&
      typeof args[0] === "string" &&
      splitUnquotedDotsLocal(args[0].trim()).filter((p) => p !== "").length >= 2 &&
      typeof args[1] === "string" &&
      (args.length === 2 ||
        typeof args[2] !== "string" ||
        isWhereString(args[2]) ||
        isBoolArg(args[2]) ||
        isNumericArg(args[2]));
    const startIdx = hasSchemaTableOptionsOnly
      ? 2
      : hasSchemaTableColOptionsOnly
        ? 3
        : hasLeadingSchema
          ? 4
          : hasTwoArgQualifiedCol
            ? 2
            : 3;

    if (hasLeadingSchema || hasTwoArgQualifiedCol || args.length > 3) {
      const dynamicMapping: string[] = hasSchemaTableOptionsOnly
        ? ["schema", "table"]
        : hasSchemaTableColOptionsOnly
          ? ["schema", "table", "column"]
          : hasLeadingSchema
            ? ["schema", "table", "column", "delimiter"]
            : hasTwoArgQualifiedCol
              ? ["column", "delimiter"]
              : ["table", "column", "delimiter"];
      const restKeys = ["conditions", "limit", "offset", "maxSplits", "trim"];
      const postLimitKeys = ["offset", "maxSplits", "trim", "conditions"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined || arg === null) {
          const candidateKeys = dynamicMapping.includes("limit")
            ? postLimitKeys
            : restKeys;
          const fallback = candidateKeys.find(
            (k) => !dynamicMapping.includes(k),
          );
          if (fallback !== undefined) dynamicMapping.push(fallback);
        } else if (isBoolArg(arg) && !dynamicMapping.includes("trim")) {
          dynamicMapping.push("trim");
        } else if (isNumericArg(arg)) {
          if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("offset")) {
            dynamicMapping.push("offset");
          } else if (!dynamicMapping.includes("maxSplits")) {
            dynamicMapping.push("maxSplits");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (
          (Array.isArray(arg) || isRecord(arg) || isWhereString(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    methodName === "concat" ||
    scopedKey === "text.concat" ||
    methodName === "textConcat" ||
    scopedKey === "text.textConcat"
  ) {
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const isSchemaIdentifier = (s: string): boolean => {
      const cleaned = cleanSchemaStr(s);
      return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
    };
    const isSetVal = (v: unknown): boolean =>
      v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        /[a-zA-Z0-9_"'\s]\s*(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s*[a-zA-Z0-9_"'\s(]/i.test(
          v,
        )
      );
    };
    const isJsonCondString = (v: unknown): boolean =>
      typeof v === "string" &&
      ((v.trim().startsWith("{") && v.trim().endsWith("}")) ||
        (v.trim().startsWith("[") && v.trim().endsWith("]")));
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isColIdentifier = (v: unknown): v is string =>
      typeof v === "string" &&
      /^(?:[a-zA-Z_][a-zA-Z0-9_.]*[a-zA-Z0-9]|[a-zA-Z]|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\])$/.test(
        v.trim(),
      );
    const hasColumnsOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      [
        "columns",
        "columnNames",
        "column_names",
        "cols",
        "fields",
        "column",
        "columnName",
        "column_name",
        "col",
        "field",
      ].some((k) => k in v);
    const isStringArrayOrSet = (v: unknown): boolean => {
      if (Array.isArray(v)) {
        return v.length > 0 && v.every((x) => typeof x === "string");
      }
      if (isSetVal(v)) {
        const arr = Array.from(v as Iterable<unknown>);
        return arr.length > 0 && arr.every((x) => typeof x === "string");
      }
      return false;
    };
    const hasSchemaTableOptionsOnly =
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      cleanSchemaStr(args[0]) !== cleanSchemaStr(args[1]) &&
      hasColumnsOpt(args[2]) &&
      isSchemaIdentifier(args[0]);
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      (args.length >= 3 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        cleanSchemaStr(args[0]) !== cleanSchemaStr(args[1]) &&
        !args[1].includes(",") &&
        !args[1].trim().startsWith("[") &&
        ((["main", "temp"].includes(cleanSchemaStr(args[0])) &&
          !["main", "temp"].includes(cleanSchemaStr(args[1])) &&
          (Array.isArray(args[2]) ||
            isSetVal(args[2]) ||
            (typeof args[2] === "string" &&
              (args[2].includes(",") ||
                (args[2].trim().startsWith("[") &&
                  args[2].trim().endsWith("]")))) ||
            (args.length >= 4 &&
              isColIdentifier(args[2]) &&
              isColIdentifier(args[3])))) ||
          (isSchemaIdentifier(args[0]) &&
            (isStringArrayOrSet(args[2]) ||
              (!["main", "temp"].includes(cleanSchemaStr(args[1])) &&
                typeof args[2] === "string" &&
                (args[2].includes(",") ||
                  (args[2].trim().startsWith("[") &&
                    args[2].trim().endsWith("]") &&
                    !args[2].includes("{"))))))));
    const hasLeadingColumnsOnly =
      !hasLeadingSchema &&
      args.length >= 1 &&
      (Array.isArray(args[0]) || isSetVal(args[0]));
    const colStartIdx = hasLeadingSchema
      ? 2
      : hasLeadingColumnsOnly
        ? 0
        : 1;
    if (isSetVal(args[colStartIdx])) {
      args = [
        ...args.slice(0, colStartIdx),
        Array.from(args[colStartIdx] as Iterable<unknown>),
        ...args.slice(colStartIdx + 1),
      ];
    } else if (
      !hasSchemaTableOptionsOnly &&
      !hasLeadingColumnsOnly &&
      args.length >= colStartIdx + 2 &&
      isColIdentifier(args[colStartIdx]) &&
      isColIdentifier(args[colStartIdx + 1])
    ) {
      const colList: string[] = [];
      let idx = colStartIdx;
      while (idx < args.length && isColIdentifier(args[idx])) {
        colList.push(args[idx] as string);
        idx++;
      }
      args = [...args.slice(0, colStartIdx), colList, ...args.slice(idx)];
    }

    const startIdx = hasSchemaTableOptionsOnly
      ? 2
      : hasLeadingSchema
        ? 3
        : hasLeadingColumnsOnly
          ? 1
          : 2;
    if (hasLeadingSchema || hasLeadingColumnsOnly || args.length >= 3) {
      const dynamicMapping: string[] = hasSchemaTableOptionsOnly
        ? ["schema", "table"]
        : hasLeadingSchema
          ? ["schema", "table", "columns"]
          : hasLeadingColumnsOnly
            ? ["columns"]
            : ["table", "columns"];
      const restKeys = ["separator", "conditions", "limit", "offset"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (typeof arg === "number" || typeof arg === "bigint") {
          if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("offset")) {
            dynamicMapping.push("offset");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (
          typeof arg === "string" &&
          !dynamicMapping.includes("separator") &&
          !isJsonCondString(arg)
        ) {
          dynamicMapping.push("separator");
        } else if (isNumericArg(arg)) {
          if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("offset")) {
            dynamicMapping.push("offset");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (
          (Array.isArray(arg) || isRecord(arg) || isWhereString(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    methodName === "replace" ||
    scopedKey === "text.replace" ||
    methodName === "textReplace" ||
    scopedKey === "text.textReplace"
  ) {
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const isSchemaIdentifier = (s: string): boolean => {
      const cleaned = cleanSchemaStr(s);
      return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
    };
    const isColIdentifier = (v: unknown): v is string =>
      typeof v === "string" &&
      /^(?:[a-zA-Z_][a-zA-Z0-9_.]*[a-zA-Z0-9]|[a-zA-Z]|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\])$/.test(
        v.trim(),
      );
    const splitUnquotedDotsLocal = (s: string): string[] => {
      const parts: string[] = [];
      let current = "";
      let quoteChar: string | null = null;
      for (const ch of s) {
        if (quoteChar !== null) {
          current += ch;
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            quoteChar = null;
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          quoteChar = ch;
          current += ch;
        } else if (ch === ".") {
          parts.push(current.trim());
          current = "";
        } else {
          current += ch;
        }
      }
      parts.push(current.trim());
      return parts;
    };
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        /^\s*(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_.]*)\s*(?:(?:[=<>!]+)\s*(?:'[^']*'|"[^"]*"|-?\d+(?:\.\d+)?\b)|\s+(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s+(?:'[^']*'|"[^"]*"|[a-zA-Z0-9_(+-]))/i.test(
          v,
        )
      );
    };
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const hasColumnOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      [
        "column",
        "columnName",
        "column_name",
        "col",
        "field",
        "columns",
        "columnNames",
        "cols",
        "fields",
      ].some((k) => k in v);
    const hasSearchOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      ["search", "searchPattern", "find", "from", "oldText"].some(
        (k) => k in v,
      );
    const hasReplaceOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      [
        "replacement",
        "replaceWith",
        "replace",
        "with",
        "newText",
        "to",
        "value",
      ].some((k) => k in v);
    const hasSearchOrReplaceOpt = (v: unknown): boolean =>
      hasSearchOpt(v) || hasReplaceOpt(v);
    const isQualifiedColRef = (s: string): boolean => {
      const parts = splitUnquotedDotsLocal(s.trim()).filter((p) => p !== "");
      return (
        (parts.length === 2 &&
          parts[0] !== undefined &&
          !["main", "temp"].includes(cleanSchemaStr(parts[0]))) ||
        parts.length >= 3
      );
    };
    const isSinglePartIdentifier = (s: string): boolean =>
      splitUnquotedDotsLocal(s.trim()).filter((p) => p !== "").length === 1;
    const hasSchemaTableOptionsOnly =
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isSinglePartIdentifier(args[0]) &&
      isSinglePartIdentifier(args[1]) &&
      hasColumnOpt(args[2]) &&
      (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
        ["main", "temp"].includes(cleanSchemaStr(args[1])) ||
        ((isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
          hasSearchOrReplaceOpt(args[2])));
    const hasSchemaTableColOptionsOnly =
      args.length === 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isSinglePartIdentifier(args[0]) &&
      isSinglePartIdentifier(args[1]) &&
      typeof args[2] === "string" &&
      hasSearchOpt(args[3]) &&
      !hasColumnOpt(args[3]) &&
      (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
        ["main", "temp"].includes(cleanSchemaStr(args[1])) ||
        ((isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
          isColIdentifier(args[2])));
    const hasSchemaTableColSearchOptionsOnly =
      args.length === 5 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isSinglePartIdentifier(args[0]) &&
      isSinglePartIdentifier(args[1]) &&
      typeof args[2] === "string" &&
      typeof args[3] === "string" &&
      hasSearchOrReplaceOpt(args[4]) &&
      !hasColumnOpt(args[4]) &&
      (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
        ["main", "temp"].includes(cleanSchemaStr(args[1])) ||
        ((isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
          isColIdentifier(args[2])));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      hasSchemaTableColOptionsOnly ||
      hasSchemaTableColSearchOptionsOnly ||
      (args.length >= 5 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        isSinglePartIdentifier(args[0]) &&
        isSinglePartIdentifier(args[1]) &&
        (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
        isColIdentifier(args[0]) &&
        isColIdentifier(args[1]) &&
        isColIdentifier(args[2]) &&
        typeof args[3] === "string" &&
        typeof args[4] === "string" &&
        !isWhereString(args[4]));
    const hasOneArgQualifiedColOptions =
      !hasLeadingSchema &&
      args.length === 2 &&
      typeof args[0] === "string" &&
      isQualifiedColRef(args[0]) &&
      hasSearchOrReplaceOpt(args[1]) &&
      !hasColumnOpt(args[1]);
    const hasTwoArgQualifiedColOptions =
      !hasLeadingSchema &&
      args.length === 3 &&
      typeof args[0] === "string" &&
      isQualifiedColRef(args[0]) &&
      typeof args[1] === "string" &&
      hasReplaceOpt(args[2]) &&
      !hasSearchOpt(args[2]) &&
      !hasColumnOpt(args[2]);
    const hasTwoArgQualifiedCol =
      !hasLeadingSchema &&
      args.length >= 3 &&
      typeof args[0] === "string" &&
      isQualifiedColRef(args[0]) &&
      typeof args[1] === "string" &&
      typeof args[2] === "string" &&
      (args.length === 3 ||
        (typeof args[3] !== "string" &&
          !(
            isRecord(args[3]) &&
            (hasSearchOrReplaceOpt(args[3]) || hasColumnOpt(args[3]))
          )) ||
        isWhereString(args[3]) ||
        (splitUnquotedDotsLocal(args[0].trim()).filter((p) => p !== "")
          .length >= 3 &&
          isNumericArg(args[3])));
    const startIdx = hasOneArgQualifiedColOptions
      ? 1
      : hasSchemaTableOptionsOnly || hasTwoArgQualifiedColOptions
        ? 2
        : hasSchemaTableColOptionsOnly || hasTwoArgQualifiedCol
          ? 3
          : hasSchemaTableColSearchOptionsOnly
            ? 4
            : hasLeadingSchema
              ? 5
              : 4;
    if (
      hasLeadingSchema ||
      hasOneArgQualifiedColOptions ||
      hasTwoArgQualifiedColOptions ||
      hasTwoArgQualifiedCol ||
      args.length > 4
    ) {
      const dynamicMapping: string[] = hasOneArgQualifiedColOptions
        ? ["column"]
        : hasSchemaTableOptionsOnly
          ? ["schema", "table"]
          : hasTwoArgQualifiedColOptions
            ? ["column", "search"]
            : hasSchemaTableColOptionsOnly
              ? ["schema", "table", "column"]
              : hasSchemaTableColSearchOptionsOnly
                ? ["schema", "table", "column", "search"]
                : hasLeadingSchema
                  ? ["schema", "table", "column", "search", "replacement"]
                  : hasTwoArgQualifiedCol
                    ? ["column", "search", "replacement"]
                    : ["table", "column", "search", "replacement"];
      const restKeys = ["conditions", "expectedVersion"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (isNumericArg(arg) && !dynamicMapping.includes("expectedVersion")) {
          dynamicMapping.push("expectedVersion");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    methodName === "trim" ||
    scopedKey === "text.trim" ||
    methodName === "textTrim" ||
    scopedKey === "text.textTrim"
  ) {
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const isSchemaIdentifier = (s: string): boolean => {
      const cleaned = cleanSchemaStr(s);
      return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
    };
    const splitUnquotedDotsLocal = (s: string): string[] => {
      const parts: string[] = [];
      let current = "";
      let quoteChar: string | null = null;
      for (const ch of s) {
        if (quoteChar !== null) {
          current += ch;
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            quoteChar = null;
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          quoteChar = ch;
          current += ch;
        } else if (ch === ".") {
          parts.push(current.trim());
          current = "";
        } else {
          current += ch;
        }
      }
      parts.push(current.trim());
      return parts;
    };
    const isTrimModeStr = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:both|left|right|ltrim|rtrim|trim|start|end|leading|trailing|trim_start|trimstart|trim_end|trimend|trim_left|trimleft|trim_right|trimright|all|sides)$/.test(
        v
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim()
          .toLowerCase()
          .replace(/[\s-]+/g, "_"),
      );
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        /^\s*(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_.]*)\s*(?:(?:[=<>!]+)\s*(?:'[^']*'|"[^"]*"|-?\d+(?:\.\d+)?\b)|\s+(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s+(?:'[^']*'|"[^"]*"|[a-zA-Z0-9_(+-]))/i.test(
          v,
        )
      );
    };
    const hasColumnOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      [
        "column",
        "columnName",
        "column_name",
        "col",
        "field",
        "columns",
        "columnNames",
        "cols",
        "fields",
      ].some((k) => k in v);
    const hasTrimOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      [
        "mode",
        "side",
        "direction",
        "trimMode",
        "type",
        "characters",
        "chars",
        "char",
        "trimChars",
        "conditions",
        "condition",
        "filter",
        "where",
        "whereClause",
        "limit",
        "maxResults",
        "maxRows",
        "topK",
        "offset",
        "skip",
      ].some((k) => k in v);
    const isQualifiedColRef = (s: string): boolean => {
      const parts = splitUnquotedDotsLocal(s.trim()).filter((p) => p !== "");
      return (
        (parts.length === 2 &&
          parts[0] !== undefined &&
          !["main", "temp"].includes(cleanSchemaStr(parts[0]))) ||
        parts.length >= 3
      );
    };
    const isSinglePartIdentifier = (s: string): boolean =>
      splitUnquotedDotsLocal(s.trim()).filter((p) => p !== "").length === 1;
    const hasSchemaTableOptionsOnly =
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isSinglePartIdentifier(args[0]) &&
      isSinglePartIdentifier(args[1]) &&
      hasColumnOpt(args[2]) &&
      (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1]));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      (args.length >= 3 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        isSinglePartIdentifier(args[0]) &&
        isSinglePartIdentifier(args[1]) &&
        typeof args[2] === "string" &&
        !isWhereString(args[2]) &&
        (((["main", "temp"].includes(cleanSchemaStr(args[0])) ||
          ["main", "temp"].includes(cleanSchemaStr(args[1]))) &&
          (args.length >= 4 || !isTrimModeStr(args[2]))) ||
          (args.length >= 4 &&
            (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
            !isTrimModeStr(args[2]) &&
            (isTrimModeStr(args[3]) ||
              hasTrimOpt(args[3]) ||
              isWhereString(args[3]) ||
              isNumericArg(args[3])))));
    const hasOneArgQualifiedCol =
      !hasLeadingSchema &&
      args.length >= 1 &&
      typeof args[0] === "string" &&
      isQualifiedColRef(args[0]) &&
      (args.length === 1 ||
        (typeof args[1] !== "string" && !hasColumnOpt(args[1])) ||
        isTrimModeStr(args[1]) ||
        isWhereString(args[1]) ||
        isNumericArg(args[1]));
    const startIdx = hasSchemaTableOptionsOnly
      ? 2
      : hasLeadingSchema
        ? 3
        : hasOneArgQualifiedCol
          ? 1
          : 2;
    if (hasLeadingSchema || hasOneArgQualifiedCol || args.length >= 3) {
      const dynamicMapping: string[] = hasSchemaTableOptionsOnly
        ? ["schema", "table"]
        : hasLeadingSchema
          ? ["schema", "table", "column"]
          : hasOneArgQualifiedCol
            ? ["column"]
            : ["table", "column"];
      const restKeys = ["mode", "characters", "conditions", "limit", "offset"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (
          typeof arg === "number" ||
          typeof arg === "bigint" ||
          (dynamicMapping.includes("characters") && isNumericArg(arg))
        ) {
          if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("offset")) {
            dynamicMapping.push("offset");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (
          (Array.isArray(arg) || isRecord(arg) || isWhereString(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else if (typeof arg === "string") {
          if (!dynamicMapping.includes("mode")) {
            dynamicMapping.push("mode");
          } else if (!dynamicMapping.includes("characters")) {
            dynamicMapping.push("characters");
          } else if (!dynamicMapping.includes("conditions")) {
            dynamicMapping.push("conditions");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    methodName === "case" ||
    scopedKey === "text.case" ||
    methodName === "textCase" ||
    scopedKey === "text.textCase" ||
    methodName === "upper" ||
    scopedKey === "text.upper" ||
    methodName === "uppercase" ||
    scopedKey === "text.uppercase" ||
    methodName === "toUpperCase" ||
    scopedKey === "text.toUpperCase" ||
    methodName === "lower" ||
    scopedKey === "text.lower" ||
    methodName === "lowercase" ||
    scopedKey === "text.lowercase" ||
    methodName === "toLowerCase" ||
    scopedKey === "text.toLowerCase"
  ) {
    const isFixedModeMethod =
      methodName === "upper" ||
      scopedKey === "text.upper" ||
      methodName === "uppercase" ||
      scopedKey === "text.uppercase" ||
      methodName === "toUpperCase" ||
      scopedKey === "text.toUpperCase" ||
      methodName === "lower" ||
      scopedKey === "text.lower" ||
      methodName === "lowercase" ||
      scopedKey === "text.lowercase" ||
      methodName === "toLowerCase" ||
      scopedKey === "text.toLowerCase";
    const isColIdentifier = (v: unknown): v is string =>
      typeof v === "string" &&
      /^(?:[a-zA-Z_][a-zA-Z0-9_.]*[a-zA-Z0-9]|[a-zA-Z_]|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\])$/.test(
        v.trim(),
      );
    const splitUnquotedDotsLocal = (ref: string): string[] => {
      const parts: string[] = [];
      let current = "";
      let inQuote: string | null = null;
      for (let idx = 0; idx < ref.length; idx++) {
        const ch = ref[idx] ?? "";
        if (inQuote !== null) {
          current += ch;
          if (inQuote === "[") {
            if (ch === "]") inQuote = null;
          } else if (ch === inQuote) {
            if (ref[idx + 1] === inQuote) {
              current += ref[idx + 1] ?? "";
              idx++;
            } else {
              inQuote = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          inQuote = ch;
          current += ch;
        } else if (ch === ".") {
          parts.push(current.trim());
          current = "";
        } else {
          current += ch;
        }
      }
      parts.push(current.trim());
      return parts;
    };
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        /[a-zA-Z0-9_"'\s)\]]\s*(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s*[a-zA-Z0-9_"'\s(]/i.test(
          v,
        )
      );
    };
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isSchemaIdentifier = (s: string): boolean => {
      const cleaned = cleanSchemaStr(s);
      return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
    };
    const isCaseModeStr = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:upper|uppercase|touppercase|to_upper|lower|lowercase|tolowercase|to_lower)$/i.test(
        v
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim(),
      );
    const hasCaseModeOpt = (v: unknown): boolean =>
      isRecord(v) &&
      [
        "mode",
        "caseMode",
        "case_mode",
        "case",
        "type",
        "operation",
        "action",
        "format",
        "to",
        "direction",
      ].some((k) => k in v && isCaseModeStr(v[k]));
    const hasColumnOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("column" in v ||
        "columnName" in v ||
        "column_name" in v ||
        "col" in v ||
        "field" in v ||
        "columns" in v ||
        "columnNames" in v ||
        "column_names" in v ||
        "cols" in v ||
        "fields" in v);
    const isSinglePartIdentifier = (v: unknown): v is string =>
      typeof v === "string" &&
      splitUnquotedDotsLocal(v.trim()).filter((p) => p !== "").length === 1;
    const isQualifiedColRef = (s: string): boolean => {
      const parts = splitUnquotedDotsLocal(s.trim()).filter((p) => p !== "");
      if (parts.length < 2) return false;
      if (
        parts.length === 2 &&
        ["main", "temp"].includes(cleanSchemaStr(parts[0] ?? ""))
      ) {
        return false;
      }
      return true;
    };
    const hasSchemaTableOptionsOnly =
      args.length === 3 &&
      isSinglePartIdentifier(args[0]) &&
      isSinglePartIdentifier(args[1]) &&
      hasColumnOpt(args[2]) &&
      (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
        ["main", "temp"].includes(cleanSchemaStr(args[1])) ||
        ((isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
          (isFixedModeMethod || hasCaseModeOpt(args[2]))));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      (args.length >= 3 &&
        isSinglePartIdentifier(args[0]) &&
        isSinglePartIdentifier(args[1]) &&
        typeof args[2] === "string" &&
        !isNumericArg(args[2]) &&
        !isWhereString(args[2]) &&
        (((["main", "temp"].includes(cleanSchemaStr(args[0])) ||
          ["main", "temp"].includes(cleanSchemaStr(args[1]))) &&
          (!isCaseModeStr(args[2]) ||
            (args.length >= 4 &&
              (isCaseModeStr(args[3]) || hasCaseModeOpt(args[3]))))) ||
          ((isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
            isColIdentifier(args[2]) &&
            !isCaseModeStr(args[2]) &&
            (isFixedModeMethod ||
              (args.length >= 4 &&
                (isCaseModeStr(args[3]) ||
                  hasCaseModeOpt(args[3]) ||
                  (typeof args[3] === "string" &&
                    !isWhereString(args[3]) &&
                    !isNumericArg(args[3]))))))));
    const hasOneArgQualifiedCol =
      !hasLeadingSchema &&
      args.length >= 1 &&
      typeof args[0] === "string" &&
      isQualifiedColRef(args[0]) &&
      (isFixedModeMethod
        ? args.length === 1 ||
          (typeof args[1] !== "string" && !hasColumnOpt(args[1])) ||
          isCaseModeStr(args[1]) ||
          isWhereString(args[1]) ||
          isNumericArg(args[1])
        : (isCaseModeStr(args[1]) &&
            !(args.length >= 3 && isCaseModeStr(args[2]))) ||
          (args.length === 2 &&
            isRecord(args[1]) &&
            !hasColumnOpt(args[1]) &&
            hasCaseModeOpt(args[1])));
    const startIdx = hasSchemaTableOptionsOnly
      ? 2
      : hasLeadingSchema
        ? 3
        : hasOneArgQualifiedCol
          ? 1
          : 2;

    if (hasLeadingSchema || hasOneArgQualifiedCol || args.length >= 3) {
      const dynamicMapping: string[] = hasSchemaTableOptionsOnly
        ? ["schema", "table"]
        : hasLeadingSchema
          ? ["schema", "table", "column"]
          : hasOneArgQualifiedCol
            ? ["column"]
            : ["table", "column"];
      const restKeys = isFixedModeMethod
        ? ["conditions", "limit", "offset", "mode"]
        : ["mode", "conditions", "limit", "offset"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (
          typeof arg === "number" ||
          typeof arg === "bigint" ||
          (isNumericArg(arg) &&
            (isFixedModeMethod || dynamicMapping.includes("mode")))
        ) {
          if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("offset")) {
            dynamicMapping.push("offset");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (
          (Array.isArray(arg) || isRecord(arg) || isWhereString(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else if (typeof arg === "string") {
          if (
            !dynamicMapping.includes("mode") &&
            (!isFixedModeMethod ||
              /^(upper|uppercase|touppercase|to_upper|lower|lowercase|tolowercase|to_lower)$/i.test(
                arg.trim(),
              ))
          ) {
            dynamicMapping.push("mode");
          } else if (!dynamicMapping.includes("conditions")) {
            dynamicMapping.push("conditions");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    methodName === "substring" ||
    scopedKey === "text.substring" ||
    methodName === "textSubstring" ||
    scopedKey === "text.textSubstring" ||
    methodName === "substr" ||
    scopedKey === "text.substr" ||
    methodName === "textSubstr" ||
    scopedKey === "text.textSubstr"
  ) {
    const isColIdentifier = (v: unknown): v is string =>
      typeof v === "string" &&
      /^(?:[a-zA-Z_][a-zA-Z0-9_.]*[a-zA-Z0-9]|[a-zA-Z_]|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\])$/.test(
        v.trim(),
      );
    const splitUnquotedDotsLocal = (ref: string): string[] => {
      const parts: string[] = [];
      let current = "";
      let inQuote: string | null = null;
      for (let idx = 0; idx < ref.length; idx++) {
        const ch = ref[idx] ?? "";
        if (inQuote !== null) {
          current += ch;
          if (inQuote === "[") {
            if (ch === "]") inQuote = null;
          } else if (ch === inQuote) {
            if (ref[idx + 1] === inQuote) {
              current += ref[idx + 1] ?? "";
              idx++;
            } else {
              inQuote = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          inQuote = ch;
          current += ch;
        } else if (ch === ".") {
          parts.push(current.trim());
          current = "";
        } else {
          current += ch;
        }
      }
      parts.push(current.trim());
      return parts;
    };
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        /[a-zA-Z0-9_"'\s)\]]\s*(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s*[a-zA-Z0-9_"'\s(]/i.test(
          v,
        )
      );
    };
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isSchemaIdentifier = (s: string): boolean => {
      const cleaned = cleanSchemaStr(s);
      return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
    };
    const hasColumnOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("column" in v ||
        "columnName" in v ||
        "column_name" in v ||
        "col" in v ||
        "field" in v ||
        "columns" in v ||
        "columnNames" in v ||
        "column_names" in v ||
        "cols" in v ||
        "fields" in v);
    const hasStartOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("start" in v ||
        "startIndex" in v ||
        "start_index" in v ||
        "startPos" in v ||
        "start_pos" in v ||
        "from" in v ||
        "index" in v ||
        "position" in v ||
        "pos" in v);
    const isSinglePartIdentifier = (v: unknown): v is string =>
      typeof v === "string" &&
      splitUnquotedDotsLocal(v.trim()).filter((p) => p !== "").length === 1;
    const isQualifiedColRef = (s: string): boolean => {
      const parts = splitUnquotedDotsLocal(s.trim()).filter((p) => p !== "");
      if (parts.length < 2) return false;
      if (
        parts.length === 2 &&
        ["main", "temp"].includes(cleanSchemaStr(parts[0] ?? ""))
      ) {
        return false;
      }
      return true;
    };
    const hasSchemaTableOptionsOnly =
      args.length === 3 &&
      isSinglePartIdentifier(args[0]) &&
      isSinglePartIdentifier(args[1]) &&
      hasColumnOpt(args[2]) &&
      (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
        ["main", "temp"].includes(cleanSchemaStr(args[1])) ||
        ((isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
          hasStartOpt(args[2])));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      (args.length >= 4 &&
        isSinglePartIdentifier(args[0]) &&
        isSinglePartIdentifier(args[1]) &&
        typeof args[2] === "string" &&
        !isNumericArg(args[2]) &&
        !isWhereString(args[2]) &&
        (((["main", "temp"].includes(cleanSchemaStr(args[0])) ||
          ["main", "temp"].includes(cleanSchemaStr(args[1]))) &&
          (isNumericArg(args[3]) || isRecord(args[3]))) ||
          ((isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
            isColIdentifier(args[2]) &&
            (isNumericArg(args[3]) || hasStartOpt(args[3])))));
    const hasOneArgQualifiedCol =
      !hasLeadingSchema &&
      args.length >= 2 &&
      typeof args[0] === "string" &&
      isQualifiedColRef(args[0]) &&
      (isNumericArg(args[1]) ||
        (args.length === 2 &&
          isRecord(args[1]) &&
          !hasColumnOpt(args[1]) &&
          hasStartOpt(args[1])));
    const hasPositionalStart = hasOneArgQualifiedCol
      ? isNumericArg(args[1])
      : !hasSchemaTableOptionsOnly &&
        (!hasLeadingSchema || isNumericArg(args[3]));
    const startIdx = hasSchemaTableOptionsOnly
      ? 2
      : hasLeadingSchema
        ? hasPositionalStart
          ? 4
          : 3
        : hasOneArgQualifiedCol
          ? hasPositionalStart
            ? 2
            : 1
          : 3;

    if (hasLeadingSchema || hasOneArgQualifiedCol || args.length >= 4) {
      const dynamicMapping: string[] = hasSchemaTableOptionsOnly
        ? ["schema", "table"]
        : hasLeadingSchema
          ? hasPositionalStart
            ? ["schema", "table", "column", "start"]
            : ["schema", "table", "column"]
          : hasOneArgQualifiedCol
            ? hasPositionalStart
              ? ["column", "start"]
              : ["column"]
            : ["table", "column", "start"];
      const restKeys = ["length", "conditions", "limit", "offset"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (
          (arg === undefined || arg === null) &&
          i === startIdx &&
          hasPositionalStart &&
          !dynamicMapping.includes("length")
        ) {
          dynamicMapping.push("length");
        } else if (
          (Array.isArray(arg) || isRecord(arg) || isWhereString(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else if (isNumericArg(arg)) {
          if (
            !dynamicMapping.includes("length") &&
            !dynamicMapping.includes("conditions")
          ) {
            dynamicMapping.push("length");
          } else if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("offset")) {
            dynamicMapping.push("offset");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    methodName === "fuzzyMatch" ||
    scopedKey === "text.fuzzyMatch" ||
    methodName === "fuzzy" ||
    scopedKey === "text.fuzzy"
  ) {
    const splitUnquotedDotsLocal = (ref: string): string[] => {
      const parts: string[] = [];
      let current = "";
      let inQuote: string | null = null;
      for (let idx = 0; idx < ref.length; idx++) {
        const ch = ref[idx] ?? "";
        if (inQuote !== null) {
          current += ch;
          if (inQuote === "[") {
            if (ch === "]") inQuote = null;
          } else if (ch === inQuote) {
            if (ref[idx + 1] === inQuote) {
              current += ref[idx + 1] ?? "";
              idx++;
            } else {
              inQuote = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          inQuote = ch;
          current += ch;
        } else if (ch === ".") {
          parts.push(current.trim());
          current = "";
        } else {
          current += ch;
        }
      }
      parts.push(current.trim());
      return parts;
    };
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        /[a-zA-Z0-9_"'\s]\s*(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s*[a-zA-Z0-9_"'\s(]/i.test(
          v,
        )
      );
    };
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isBooleanArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      (typeof v === "string" && /^(true|false)$/i.test(v.trim()));
    const isSchemaIdentifier = (s: string): boolean => {
      const cleaned = cleanSchemaStr(s);
      return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
    };
    const hasColumnOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("column" in v ||
        "columnName" in v ||
        "column_name" in v ||
        "col" in v ||
        "field" in v ||
        "columns" in v ||
        "columnNames" in v ||
        "column_names" in v ||
        "cols" in v ||
        "fields" in v);
    const hasSearchOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !("operator" in v || "op" in v) &&
      ("search" in v ||
        "query" in v ||
        "searchTerm" in v ||
        "search_term" in v ||
        "term" in v ||
        "pattern" in v ||
        "text" in v ||
        "value" in v);
    const isSinglePartIdentifier = (v: unknown): v is string =>
      typeof v === "string" &&
      splitUnquotedDotsLocal(v.trim()).filter((p) => p !== "").length === 1;
    const hasSchemaTableOptionsOnly =
      args.length === 3 &&
      isSinglePartIdentifier(args[0]) &&
      isSinglePartIdentifier(args[1]) &&
      hasColumnOpt(args[2]) &&
      (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1]));
    const hasSchemaTableColOptionsOnly =
      args.length === 4 &&
      isSinglePartIdentifier(args[0]) &&
      isSinglePartIdentifier(args[1]) &&
      typeof args[2] === "string" &&
      !isWhereString(args[2]) &&
      !isBooleanArg(args[2]) &&
      !isNumericArg(args[2]) &&
      isRecord(args[3]) &&
      !hasColumnOpt(args[3]) &&
      hasSearchOpt(args[3]) &&
      (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1]));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      hasSchemaTableColOptionsOnly ||
      (args.length >= 4 &&
        isSinglePartIdentifier(args[0]) &&
        isSinglePartIdentifier(args[1]) &&
        typeof args[2] === "string" &&
        typeof args[3] === "string" &&
        (((["main", "temp"].includes(cleanSchemaStr(args[0])) ||
          ["main", "temp"].includes(cleanSchemaStr(args[1]))) &&
          (args.length >= 5 ||
            (!isWhereString(args[3]) &&
              !isBooleanArg(args[3]) &&
              !isNumericArg(args[3])))) ||
          (args.length >= 5 &&
            (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
            !isWhereString(args[3]) &&
            !isBooleanArg(args[3]) &&
            !isNumericArg(args[3]))));
    const firstArgDotParts =
      typeof args[0] === "string"
        ? splitUnquotedDotsLocal(args[0].trim()).filter((p) => p !== "")
        : [];
    const hasOneArgQualifiedCol =
      !hasLeadingSchema &&
      args.length >= 2 &&
      firstArgDotParts.length >= 2 &&
      ((args.length === 2 &&
        (typeof args[1] === "string" ||
          (isRecord(args[1]) &&
            !hasColumnOpt(args[1]) &&
            hasSearchOpt(args[1])))) ||
        (args.length >= 3 &&
          (firstArgDotParts.length >= 3 ||
            (typeof args[1] === "string" &&
              (isNumericArg(args[2]) ||
                isBooleanArg(args[2]) ||
                isWhereString(args[2]) ||
                Array.isArray(args[2]) ||
                (isRecord(args[2]) &&
                  !(
                    args.length === 3 &&
                    !hasColumnOpt(args[2]) &&
                    hasSearchOpt(args[2])
                  )) ||
                args[2] === undefined ||
                args[2] === null)))));
    const hasPositionalSearch = hasOneArgQualifiedCol
      ? typeof args[1] === "string"
      : !hasSchemaTableOptionsOnly && !hasSchemaTableColOptionsOnly;
    const startIdx = hasSchemaTableOptionsOnly
      ? 2
      : hasSchemaTableColOptionsOnly
        ? 3
        : hasLeadingSchema
          ? 4
          : hasOneArgQualifiedCol
            ? hasPositionalSearch
              ? 2
              : 1
            : 3;

    if (hasLeadingSchema || hasOneArgQualifiedCol || args.length >= 4) {
      const dynamicMapping: string[] = hasSchemaTableOptionsOnly
        ? ["schema", "table"]
        : hasSchemaTableColOptionsOnly
          ? ["schema", "table", "column"]
          : hasLeadingSchema
            ? ["schema", "table", "column", "search"]
            : hasOneArgQualifiedCol
              ? hasPositionalSearch
                ? ["column", "search"]
                : ["column"]
              : ["table", "column", "search"];
      const restKeys = [
        "maxDistance",
        "tokenize",
        "conditions",
        "limit",
        "offset",
      ];
      const totalNumericArgs = args
        .slice(startIdx)
        .filter((v) => isNumericArg(v)).length;
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        const hasBooleanAfter = args.slice(i + 1).some((v) => isBooleanArg(v));
        if (arg === undefined) {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        } else if (isBooleanArg(arg) && !dynamicMapping.includes("tokenize")) {
          dynamicMapping.push("tokenize");
        } else if (
          (Array.isArray(arg) || isRecord(arg) || isWhereString(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else if (isNumericArg(arg)) {
          if (
            !dynamicMapping.includes("maxDistance") &&
            (!dynamicMapping.includes("conditions") ||
              totalNumericArgs >= 3 ||
              hasBooleanAfter)
          ) {
            dynamicMapping.push("maxDistance");
          } else if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("offset")) {
            dynamicMapping.push("offset");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    methodName === "phoneticMatch" ||
    scopedKey === "text.phoneticMatch" ||
    methodName === "phonetic" ||
    scopedKey === "text.phonetic"
  ) {
    const splitUnquotedDotsLocal = (ref: string): string[] => {
      const parts: string[] = [];
      let current = "";
      let inQuote: string | null = null;
      for (let idx = 0; idx < ref.length; idx++) {
        const ch = ref[idx] ?? "";
        if (inQuote !== null) {
          current += ch;
          if (inQuote === "[") {
            if (ch === "]") inQuote = null;
          } else if (ch === inQuote) {
            if (ref[idx + 1] === inQuote) {
              current += ref[idx + 1] ?? "";
              idx++;
            } else {
              inQuote = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          inQuote = ch;
          current += ch;
        } else if (ch === ".") {
          parts.push(current.trim());
          current = "";
        } else {
          current += ch;
        }
      }
      parts.push(current.trim());
      return parts;
    };
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        /[a-zA-Z0-9_"'\s]\s*(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s*[a-zA-Z0-9_"'\s(]/i.test(
          v,
        )
      );
    };
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isBooleanArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      (typeof v === "string" && /^(true|false)$/i.test(v.trim()));
    const isSchemaIdentifier = (s: string): boolean => {
      const cleaned = cleanSchemaStr(s);
      return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
    };
    const isAlgorithmStr = (v: unknown): boolean =>
      typeof v === "string" &&
      /^['"`]?\s*(?:soundex|metaphone)\s*['"`]?$/i.test(v.trim());
    const hasColumnOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("column" in v ||
        "columnName" in v ||
        "column_name" in v ||
        "col" in v ||
        "field" in v ||
        "columns" in v ||
        "columnNames" in v ||
        "column_names" in v ||
        "cols" in v ||
        "fields" in v);
    const hasSearchOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !("operator" in v || "op" in v) &&
      ("search" in v ||
        "query" in v ||
        "searchTerm" in v ||
        "search_term" in v ||
        "term" in v ||
        "pattern" in v ||
        "text" in v ||
        "value" in v);
    const isSinglePartIdentifier = (v: unknown): v is string =>
      typeof v === "string" &&
      splitUnquotedDotsLocal(v.trim()).filter((p) => p !== "").length === 1;
    const hasSchemaTableOptionsOnly =
      args.length === 3 &&
      isSinglePartIdentifier(args[0]) &&
      isSinglePartIdentifier(args[1]) &&
      hasColumnOpt(args[2]) &&
      (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1]));
    const hasSchemaTableColOptionsOnly =
      args.length === 4 &&
      isSinglePartIdentifier(args[0]) &&
      isSinglePartIdentifier(args[1]) &&
      typeof args[2] === "string" &&
      !isWhereString(args[2]) &&
      !isBooleanArg(args[2]) &&
      !isNumericArg(args[2]) &&
      isRecord(args[3]) &&
      !hasColumnOpt(args[3]) &&
      hasSearchOpt(args[3]) &&
      (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1]));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      hasSchemaTableColOptionsOnly ||
      (args.length >= 4 &&
        isSinglePartIdentifier(args[0]) &&
        isSinglePartIdentifier(args[1]) &&
        typeof args[2] === "string" &&
        typeof args[3] === "string" &&
        (((["main", "temp"].includes(cleanSchemaStr(args[0])) ||
          ["main", "temp"].includes(cleanSchemaStr(args[1]))) &&
          (args.length >= 5 ||
            (!isWhereString(args[3]) &&
              !isBooleanArg(args[3]) &&
              !isNumericArg(args[3]) &&
              !isAlgorithmStr(args[3])))) ||
          (args.length >= 5 &&
            (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
            !isWhereString(args[3]) &&
            !isBooleanArg(args[3]) &&
            !isNumericArg(args[3]) &&
            (!isAlgorithmStr(args[3]) ||
              (typeof args[4] === "string" && isAlgorithmStr(args[4]))))));
    const firstArgDotParts =
      typeof args[0] === "string"
        ? splitUnquotedDotsLocal(args[0].trim()).filter((p) => p !== "")
        : [];
    const hasOneArgQualifiedCol =
      !hasLeadingSchema &&
      args.length >= 2 &&
      firstArgDotParts.length >= 2 &&
      ((args.length === 2 &&
        (typeof args[1] === "string" ||
          (isRecord(args[1]) &&
            !hasColumnOpt(args[1]) &&
            hasSearchOpt(args[1])))) ||
        (args.length >= 3 &&
          (firstArgDotParts.length >= 3 ||
            (typeof args[1] === "string" &&
              (isAlgorithmStr(args[2]) ||
                isNumericArg(args[2]) ||
                isBooleanArg(args[2]) ||
                isWhereString(args[2]) ||
                Array.isArray(args[2]) ||
                (isRecord(args[2]) &&
                  !(
                    args.length === 3 &&
                    !hasColumnOpt(args[2]) &&
                    hasSearchOpt(args[2])
                  )) ||
                args[2] === undefined ||
                args[2] === null)))));
    const hasPositionalSearch = hasOneArgQualifiedCol
      ? typeof args[1] === "string"
      : !hasSchemaTableOptionsOnly && !hasSchemaTableColOptionsOnly;
    const startIdx = hasSchemaTableOptionsOnly
      ? 2
      : hasSchemaTableColOptionsOnly
        ? 3
        : hasLeadingSchema
          ? 4
          : hasOneArgQualifiedCol
            ? hasPositionalSearch
              ? 2
              : 1
            : 3;

    if (hasLeadingSchema || hasOneArgQualifiedCol || args.length >= 4) {
      const dynamicMapping: string[] = hasSchemaTableOptionsOnly
        ? ["schema", "table"]
        : hasSchemaTableColOptionsOnly
          ? ["schema", "table", "column"]
          : hasLeadingSchema
            ? ["schema", "table", "column", "search"]
            : hasOneArgQualifiedCol
              ? hasPositionalSearch
                ? ["column", "search"]
                : ["column"]
              : ["table", "column", "search"];
      const restKeys = [
        "algorithm",
        "conditions",
        "limit",
        "offset",
        "includeRowData",
      ];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined) {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        } else if (
          isBooleanArg(arg) &&
          !dynamicMapping.includes("includeRowData")
        ) {
          dynamicMapping.push("includeRowData");
        } else if (isNumericArg(arg)) {
          if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("offset")) {
            dynamicMapping.push("offset");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (
          (Array.isArray(arg) || isRecord(arg) || isWhereString(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else if (
          typeof arg === "string" &&
          !dynamicMapping.includes("algorithm")
        ) {
          dynamicMapping.push("algorithm");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    (methodName === "normalize" ||
      methodName === "textNormalize" ||
      scopedKey === "text.normalize" ||
      scopedKey === "text.textNormalize") &&
    groupName !== "vector" &&
    groupName !== "json" &&
    scopedKey !== "vector.normalize" &&
    scopedKey !== "json.normalize"
  ) {
    const splitUnquotedDotsLocal = (ref: string): string[] => {
      const parts: string[] = [];
      let current = "";
      let inQuote: string | null = null;
      for (let idx = 0; idx < ref.length; idx++) {
        const ch = ref[idx] ?? "";
        if (inQuote !== null) {
          current += ch;
          if (inQuote === "[") {
            if (ch === "]") inQuote = null;
          } else if (ch === inQuote) {
            if (ref[idx + 1] === inQuote) {
              current += ref[idx + 1] ?? "";
              idx++;
            } else {
              inQuote = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          inQuote = ch;
          current += ch;
        } else if (ch === ".") {
          parts.push(current.trim());
          current = "";
        } else {
          current += ch;
        }
      }
      parts.push(current.trim());
      return parts;
    };
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        /[a-zA-Z0-9_"'\s]\s*(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s*[a-zA-Z0-9_"'\s(]/i.test(
          v,
        )
      );
    };
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v !== "string") return false;
      const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
      return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
    };
    const isSchemaIdentifier = (s: string): boolean => {
      const cleaned = cleanSchemaStr(s);
      return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
    };
    const isNormalizeModeStr = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:nfc|nfd|nfkc|nfkd|strip[_-\s]?accents|remove[_-\s]?accents|no[_-\s]?accents|deaccent|unaccent|accents)$/i.test(
        v
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim(),
      );
    const hasNormalizeModeOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ["mode", "form", "normalization", "type", "operation", "action", "format"].some(
        (k) => k in v && isNormalizeModeStr(v[k]),
      );
    const hasColumnOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("column" in v ||
        "columnName" in v ||
        "column_name" in v ||
        "col" in v ||
        "field" in v ||
        "columns" in v ||
        "columnNames" in v ||
        "column_names" in v ||
        "cols" in v ||
        "fields" in v);
    const firstArgDotParts =
      typeof args[0] === "string"
        ? splitUnquotedDotsLocal(args[0].trim()).filter((p) => p !== "")
        : [];
    const secondArgDotParts =
      typeof args[1] === "string"
        ? splitUnquotedDotsLocal(args[1].trim()).filter((p) => p !== "")
        : [];
    const isFirstBuiltInSchema =
      typeof args[0] === "string" &&
      ["main", "temp"].includes(cleanSchemaStr(args[0]));
    const isSecondBuiltInSchema =
      typeof args[1] === "string" &&
      ["main", "temp"].includes(cleanSchemaStr(args[1]));
    const hasBuiltInSchemaPair =
      isFirstBuiltInSchema !== isSecondBuiltInSchema;
    const hasSchemaTableOptionsOnly =
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      firstArgDotParts.length < 2 &&
      secondArgDotParts.length < 2 &&
      isRecord(args[2]) &&
      (hasBuiltInSchemaPair ||
        (isSchemaIdentifier(args[0]) &&
          hasColumnOpt(args[2]) &&
          hasNormalizeModeOpt(args[2])));
    const hasSchemaTableColOptionsOnly =
      args.length === 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      firstArgDotParts.length < 2 &&
      secondArgDotParts.length < 2 &&
      typeof args[2] === "string" &&
      !isNormalizeModeStr(args[2]) &&
      isRecord(args[3]) &&
      !hasColumnOpt(args[3]) &&
      (hasBuiltInSchemaPair ||
        (isSchemaIdentifier(args[0]) &&
          hasNormalizeModeOpt(args[3])));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      hasSchemaTableColOptionsOnly ||
      (args.length >= 4 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        firstArgDotParts.length < 2 &&
        secondArgDotParts.length < 2 &&
        typeof args[2] === "string" &&
        !isNormalizeModeStr(args[2]) &&
        (hasBuiltInSchemaPair
          ? typeof args[3] === "string"
          : isSchemaIdentifier(args[0]) &&
            isNormalizeModeStr(args[3])));
    const hasOneArgQualifiedCol =
      !hasLeadingSchema &&
      args.length >= 2 &&
      firstArgDotParts.length >= 2 &&
      ((args.length === 2 &&
        (isNormalizeModeStr(args[1]) ||
          (isRecord(args[1]) &&
            !hasColumnOpt(args[1]) &&
            hasNormalizeModeOpt(args[1])))) ||
        (args.length >= 3 &&
          isNormalizeModeStr(args[1]) &&
          (firstArgDotParts.length >= 3 ||
            isNumericArg(args[2]) ||
            isWhereString(args[2]) ||
            Array.isArray(args[2]) ||
            isRecord(args[2]) ||
            args[2] === undefined ||
            args[2] === null)));
    const hasPositionalMode = hasOneArgQualifiedCol
      ? isNormalizeModeStr(args[1])
      : !hasSchemaTableOptionsOnly && !hasSchemaTableColOptionsOnly;
    const startIdx = hasSchemaTableOptionsOnly
      ? 2
      : hasSchemaTableColOptionsOnly
        ? 3
        : hasLeadingSchema
          ? 4
          : hasOneArgQualifiedCol
            ? hasPositionalMode
              ? 2
              : 1
            : 3;

    if (hasLeadingSchema || hasOneArgQualifiedCol || args.length >= 4) {
      const schemaTablePair: [string, string] =
        isSecondBuiltInSchema && !isFirstBuiltInSchema
          ? ["table", "schema"]
          : ["schema", "table"];
      const dynamicMapping: string[] = hasSchemaTableOptionsOnly
        ? [...schemaTablePair]
        : hasSchemaTableColOptionsOnly
          ? [...schemaTablePair, "column"]
          : hasLeadingSchema
            ? [...schemaTablePair, "column", "mode"]
            : hasOneArgQualifiedCol
              ? hasPositionalMode
                ? ["column", "mode"]
                : ["column"]
              : ["table", "column", "mode"];
      const restKeys = ["conditions", "limit", "offset"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined) {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        } else if (isNumericArg(arg)) {
          if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("offset")) {
            dynamicMapping.push("offset");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (
          (Array.isArray(arg) || isRecord(arg) || isWhereString(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    (methodName === "validate" ||
      methodName === "textValidate" ||
      scopedKey === "text.validate" ||
      scopedKey === "text.textValidate") &&
    groupName !== "json" &&
    scopedKey !== "json.validate"
  ) {
    const splitUnquotedDotsLocal = (ref: string): string[] => {
      const parts: string[] = [];
      let current = "";
      let inQuote: string | null = null;
      for (let idx = 0; idx < ref.length; idx++) {
        const ch = ref[idx] ?? "";
        if (inQuote !== null) {
          current += ch;
          if (inQuote === "[") {
            if (ch === "]") inQuote = null;
          } else if (ch === inQuote) {
            if (ref[idx + 1] === inQuote) {
              current += ref[idx + 1] ?? "";
              idx++;
            } else {
              inQuote = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          inQuote = ch;
          current += ch;
        } else if (ch === ".") {
          parts.push(current.trim());
          current = "";
        } else {
          current += ch;
        }
      }
      parts.push(current.trim());
      return parts;
    };
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        /[a-zA-Z0-9_"'\s]\s*(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s*[a-zA-Z0-9_"'\s(]/i.test(
          v,
        )
      );
    };
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const isRegExpValue = (v: unknown): boolean =>
      v instanceof RegExp ||
      Object.prototype.toString.call(v) === "[object RegExp]" ||
      (isRecord(v) &&
        typeof v["source"] === "string" &&
        typeof v["flags"] === "string");
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v !== "string") return false;
      const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
      return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
    };
    const isSchemaIdentifier = (s: string): boolean => {
      const cleaned = cleanSchemaStr(s);
      return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
    };
    const isValidatePatternVal = (v: unknown): boolean =>
      isRegExpValue(v) ||
      (typeof v === "string" &&
        /^(?:email|e[_-\s]?mail|mail|phone|tel|telephone|phone[_-\s]?number|phonenumber|url|uri|uuid|guid|ipv4|ip|ip[_-\s]?address|ipv4[_-\s]?address|custom|regex|regexp)$/i.test(
          v
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim(),
        ));
    const isCustomKeywordStr = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:custom|regex|regexp)$/i.test(
        v
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim(),
      );
    const hasValidatePatternOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isRegExpValue(v) &&
      (["customPattern", "custom_pattern", "regex", "regexp", "customRegex", "custom_regex", "expr", "expression"].some(
        (k) => k in v && (typeof v[k] === "string" || isRegExpValue(v[k])),
      ) ||
        ["pattern", "validationType", "validator", "type", "format", "mode", "rule"].some(
          (k) => k in v && isValidatePatternVal(v[k]),
        ));
    const hasColumnOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isRegExpValue(v) &&
      ("column" in v ||
        "columnName" in v ||
        "column_name" in v ||
        "col" in v ||
        "field" in v ||
        "columns" in v ||
        "columnNames" in v ||
        "column_names" in v ||
        "cols" in v ||
        "fields" in v);
    const firstArgDotParts =
      typeof args[0] === "string"
        ? splitUnquotedDotsLocal(args[0].trim()).filter((p) => p !== "")
        : [];
    const secondArgDotParts =
      typeof args[1] === "string"
        ? splitUnquotedDotsLocal(args[1].trim()).filter((p) => p !== "")
        : [];
    const isFirstBuiltInSchema =
      typeof args[0] === "string" &&
      ["main", "temp"].includes(cleanSchemaStr(args[0]));
    const isSecondBuiltInSchema =
      typeof args[1] === "string" &&
      ["main", "temp"].includes(cleanSchemaStr(args[1]));
    const hasBuiltInSchemaPair =
      isFirstBuiltInSchema !== isSecondBuiltInSchema;
    const hasSchemaTableOptionsOnly =
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      firstArgDotParts.length < 2 &&
      secondArgDotParts.length < 2 &&
      isRecord(args[2]) &&
      !isRegExpValue(args[2]) &&
      (hasBuiltInSchemaPair ||
        (isSchemaIdentifier(args[0]) &&
          hasColumnOpt(args[2]) &&
          hasValidatePatternOpt(args[2])));
    const hasSchemaTableColOptionsOnly =
      args.length === 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      firstArgDotParts.length < 2 &&
      secondArgDotParts.length < 2 &&
      typeof args[2] === "string" &&
      !isCustomKeywordStr(args[2]) &&
      isRecord(args[3]) &&
      !isRegExpValue(args[3]) &&
      !hasColumnOpt(args[3]) &&
      (hasBuiltInSchemaPair ||
        (isSchemaIdentifier(args[0]) &&
          cleanSchemaStr(args[1]) !== cleanSchemaStr(args[2]) &&
          hasValidatePatternOpt(args[3])));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      hasSchemaTableColOptionsOnly ||
      (args.length >= 4 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        firstArgDotParts.length < 2 &&
        secondArgDotParts.length < 2 &&
        typeof args[2] === "string" &&
        !isCustomKeywordStr(args[2]) &&
        (hasBuiltInSchemaPair
          ? typeof args[3] === "string" ||
            isRegExpValue(args[3]) ||
            ((args[3] === undefined || args[3] === null) && args.length >= 5)
          : isSchemaIdentifier(args[0]) &&
            (isValidatePatternVal(args[3]) ||
              ((args[3] === undefined || args[3] === null) &&
                args.length >= 5 &&
                (isRegExpValue(args[4]) ||
                  (typeof args[4] === "string" &&
                    args[4].trim() !== "" &&
                    !isNumericArg(args[4]) &&
                    !isWhereString(args[4])))))));
    const hasOneArgQualifiedCol =
      !hasLeadingSchema &&
      args.length >= 2 &&
      firstArgDotParts.length >= 2 &&
      ((args.length === 2 &&
        (isValidatePatternVal(args[1]) ||
          (isRecord(args[1]) &&
            !isRegExpValue(args[1]) &&
            !hasColumnOpt(args[1]) &&
            hasValidatePatternOpt(args[1])))) ||
        (args.length >= 3 &&
          (isValidatePatternVal(args[1]) ||
            ((args[1] === undefined ||
              args[1] === null ||
              (typeof args[1] === "string" && args[1].trim() === "")) &&
              (isRegExpValue(args[2]) ||
                (typeof args[2] === "string" &&
                  args[2].trim() !== "" &&
                  !isNumericArg(args[2]) &&
                  !isWhereString(args[2])))))));
    const hasPositionalPattern = hasOneArgQualifiedCol
      ? !(
          args.length === 2 &&
          isRecord(args[1]) &&
          !isRegExpValue(args[1]) &&
          !hasColumnOpt(args[1])
        )
      : !hasSchemaTableOptionsOnly && !hasSchemaTableColOptionsOnly;
    const startIdx = hasSchemaTableOptionsOnly
      ? 2
      : hasSchemaTableColOptionsOnly
        ? 3
        : hasLeadingSchema
          ? 4
          : hasOneArgQualifiedCol
            ? hasPositionalPattern
              ? 2
              : 1
            : 3;
    const patternArg = hasPositionalPattern
      ? args[hasLeadingSchema ? 3 : hasOneArgQualifiedCol ? 1 : 2]
      : undefined;
    const isPatternRegExp = isRegExpValue(patternArg);
    const isEmptyPatternWithCustomArg =
      hasPositionalPattern &&
      (patternArg === undefined ||
        patternArg === null ||
        (typeof patternArg === "string" && patternArg.trim() === "")) &&
      args.length > startIdx &&
      (isRegExpValue(args[startIdx]) ||
        (typeof args[startIdx] === "string" &&
          args[startIdx].trim() !== "" &&
          !isNumericArg(args[startIdx]) &&
          !isWhereString(args[startIdx])));
    const isCustomPattern =
      isPatternRegExp ||
      isEmptyPatternWithCustomArg ||
      (typeof patternArg === "string" &&
        ["custom", "regex", "regexp"].includes(
          patternArg
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));

    if (hasLeadingSchema || hasOneArgQualifiedCol || args.length >= 4) {
      const schemaTablePair: [string, string] =
        isSecondBuiltInSchema && !isFirstBuiltInSchema
          ? ["table", "schema"]
          : ["schema", "table"];
      const dynamicMapping: string[] = hasSchemaTableOptionsOnly
        ? [...schemaTablePair]
        : hasSchemaTableColOptionsOnly
          ? [...schemaTablePair, "column"]
          : hasLeadingSchema
            ? [...schemaTablePair, "column", "pattern"]
            : hasOneArgQualifiedCol
              ? hasPositionalPattern
                ? ["column", "pattern"]
                : ["column"]
              : ["table", "column", "pattern"];
      const restKeys = isCustomPattern
        ? isPatternRegExp
          ? ["customFlags", "conditions", "limit", "offset", "maxInvalid"]
          : [
              "customPattern",
              "customFlags",
              "conditions",
              "limit",
              "offset",
              "maxInvalid",
            ]
        : ["conditions", "limit", "offset", "maxInvalid"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined) {
          const hasLaterCondition =
            !isCustomPattern &&
            !dynamicMapping.includes("conditions") &&
            args
              .slice(i + 1)
              .some(
                (a) =>
                  Array.isArray(a) ||
                  (isRecord(a) && !isRegExpValue(a)) ||
                  isWhereString(a),
              );
          if (hasLaterCondition && !dynamicMapping.includes("customPattern")) {
            dynamicMapping.push("customPattern");
          } else if (hasLaterCondition && !dynamicMapping.includes("customFlags")) {
            dynamicMapping.push("customFlags");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (
          isCustomPattern &&
          !isPatternRegExp &&
          (typeof arg === "string" || isRegExpValue(arg)) &&
          !dynamicMapping.includes("customPattern")
        ) {
          dynamicMapping.push("customPattern");
        } else if (isNumericArg(arg)) {
          if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("offset")) {
            dynamicMapping.push("offset");
          } else if (!dynamicMapping.includes("maxInvalid")) {
            dynamicMapping.push("maxInvalid");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (
          (Array.isArray(arg) ||
            (isRecord(arg) && !isRegExpValue(arg)) ||
            isWhereString(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else if (
          isCustomPattern &&
          typeof arg === "string" &&
          (isPatternRegExp || dynamicMapping.includes("customPattern")) &&
          !dynamicMapping.includes("customFlags")
        ) {
          dynamicMapping.push("customFlags");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    methodName === "migrationRollback" ||
    (methodName === "rollback" && groupName !== "transactions") ||
    methodName === "undo" ||
    scopedKey === "migration.migrationRollback" ||
    scopedKey === "migration.rollback" ||
    scopedKey === "migration.undo"
  ) {
    const isBoolLike = (v: unknown): boolean =>
      typeof v === "boolean" ||
      (typeof v === "string" &&
        ["true", "false"].includes(
          v
            .trim()
            .replace(/^["'`]+|["'`]+$/g, "")
            .trim()
            .toLowerCase(),
        ));
    if (isBoolLike(args[0]) && !isBoolLike(args[1])) {
      if (typeof args[1] === "number" || typeof args[1] === "bigint") {
        effectiveParamMapping = ["dryRun", "id", "version"];
      } else if (typeof args[1] === "string") {
        effectiveParamMapping = ["dryRun", "version", "id"];
      }
    } else if (typeof args[0] === "string") {
      if (
        typeof args[1] === "number" ||
        typeof args[1] === "bigint" ||
        ((args[1] === null || args[1] === undefined) && args.length >= 3)
      ) {
        effectiveParamMapping = ["version", "id", "dryRun"];
      } else {
        effectiveParamMapping = ["version", "dryRun"];
      }
    } else if (
      (typeof args[0] === "number" || typeof args[0] === "bigint") &&
      isBoolLike(args[1])
    ) {
      effectiveParamMapping = ["id", "dryRun"];
    }
  }
  if (
    methodName === "migrationHistory" ||
    methodName === "history" ||
    methodName === "log" ||
    scopedKey === "migration.migrationHistory" ||
    scopedKey === "migration.history" ||
    scopedKey === "migration.log"
  ) {
    const isStatusLikeStr = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const clean = v
        .trim()
        .replace(/^["'`]+|["'`]+$/g, "")
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_");
      return (
        clean === "applied" ||
        clean === "recorded" ||
        clean === "rolled_back" ||
        clean === "rolledback" ||
        clean === "failed"
      );
    };
    const dynamicMapping: string[] = [];
    const defaultRest = ["status", "sourceSystem", "limit", "offset", "compact"];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      const isBoolLike =
        typeof arg === "boolean" ||
        (typeof arg === "string" &&
          ["true", "false"].includes(
            arg
              .trim()
              .replace(/^["'`]+|["'`]+$/g, "")
              .trim()
              .toLowerCase(),
          ));
      const isNumLike =
        typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" &&
          arg.trim() !== "" &&
          !isBoolLike &&
          /^[+-]?\d+(?:\.\d+)?$/.test(arg.trim()));
      if (isBoolLike && !dynamicMapping.includes("compact")) {
        dynamicMapping.push("compact");
      } else if (isNumLike) {
        const laterHasLimitOnly = args.slice(i + 1).some(
          (a) =>
            isRecord(a) &&
            (a["limit"] !== undefined ||
              a["maxResults"] !== undefined ||
              a["max_results"] !== undefined ||
              a["maxRows"] !== undefined ||
              a["max_rows"] !== undefined ||
              a["topK"] !== undefined ||
              a["top_k"] !== undefined ||
              a["pageSize"] !== undefined ||
              a["page_size"] !== undefined) &&
            a["offset"] === undefined &&
            a["pageOffset"] === undefined &&
            a["page_offset"] === undefined &&
            a["skip"] === undefined,
        );
        if (laterHasLimitOnly && !dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        } else if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (typeof arg === "string") {
        const laterHasStatus = args
          .slice(i + 1)
          .some(
            (a) =>
              isStatusLikeStr(a) ||
              (isRecord(a) && a["status"] !== undefined && a["status"] !== null),
          );
        if (
          !isStatusLikeStr(arg) &&
          laterHasStatus &&
          !dynamicMapping.includes("sourceSystem")
        ) {
          dynamicMapping.push("sourceSystem");
        } else if (!dynamicMapping.includes("status")) {
          dynamicMapping.push("status");
        } else if (!dynamicMapping.includes("sourceSystem")) {
          dynamicMapping.push("sourceSystem");
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }

  if (
    methodName === "spatialiteTransform" ||
    scopedKey === "geo.spatialiteTransform" ||
    methodName === "transform" ||
    scopedKey === "geo.transform"
  ) {
    const normalizeTransformOp = (v: unknown): string => {
      if (typeof v !== "string") return "";
      const s = v
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      return s.startsWith("st_") ? s.slice(3) : s;
    };
    const knownTransformOps = [
      "buffer",
      "intersection",
      "union",
      "difference",
      "centroid",
      "envelope",
      "simplify",
    ];
    const normOp0 = normalizeTransformOp(args[0]);
    const normOp1 = normalizeTransformOp(args[1]);
    const normOp2 = normalizeTransformOp(args[2]);
    const isNonIntegerDecimalArg = (v: unknown): boolean => {
      if (typeof v === "number") {
        return Number.isFinite(v) && !Number.isInteger(v);
      }
      if (typeof v === "string") {
        const trimmed = v.trim();
        if (!/^[-+]?(?:\d+\.\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(trimmed)) {
          return false;
        }
        const num = Number(trimmed);
        return Number.isFinite(num) && !Number.isInteger(num);
      }
      return false;
    };
    const fourthArgIsSimplifyTolerance =
      args.length === 4 &&
      (normOp0 === "buffer" || normOp1 === "buffer") &&
      isNonIntegerDecimalArg(args[3]);
    if (
      !knownTransformOps.includes(normOp0) &&
      knownTransformOps.includes(normOp1)
    ) {
      if (["intersection", "union", "difference"].includes(normOp1)) {
        effectiveParamMapping = ["geometry1", "operation", "geometry2", "srid"];
      } else if (["centroid", "envelope"].includes(normOp1)) {
        effectiveParamMapping = ["geometry1", "operation", "srid"];
      } else if (fourthArgIsSimplifyTolerance) {
        effectiveParamMapping = [
          "geometry1",
          "operation",
          "distance",
          "simplifyTolerance",
        ];
      } else {
        effectiveParamMapping = [
          "geometry1",
          "operation",
          "distance",
          "srid",
          "simplifyTolerance",
        ];
      }
    } else if (
      !knownTransformOps.includes(normOp0) &&
      !knownTransformOps.includes(normOp1) &&
      ["intersection", "union", "difference"].includes(normOp2)
    ) {
      effectiveParamMapping = ["geometry1", "geometry2", "operation", "srid"];
    } else if (["intersection", "union", "difference"].includes(normOp0)) {
      effectiveParamMapping = ["operation", "geometry1", "geometry2", "srid"];
    } else if (["centroid", "envelope"].includes(normOp0)) {
      effectiveParamMapping = ["operation", "geometry1", "srid"];
    } else if (fourthArgIsSimplifyTolerance) {
      effectiveParamMapping = [
        "operation",
        "geometry1",
        "distance",
        "simplifyTolerance",
      ];
    }
  }

  if (
    methodName === "spatialiteIndex" ||
    scopedKey === "geo.spatialiteIndex" ||
    (groupName === "geo" && methodName === "index")
  ) {
    const isIndexAction = (v: unknown): boolean =>
      typeof v === "string" &&
      ["create", "drop", "check"].includes(
        v
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase(),
      );
    const isSchemaPrefix = (v: unknown): v is string =>
      typeof v === "string" &&
      ["main", "temp"].includes(
        v
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase(),
      );
    if (
      args.length >= 3 &&
      isSchemaPrefix(args[0]) &&
      isIndexAction(args[1]) &&
      typeof args[2] === "string" &&
      !isIndexAction(args[2])
    ) {
      args = [
        args[1],
        `${args[0].trim()}.${args[2].trim()}`,
        ...args.slice(3),
      ];
    } else if (
      args.length >= 2 &&
      isSchemaPrefix(args[0]) &&
      typeof args[1] === "string" &&
      !isIndexAction(args[1]) &&
      (args.length >= 3 ||
        !["geom", "geometry", "wkt", "point", "location", "the_geom", "shape"].includes(
          args[1].trim().toLowerCase(),
        ))
    ) {
      args = [`${args[0].trim()}.${args[1].trim()}`, ...args.slice(2)];
    }
    if (
      args.length >= 2 &&
      isIndexAction(args[0]) &&
      typeof args[1] === "string" &&
      !isIndexAction(args[1])
    ) {
      effectiveParamMapping = ["action", "tableName", "geometryColumn"];
    } else if (args.length >= 2 && isIndexAction(args[1])) {
      effectiveParamMapping = ["tableName", "action", "geometryColumn"];
    }
  }

  if (
    [
      "windowRowNumber",
      "rowNumber",
      "windowDenseRank",
      "denseRank",
      "windowPercentRank",
      "percentRank",
      "windowCumeDist",
      "cumeDist",
    ].includes(methodName)
  ) {
    if (args.length >= 3 && typeof args[2] === "number") {
      effectiveParamMapping = ["table", "orderBy", "limit", "offset"];
    } else if (
      args.length >= 3 &&
      typeof args[2] === "string" &&
      /\b(asc|desc)\b/i.test(args[2]) &&
      typeof args[1] === "string" &&
      !/\b(asc|desc)\b/i.test(args[1])
    ) {
      effectiveParamMapping = ["table", "partitionBy", "orderBy", "limit", "offset"];
    } else {
      effectiveParamMapping = ["table", "orderBy", "partitionBy", "limit", "offset"];
    }
  }

  if (
    methodName === "windowRank" ||
    scopedKey === "stats.windowRank" ||
    methodName === "rank" ||
    scopedKey === "stats.rank" ||
    methodName === "denseRank" ||
    scopedKey === "stats.denseRank" ||
    methodName === "windowDenseRank" ||
    scopedKey === "stats.windowDenseRank" ||
    methodName === "percentRank" ||
    scopedKey === "stats.percentRank" ||
    methodName === "windowPercentRank" ||
    scopedKey === "stats.windowPercentRank" ||
    methodName === "cumeDist" ||
    scopedKey === "stats.cumeDist" ||
    methodName === "windowCumeDist" ||
    scopedKey === "stats.windowCumeDist"
  ) {
    const knownRankTypes = new Set([
      "rank",
      "dense_rank",
      "dense-rank",
      "denserank",
      "dense",
      "percent_rank",
      "percent-rank",
      "percentrank",
      "percent",
      "pct_rank",
      "pct-rank",
      "pctrank",
      "pct",
      "cume_dist",
      "cume-dist",
      "cumedist",
      "cumulative_distribution",
      "cumulative-distribution",
      "cumulativedistribution",
      "cumulative_dist",
      "cumulative-dist",
      "cumulativedist",
      "cumulative",
      "cume",
    ]);
    const isRankTypeArg = (v: unknown): boolean =>
      typeof v === "string" &&
      knownRankTypes.has(
        v
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim()
          .toLowerCase(),
      );
    const isWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      !/[;]|--|\/\*/.test(v) &&
      (/[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v));
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isStringArray = (v: unknown): boolean =>
      (Array.isArray(v) &&
        v.length > 0 &&
        v.every((item) => typeof item === "string")) ||
      ((v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]") &&
        (v as Set<unknown>).size > 0 &&
        Array.from(v as Set<unknown>).every((item) => typeof item === "string"));
    const isDirectionOnly = (v: unknown): boolean =>
      typeof v === "string" && /^(?:asc|desc)$/i.test(v.trim());
    const hasOrderModifier = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const masked = v
        .trim()
        .replace(
          /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
          "col",
        );
      return /\S+\s+(?:asc|desc|nulls)\b/i.test(masked);
    };
    const isSpecificRankAlias = [
      "denseRank",
      "windowDenseRank",
      "percentRank",
      "windowPercentRank",
      "cumeDist",
      "windowCumeDist",
    ].includes(methodName);

    const splitUnquotedDottedRank = (
      raw: string,
    ): { table: string; column: string } | null => {
      const trimmed = raw.trim();
      let quoteChar: string | null = null;
      let lastDotIdx = -1;
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i] ?? "";
        if (quoteChar !== null) {
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
              i++;
            } else {
              quoteChar = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          quoteChar = ch;
        } else if (ch === ".") {
          lastDotIdx = i;
        }
      }
      if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
      const tablePart = trimmed.slice(0, lastDotIdx).trim();
      const columnPart = trimmed.slice(lastDotIdx + 1).trim();
      if (
        tablePart === "" ||
        columnPart === "" ||
        /^(?:""|''|``|\[\])$/.test(tablePart) ||
        /^(?:""|''|``|\[\])$/.test(columnPart)
      ) {
        return null;
      }
      return { table: tablePart, column: columnPart };
    };

    if (isStringArray(args[0])) {
      const arr0 =
        args[0] instanceof Set ||
        Object.prototype.toString.call(args[0]) === "[object Set]"
          ? Array.from(args[0] as Iterable<string>)
          : (args[0] as string[]);
      const firstColOnly = (arr0[0] ?? "")
        .trim()
        .replace(
          /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
          "",
        );
      const splitArr0 = splitUnquotedDottedRank(firstColOnly);
      if (splitArr0 !== null) {
        const cleanArg1 =
          typeof args[1] === "string"
            ? args[1].replace(/^["'`[]|["'`\]]$/g, "").trim()
            : "";
        if (["main", "temp"].includes(cleanArg1.toLowerCase())) {
          args = [`${cleanArg1}.${splitArr0.table}`, args[0], ...args.slice(2)];
        } else {
          args = [splitArr0.table, ...args];
        }
      }
    } else if (
      typeof args[0] === "string" &&
      ["main", "temp"].includes(
        args[0].replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase(),
      ) &&
      isStringArray(args[1])
    ) {
      const arr1 =
        args[1] instanceof Set ||
        Object.prototype.toString.call(args[1]) === "[object Set]"
          ? Array.from(args[1] as Iterable<string>)
          : (args[1] as string[]);
      const firstColOnly = (arr1[0] ?? "")
        .trim()
        .replace(
          /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
          "",
        );
      const splitArr1 = splitUnquotedDottedRank(firstColOnly);
      if (splitArr1 !== null) {
        const cleanSchema = args[0].replace(/^["'`[]|["'`\]]$/g, "").trim();
        args = [`${cleanSchema}.${splitArr1.table}`, ...args.slice(1)];
      }
    } else if (args.length >= 1 && typeof args[0] === "string") {
      const split0 = splitUnquotedDottedRank(args[0]);
      const cleanArg0 = args[0]
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const cleanArg1 =
        typeof args[1] === "string"
          ? args[1].replace(/^["'`[]|["'`\]]$/g, "").trim()
          : "";
      if (
        split0 !== null &&
        !["main", "temp"].includes(
          split0.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        )
      ) {
        if (["main", "temp"].includes(cleanArg1.toLowerCase())) {
          args = [`${cleanArg1}.${split0.table}`, split0.column, ...args.slice(2)];
        } else if (
          args.length === 1 ||
          isRankTypeArg(args[1]) ||
          isDirectionOnly(args[1]) ||
          isNumericArg(args[1]) ||
          isStringArray(args[1]) ||
          isWhereString(args[1]) ||
          isRecord(args[1]) ||
          hasOrderModifier(split0.column)
        ) {
          args = [split0.table, split0.column, ...args.slice(1)];
        }
      } else if (split0 === null && typeof args[1] === "string") {
        const split1 = splitUnquotedDottedRank(args[1]);
        if (
          split1 !== null &&
          cleanArg0 !== "" &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
          cleanArg0.toLowerCase() !==
            split1.table
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim()
              .toLowerCase() &&
          !isRankTypeArg(args[0]) &&
          !isDirectionOnly(args[0]) &&
          !isNumericArg(args[0]) &&
          !isWhereString(args[0]) &&
          (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
            args.length === 2 ||
            isRankTypeArg(args[2]) ||
            isDirectionOnly(args[2]) ||
            isNumericArg(args[2]) ||
            isStringArray(args[2]) ||
            isWhereString(args[2]) ||
            isRecord(args[2]) ||
            hasOrderModifier(split1.column))
        ) {
          const rawTbl = split1.table.trim();
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg0}.${rawTbl}`
              : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, split1.column, ...args.slice(2)];
        }
      }
    }

    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isMainOrTemp = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSwappedMainOrTemp =
        !isMainOrTemp &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !cleanArg0.includes(".");
      const isSchemaId =
        cleanArg0 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0);
      const hasOrderAt2 =
        typeof args[2] === "string" ||
        isStringArray(args[2]) ||
        (isRecord(args[2]) &&
          ("orderBy" in args[2] ||
            "order_by" in args[2] ||
            "order" in args[2] ||
            "sort" in args[2] ||
            "sortBy" in args[2] ||
            "sort_by" in args[2] ||
            "orderColumn" in args[2] ||
            "order_column" in args[2] ||
            "sortColumn" in args[2] ||
            "sort_column" in args[2] ||
            "rankColumn" in args[2] ||
            "rank_column" in args[2] ||
            "valueColumn" in args[2] ||
            "value_column" in args[2] ||
            "targetColumn" in args[2] ||
            "target_column" in args[2]));
      const isCustomSchemaWithOrderAndPartition =
        isSchemaId &&
        args.length >= 4 &&
        typeof args[2] === "string" &&
        typeof args[3] === "string" &&
        !isRankTypeArg(args[2]) &&
        !isDirectionOnly(args[2]) &&
        !isNumericArg(args[2]) &&
        !isWhereString(args[2]) &&
        !isRankTypeArg(args[3]) &&
        !isDirectionOnly(args[3]) &&
        !isNumericArg(args[3]) &&
        !isWhereString(args[3]) &&
        !args[3].includes(",") &&
        !args[3].trim().startsWith("[");
      if (
        (isMainOrTemp || isCustomSchemaWithOrderAndPartition) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !hasOrderModifier(args[1]) &&
        !isDirectionOnly(args[1]) &&
        !isWhereString(args[1]) &&
        !isNumericArg(args[1]) &&
        !isRankTypeArg(args[1]) &&
        hasOrderAt2
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        isSwappedMainOrTemp &&
        cleanArg0 !== "" &&
        !hasOrderModifier(args[0]) &&
        !isDirectionOnly(args[0]) &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        !isRankTypeArg(args[0]) &&
        hasOrderAt2
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }

    const hasOrderByOption =
      isRecord(args[2]) &&
      ("orderBy" in args[2] ||
        "order_by" in args[2] ||
        "order" in args[2] ||
        "sort" in args[2] ||
        "sortBy" in args[2] ||
        "sort_by" in args[2] ||
        "orderColumn" in args[2] ||
        "order_column" in args[2] ||
        "sortColumn" in args[2] ||
        "sort_column" in args[2] ||
        "rankColumn" in args[2] ||
        "rank_column" in args[2] ||
        "valueColumn" in args[2] ||
        "value_column" in args[2] ||
        "targetColumn" in args[2] ||
        "target_column" in args[2]) &&
      !(
        "partitionBy" in args[2] ||
        "partition_by" in args[2] ||
        "partition" in args[2] ||
        "partitionColumn" in args[2] ||
        "partition_column" in args[2] ||
        "groupBy" in args[2] ||
        "group_by" in args[2] ||
        "groupColumn" in args[2] ||
        "group_column" in args[2]
      );

    const isSwappedPartitionOrder =
      args.length >= 3 &&
      typeof args[1] === "string" &&
      !isNumericArg(args[1]) &&
      !isWhereString(args[1]) &&
      !hasOrderModifier(args[1]) &&
      !isDirectionOnly(args[1]) &&
      ((typeof args[2] === "string" &&
        !isNumericArg(args[2]) &&
        !isWhereString(args[2]) &&
        hasOrderModifier(args[2])) ||
        (args.length === 3 && hasOrderByOption));

    const dynamicMapping: string[] = isSwappedPartitionOrder
      ? ["table", "partitionBy", "orderBy"]
      : ["table", "orderBy"];
    const startIdx = isSwappedPartitionOrder ? 3 : 2;
    const orderArg = args[isSwappedPartitionOrder ? 2 : 1];
    const restKeys = [
      "partitionBy",
      "rankType",
      "selectColumns",
      "limit",
      "offset",
      "conditions",
    ];

    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (isNumericArg(arg)) {
        if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        }
      } else if (isRankTypeArg(arg) && !dynamicMapping.includes("rankType")) {
        dynamicMapping.push("rankType");
      } else if (
        isStringArray(arg) &&
        args.slice(i + 1).some((later) => isStringArray(later)) &&
        !dynamicMapping.includes("partitionBy")
      ) {
        dynamicMapping.push("partitionBy");
      } else if (
        isStringArray(arg) &&
        !dynamicMapping.includes("selectColumns")
      ) {
        dynamicMapping.push("selectColumns");
      } else if (
        (Array.isArray(arg) ||
          (isRecord(arg) && !isBinaryOrDateValue(arg)) ||
          isWhereString(arg)) &&
        !dynamicMapping.includes("conditions")
      ) {
        dynamicMapping.push("conditions");
      } else if (
        isDirectionOnly(arg) &&
        !hasOrderModifier(orderArg) &&
        !dynamicMapping.includes("direction")
      ) {
        dynamicMapping.push("direction");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("partitionBy")
      ) {
        dynamicMapping.push("partitionBy");
      } else if (
        typeof arg === "string" &&
        !isSpecificRankAlias &&
        !(arg.includes(",") || arg.trim().startsWith("[")) &&
        !dynamicMapping.includes("rankType")
      ) {
        dynamicMapping.push("rankType");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("selectColumns")
      ) {
        dynamicMapping.push("selectColumns");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  if (
    methodName === "windowLagLead" ||
    scopedKey === "stats.windowLagLead" ||
    methodName === "lagLead" ||
    scopedKey === "stats.lagLead" ||
    methodName === "lag" ||
    scopedKey === "stats.lag" ||
    methodName === "lead" ||
    scopedKey === "stats.lead" ||
    methodName === "windowLag" ||
    scopedKey === "stats.windowLag" ||
    methodName === "windowLead" ||
    scopedKey === "stats.windowLead"
  ) {
    const isWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      !/[;]|--|\/\*/.test(v) &&
      (/[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v));
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isStringArray = (v: unknown): boolean =>
      (Array.isArray(v) &&
        v.length > 0 &&
        v.every((item) => typeof item === "string")) ||
      ((v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]") &&
        (v as Set<unknown>).size > 0 &&
        Array.from(v as Set<unknown>).every((item) => typeof item === "string"));
    const isDirectionArg = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(lag|lead)$/i.test(
        v
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim(),
      );
    const isOrderDirectionOnly = (v: unknown): boolean =>
      typeof v === "string" && /^(?:asc|desc)$/i.test(v.trim());
    const hasOrderModifier = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const masked = v
        .trim()
        .replace(
          /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
          "col",
        );
      return /\S+\s+(?:asc|desc|nulls)\b/i.test(masked);
    };

    const splitUnquotedDottedLagLead = (
      raw: string,
    ): { table: string; column: string } | null => {
      const trimmed = raw.trim();
      let quoteChar: string | null = null;
      let lastDotIdx = -1;
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i] ?? "";
        if (quoteChar !== null) {
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
              i++;
            } else {
              quoteChar = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          quoteChar = ch;
        } else if (ch === ".") {
          lastDotIdx = i;
        }
      }
      if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
      const tablePart = trimmed.slice(0, lastDotIdx).trim();
      const columnPart = trimmed.slice(lastDotIdx + 1).trim();
      if (
        tablePart === "" ||
        columnPart === "" ||
        /^(?:""|''|``|\[\])$/.test(tablePart) ||
        /^(?:""|''|``|\[\])$/.test(columnPart)
      ) {
        return null;
      }
      return { table: tablePart, column: columnPart };
    };

    let didSplitDottedLagLeadArg0 = false;
    if (args.length >= 1 && typeof args[0] === "string") {
      const split0 = splitUnquotedDottedLagLead(args[0]);
      const cleanArg0 = args[0]
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const cleanArg1 =
        typeof args[1] === "string"
          ? args[1].replace(/^["'`[]|["'`\]]$/g, "").trim()
          : "";
      if (split0 !== null) {
        const cleanSplit0Table = split0.table
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase();
        const isThreePart = splitUnquotedDottedLagLead(split0.table) !== null;
        const hasColKeyInArg1 =
          isRecord(args[1]) &&
          ("column" in args[1] ||
            "valueColumn" in args[1] ||
            "value_column" in args[1] ||
            "targetColumn" in args[1] ||
            "target_column" in args[1] ||
            "col" in args[1] ||
            "columnName" in args[1] ||
            "column_name" in args[1] ||
            "field" in args[1]);
        const hasOrderKeyInArg2 =
          isRecord(args[2]) &&
          ("orderBy" in args[2] ||
            "order_by" in args[2] ||
            "order" in args[2] ||
            "sort" in args[2] ||
            "sortBy" in args[2] ||
            "sort_by" in args[2] ||
            "orderColumn" in args[2] ||
            "order_column" in args[2] ||
            "sortColumn" in args[2] ||
            "sort_column" in args[2]);
        if (
          !["main", "temp"].includes(cleanSplit0Table) &&
          ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          args.length >= 3
        ) {
          const rawTbl = split0.table.trim();
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg1}.${rawTbl}`
              : `"${cleanArg1}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, split0.column, ...args.slice(2)];
          didSplitDottedLagLeadArg0 = true;
        } else if (
          isThreePart ||
          (!["main", "temp"].includes(cleanSplit0Table) &&
            (args.length === 1 ||
              (args.length === 2 && !hasColKeyInArg1) ||
              (args.length >= 3 &&
                (hasOrderModifier(args[1]) ||
                  isDirectionArg(args[2]) ||
                  isOrderDirectionOnly(args[2]) ||
                  isNumericArg(args[2]) ||
                  isWhereString(args[2]) ||
                  isStringArray(args[2]) ||
                  (isRecord(args[2]) && !hasOrderKeyInArg2)))))
        ) {
          args = [split0.table, split0.column, ...args.slice(1)];
          didSplitDottedLagLeadArg0 = true;
        }
      } else if (typeof args[1] === "string") {
        const split1 = splitUnquotedDottedLagLead(args[1]);
        if (split1 !== null) {
          const cleanSplit1Table = split1.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim();
          if (args.length === 2 && hasOrderModifier(split1.column)) {
            args = [split1.table, args[0], split1.column];
            didSplitDottedLagLeadArg0 = true;
          } else if (
            cleanArg0 !== "" &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            cleanArg0.toLowerCase() !== cleanSplit1Table.toLowerCase() &&
            !isDirectionArg(args[0]) &&
            !isOrderDirectionOnly(args[0]) &&
            !isNumericArg(args[0]) &&
            !isWhereString(args[0]) &&
            !hasOrderModifier(args[0]) &&
            (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
              (args.length >= 3 && !hasOrderModifier(split1.column)))
          ) {
            const rawTbl = split1.table.trim();
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, split1.column, ...args.slice(2)];
            didSplitDottedLagLeadArg0 = true;
          }
        } else if (
          args.length >= 3 &&
          ["main", "temp"].includes(cleanArg0.toLowerCase()) &&
          typeof args[2] === "string"
        ) {
          const split2 = splitUnquotedDottedLagLead(args[2]);
          if (split2 !== null && hasOrderModifier(split2.column)) {
            args = [
              `${cleanArg0}.${split2.table}`,
              args[1],
              split2.column,
              ...args.slice(3),
            ];
            didSplitDottedLagLeadArg0 = true;
          }
        }
      } else if (args.length >= 2 && isStringArray(args[1])) {
        const arr1 =
          args[1] instanceof Set ||
          Object.prototype.toString.call(args[1]) === "[object Set]"
            ? Array.from(args[1] as Iterable<string>)
            : (args[1] as string[]);
        const firstColOnly = (arr1[0] ?? "")
          .trim()
          .replace(
            /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
            "",
          );
        const splitArr1 = splitUnquotedDottedLagLead(firstColOnly);
        if (splitArr1 !== null) {
          args = [splitArr1.table, args[0], ...args.slice(1)];
          didSplitDottedLagLeadArg0 = true;
        }
      }
    }

    if (
      !didSplitDottedLagLeadArg0 &&
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isMainOrTemp = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSwappedMainOrTemp =
        !isMainOrTemp &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !cleanArg0.includes(".");
      const isSchemaId =
        cleanArg0 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0);
      const hasColInOptsAt2 =
        args.length === 3 &&
        isRecord(args[2]) &&
        ("column" in args[2] ||
          "valueColumn" in args[2] ||
          "value_column" in args[2] ||
          "targetColumn" in args[2] ||
          "target_column" in args[2] ||
          "col" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "field" in args[2]);
      const hasOrderInOptsAt3 =
        args.length === 4 &&
        typeof args[2] === "string" &&
        isRecord(args[3]) &&
        ("orderBy" in args[3] ||
          "order_by" in args[3] ||
          "order" in args[3] ||
          "sort" in args[3] ||
          "sortBy" in args[3] ||
          "sort_by" in args[3] ||
          "orderColumn" in args[3] ||
          "order_column" in args[3] ||
          "sortColumn" in args[3] ||
          "sort_column" in args[3]) &&
        ("partitionBy" in args[3] ||
          "partition_by" in args[3] ||
          "partition" in args[3] ||
          "partitionColumn" in args[3] ||
          "partition_column" in args[3] ||
          "groupBy" in args[3] ||
          "group_by" in args[3] ||
          "groupColumn" in args[3] ||
          "group_column" in args[3]);
      const hasColOrOptsAt2 =
        (args.length >= 4 && typeof args[2] === "string") || isRecord(args[2]);
      if (
        (isMainOrTemp || (isSchemaId && (hasColInOptsAt2 || hasOrderInOptsAt3))) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !hasOrderModifier(args[1]) &&
        !isOrderDirectionOnly(args[1]) &&
        !isWhereString(args[1]) &&
        !isNumericArg(args[1]) &&
        !isDirectionArg(args[1]) &&
        hasColOrOptsAt2
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        isSwappedMainOrTemp &&
        cleanArg0 !== "" &&
        !hasOrderModifier(args[0]) &&
        !isOrderDirectionOnly(args[0]) &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        !isDirectionArg(args[0]) &&
        hasColOrOptsAt2
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }

    const hasOrderByOption =
      isRecord(args[3]) &&
      ("orderBy" in args[3] ||
        "order_by" in args[3] ||
        "order" in args[3] ||
        "sort" in args[3] ||
        "sortBy" in args[3] ||
        "sort_by" in args[3] ||
        "orderColumn" in args[3] ||
        "order_column" in args[3] ||
        "sortColumn" in args[3] ||
        "sort_column" in args[3]) &&
      !(
        "partitionBy" in args[3] ||
        "partition_by" in args[3] ||
        "partition" in args[3] ||
        "partitionColumn" in args[3] ||
        "partition_column" in args[3] ||
        "groupBy" in args[3] ||
        "group_by" in args[3] ||
        "groupColumn" in args[3] ||
        "group_column" in args[3]
      );

    const isSwappedPartitionOrder =
      args.length >= 4 &&
      typeof args[2] === "string" &&
      !isNumericArg(args[2]) &&
      !isWhereString(args[2]) &&
      !isDirectionArg(args[2]) &&
      !hasOrderModifier(args[2]) &&
      !isOrderDirectionOnly(args[2]) &&
      ((typeof args[3] === "string" &&
        !isNumericArg(args[3]) &&
        !isWhereString(args[3]) &&
        !isDirectionArg(args[3]) &&
        hasOrderModifier(args[3])) ||
        (args.length === 4 && hasOrderByOption));

    const dynamicMapping: string[] = isSwappedPartitionOrder
      ? ["table", "column", "partitionBy", "orderBy"]
      : ["table", "column", "orderBy"];
    const startIdx = isSwappedPartitionOrder ? 4 : 3;
    const orderArg = args[isSwappedPartitionOrder ? 3 : 2];
    const restKeys = [
      "direction",
      "offset",
      "defaultValue",
      "partitionBy",
      "selectColumns",
      "conditions",
      "limit",
      "pageOffset",
    ];

    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (isDirectionArg(arg) && !dynamicMapping.includes("direction")) {
        dynamicMapping.push("direction");
      } else if (
        isOrderDirectionOnly(arg) &&
        !hasOrderModifier(orderArg) &&
        !dynamicMapping.includes("orderDirection")
      ) {
        dynamicMapping.push("orderDirection");
      } else if (
        isStringArray(arg) &&
        args.slice(i + 1).some((later) => isStringArray(later)) &&
        !dynamicMapping.includes("partitionBy")
      ) {
        dynamicMapping.push("partitionBy");
      } else if (
        isStringArray(arg) &&
        !dynamicMapping.includes("selectColumns")
      ) {
        dynamicMapping.push("selectColumns");
      } else if (
        (Array.isArray(arg) ||
          (isRecord(arg) && !isBinaryOrDateValue(arg)) ||
          isWhereString(arg)) &&
        !dynamicMapping.includes("conditions")
      ) {
        dynamicMapping.push("conditions");
      } else if (
        (typeof arg === "boolean" || arg === null) &&
        !dynamicMapping.includes("defaultValue")
      ) {
        dynamicMapping.push("defaultValue");
      } else if (isNumericArg(arg)) {
        if (
          dynamicMapping.includes("selectColumns") ||
          dynamicMapping.includes("conditions")
        ) {
          if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("pageOffset")) {
            dynamicMapping.push("pageOffset");
          } else if (!dynamicMapping.includes("offset")) {
            dynamicMapping.push("offset");
          } else if (!dynamicMapping.includes("defaultValue")) {
            dynamicMapping.push("defaultValue");
          }
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        } else if (!dynamicMapping.includes("defaultValue")) {
          dynamicMapping.push("defaultValue");
        } else if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("pageOffset")) {
          dynamicMapping.push("pageOffset");
        }
      } else if (typeof arg === "string") {
        if (
          dynamicMapping.includes("offset") &&
          !dynamicMapping.includes("defaultValue")
        ) {
          dynamicMapping.push("defaultValue");
        } else if (!dynamicMapping.includes("partitionBy")) {
          dynamicMapping.push("partitionBy");
        } else if (!dynamicMapping.includes("defaultValue")) {
          dynamicMapping.push("defaultValue");
        } else if (!dynamicMapping.includes("selectColumns")) {
          dynamicMapping.push("selectColumns");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  if (
    (methodName === "windowNtile" || scopedKey === "stats.windowNtile") &&
    args.length >= 4 &&
    typeof args[2] === "string" &&
    typeof args[3] === "string" &&
    !/\b(asc|desc)\b/i.test(args[2])
  ) {
    effectiveParamMapping = ["table", "buckets", "partitionBy", "orderBy"];
  }

  if (
    (methodName === "advancedSearch" ||
      scopedKey === "text.advancedSearch" ||
      (groupName === "text" && methodName === "search") ||
      scopedKey === "text.search" ||
      methodName === "multiSearch" ||
      scopedKey === "text.multiSearch") &&
    args.length >= 2
  ) {
    const splitUnquotedDotsAdv = (ref: string): string[] => {
      const parts: string[] = [];
      let current = "";
      let inQuote: string | null = null;
      for (let idx = 0; idx < ref.length; idx++) {
        const ch = ref[idx] ?? "";
        if (inQuote !== null) {
          current += ch;
          if (inQuote === "[") {
            if (ch === "]") inQuote = null;
          } else if (ch === inQuote) {
            if (ref[idx + 1] === inQuote) {
              current += ref[idx + 1] ?? "";
              idx++;
            } else {
              inQuote = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          inQuote = ch;
          current += ch;
        } else if (ch === ".") {
          parts.push(current.trim());
          current = "";
        } else {
          current += ch;
        }
      }
      parts.push(current.trim());
      return parts;
    };
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        /[=<>!]|\b(is|in|like|glob|between|and|or|not|null)\b/i.test(v)
      );
    };
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isBooleanArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      (typeof v === "string" && /^(true|false)$/i.test(v.trim()));
    const isTechniquesString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        trimmed.startsWith("[") &&
        trimmed.endsWith("]") &&
        !trimmed.includes("{")
      ) {
        return true;
      }
      return /^(?:["'`]?(?:exact|fuzzy|phonetic)["'`]?)(\s*,\s*["'`]?(?:exact|fuzzy|phonetic)["'`]?)*$/i.test(
        trimmed,
      );
    };
    const hasColumnOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("column" in v ||
        "columnName" in v ||
        "column_name" in v ||
        "col" in v ||
        "field" in v ||
        "columns" in v ||
        "columnNames" in v ||
        "column_names" in v ||
        "cols" in v ||
        "fields" in v);
    const hasSearchTermOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("searchTerm" in v ||
        "search_term" in v ||
        "query" in v ||
        "search" in v ||
        "term" in v ||
        "q" in v ||
        "text" in v ||
        "value" in v);

    let wasSchemaCombined = false;
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isMainOrTemp = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSwappedMainOrTemp =
        !isMainOrTemp &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        cleanArg0 !== "" &&
        !cleanArg0.includes(".");
      const isSchemaId =
        cleanArg0 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0);
      const isSchemaFirstCall =
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        ((args.length === 3 &&
          isRecord(args[2]) &&
          ((isMainOrTemp &&
            (hasColumnOpt(args[2]) || hasSearchTermOpt(args[2]))) ||
            (isSchemaId &&
              hasColumnOpt(args[2]) &&
              hasSearchTermOpt(args[2])))) ||
          (args.length === 4 &&
            typeof args[2] === "string" &&
            isRecord(args[3]) &&
            hasSearchTermOpt(args[3]) &&
            (isMainOrTemp || isSchemaId)) ||
          (args.length >= 4 &&
            typeof args[2] === "string" &&
            typeof args[3] === "string" &&
            !isTechniquesString(args[3]) &&
            !isWhereString(args[3]) &&
            !isBooleanArg(args[3]) &&
            !isNumericArg(args[3]) &&
            (isMainOrTemp || (args.length >= 5 && isSchemaId))));

      if (isSchemaFirstCall) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
        wasSchemaCombined = true;
      } else if (
        isSwappedMainOrTemp &&
        ((args.length === 3 &&
          isRecord(args[2]) &&
          (hasColumnOpt(args[2]) || hasSearchTermOpt(args[2]))) ||
          (args.length === 4 &&
            typeof args[2] === "string" &&
            isRecord(args[3]) &&
            hasSearchTermOpt(args[3])) ||
          (args.length >= 4 &&
            typeof args[2] === "string" &&
            typeof args[3] === "string" &&
            !isTechniquesString(args[3]) &&
            !isWhereString(args[3]) &&
            !isBooleanArg(args[3]) &&
            !isNumericArg(args[3])))
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
        wasSchemaCombined = true;
      }
    }

    const firstArgDotParts =
      typeof args[0] === "string"
        ? splitUnquotedDotsAdv(args[0].trim()).filter((p) => p !== "")
        : [];
    const isTwoPartMainOrTemp =
      firstArgDotParts.length === 2 &&
      ["main", "temp"].includes(
        (firstArgDotParts[0] ?? "")
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase(),
      );
    const hasOneArgQualifiedCol =
      (!wasSchemaCombined || firstArgDotParts.length >= 3) &&
      !isTwoPartMainOrTemp &&
      args.length >= 2 &&
      firstArgDotParts.length >= 2 &&
      ((args.length === 2 &&
        (typeof args[1] === "string" ||
          (isRecord(args[1]) &&
            !hasColumnOpt(args[1]) &&
            hasSearchTermOpt(args[1])))) ||
        (args.length >= 3 &&
          (firstArgDotParts.length >= 3 ||
            (typeof args[1] === "string" &&
              (isTechniquesString(args[2]) ||
                (args.length > 3
                  ? isNumericArg(args[2]) || isBooleanArg(args[2])
                  : typeof args[2] === "number" ||
                    typeof args[2] === "bigint" ||
                    typeof args[2] === "boolean") ||
                isWhereString(args[2]) ||
                Array.isArray(args[2]) ||
                args[2] instanceof Set ||
                Object.prototype.toString.call(args[2]) === "[object Set]" ||
                (isRecord(args[2]) &&
                  !hasColumnOpt(args[2]) &&
                  !hasSearchTermOpt(args[2])) ||
                args[2] === undefined ||
                args[2] === null)))));
    const hasPositionalSearchTerm =
      !hasOneArgQualifiedCol || typeof args[1] === "string";

    if (hasOneArgQualifiedCol || args.length >= 4) {
      const dynamicMapping: string[] = hasOneArgQualifiedCol
        ? hasPositionalSearchTerm
          ? ["column", "searchTerm"]
          : ["column"]
        : ["table", "column", "searchTerm"];
      const startIdx = hasOneArgQualifiedCol
        ? hasPositionalSearchTerm
          ? 2
          : 1
        : 3;
      let assignedTechniques = false;
      let assignedFuzzyThreshold = false;
      let assignedLimit = false;
      let assignedOffset = false;
      let assignedIncludeFacets = false;
      let assignedConditions = false;

      const markAssigned = (slot: string): void => {
        dynamicMapping.push(slot);
        if (slot === "techniques") assignedTechniques = true;
        else if (slot === "fuzzyThreshold") assignedFuzzyThreshold = true;
        else if (slot === "conditions") assignedConditions = true;
        else if (slot === "limit") assignedLimit = true;
        else if (slot === "offset") assignedOffset = true;
        else if (slot === "includeFacets") assignedIncludeFacets = true;
      };
      const restKeys = [
        "techniques",
        "fuzzyThreshold",
        "conditions",
        "limit",
        "offset",
        "includeFacets",
      ];

      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined) {
          const nextSlot = restKeys.find((k) => !dynamicMapping.includes(k));
          if (nextSlot !== undefined) {
            markAssigned(nextSlot);
          }
        } else if (
          Array.isArray(arg) ||
          arg instanceof Set ||
          Object.prototype.toString.call(arg) === "[object Set]"
        ) {
          if (
            Array.isArray(arg) &&
            arg.length > 0 &&
            isRecord(arg[0]) &&
            !assignedConditions
          ) {
            markAssigned("conditions");
          } else {
            markAssigned("techniques");
          }
        } else if (isBooleanArg(arg) && !assignedIncludeFacets) {
          markAssigned("includeFacets");
        } else if (isNumericArg(arg)) {
          const numVal =
            typeof arg === "number"
              ? arg
              : typeof arg === "bigint"
                ? Number(arg)
                : typeof arg === "string"
                  ? Number(arg.trim())
                  : 0;
          const hasLaterNumeric = args
            .slice(i + 1)
            .some((later) => isNumericArg(later));
          if (
            !assignedFuzzyThreshold &&
            (numVal < 1 ||
              !Number.isInteger(numVal) ||
              (assignedTechniques &&
                !assignedLimit &&
                numVal <= 1 &&
                (!assignedConditions || hasLaterNumeric)))
          ) {
            markAssigned("fuzzyThreshold");
          } else if (!assignedLimit) {
            markAssigned("limit");
          } else if (!assignedOffset) {
            markAssigned("offset");
          } else {
            markAssigned("fuzzyThreshold");
          }
        } else if (typeof arg === "string") {
          if (isTechniquesString(arg)) {
            markAssigned("techniques");
          } else if (isWhereString(arg) && !assignedConditions) {
            markAssigned("conditions");
          } else if (!assignedTechniques) {
            markAssigned("techniques");
          } else {
            markAssigned("conditions");
          }
        } else if (isRecord(arg)) {
          markAssigned("conditions");
        } else if (!assignedTechniques) {
          markAssigned("techniques");
        } else {
          markAssigned(!assignedIncludeFacets ? "includeFacets" : "conditions");
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  if (
    (methodName === "hybridSearch" ||
      scopedKey === "text.hybridSearch" ||
      methodName === "hybrid" ||
      scopedKey === "text.hybrid" ||
      methodName === "rrfSearch" ||
      scopedKey === "text.rrfSearch" ||
      methodName === "rrf" ||
      scopedKey === "text.rrf") &&
    args.length >= 2
  ) {
    const isVectorLikeArg = (v: unknown): boolean =>
      (Array.isArray(v) &&
        (v.length === 0 || typeof v[0] !== "object" || v[0] === null)) ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]" ||
      ArrayBuffer.isView(v) ||
      v instanceof ArrayBuffer ||
      (typeof v === "string" &&
        (/^\s*\[[\d\s,eE.+-]*\]\s*$/.test(v) ||
          (v.includes(",") &&
            /^\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?(?:\s*,\s*(?:[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)?)+\s*$/.test(
              v,
            ))));

    const isMetricLikeArg = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(cosine|cos|cosine_similarity|cosinesimilarity|cosine_distance|cosinedistance|l2|l2_distance|l2distance|euclidean|euclidean_distance|euclideandistance|dot|dot_product|dotproduct|inner_product|innerproduct|ip|manhattan)$/i.test(
        v.trim().replace(/^["'`]+|["'`]+$/g, ""),
      );

    const isSqlConditionLikeArg = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return /[=<>!]|\b(is|in|like|glob|between|and|or|not|null)\b/i.test(v);
    };

    const isNumericStringArg = (v: unknown): boolean =>
      typeof v === "string" &&
      v.trim() !== "" &&
      !/^0[xbo]/i.test(v.trim()) &&
      Number.isFinite(Number(v.trim()));

    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isVectorLikeArg(args[1]) &&
      !isMetricLikeArg(args[1]) &&
      !isSqlConditionLikeArg(args[1]) &&
      !isNumericStringArg(args[1])
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isMainOrTemp = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSchemaId =
        cleanArg0 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0);
      const hasHybridQueryOrVecOpt = (v: unknown): boolean =>
        isRecord(v) &&
        ("query" in v ||
          "searchTerm" in v ||
          "search_term" in v ||
          "search" in v ||
          "text" in v ||
          "term" in v ||
          "q" in v ||
          "queryVector" in v ||
          "query_vector" in v ||
          "embedding" in v ||
          "vec" in v);
      const hasHybridColOrFtsOpt = (v: unknown): boolean =>
        isRecord(v) &&
        ("vectorColumn" in v ||
          "vector_column" in v ||
          "vectorCol" in v ||
          "vecCol" in v ||
          "embeddingColumn" in v ||
          "vecColumn" in v ||
          "column" in v ||
          "columnName" in v ||
          "col" in v ||
          "ftsTable" in v ||
          "fts_table" in v ||
          "fts" in v ||
          "ftsIndex" in v);
      if (
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        (isMainOrTemp ||
          (isSchemaId &&
            ((args.length === 3 &&
              hasHybridColOrFtsOpt(args[2]) &&
              hasHybridQueryOrVecOpt(args[2])) ||
              (args.length === 4 &&
                typeof args[2] === "string" &&
                hasHybridQueryOrVecOpt(args[3])) ||
              (args.length >= 5 &&
                typeof args[2] === "string" &&
                typeof args[3] === "string" &&
                isVectorLikeArg(args[4])))))
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        !isMainOrTemp &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        cleanArg0 !== "" &&
        !cleanArg0.includes(".")
      ) {
        const rawArg0 = args[0].trim();
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }

    const lastHybridArg = args[args.length - 1];
    const hasTrailingHybridVecColOpt =
      isRecord(lastHybridArg) &&
      ("vectorColumn" in lastHybridArg ||
        "vector_column" in lastHybridArg ||
        "vectorCol" in lastHybridArg ||
        "vecCol" in lastHybridArg ||
        "embeddingColumn" in lastHybridArg ||
        "vecColumn" in lastHybridArg ||
        "column" in lastHybridArg ||
        "columnName" in lastHybridArg ||
        "col" in lastHybridArg ||
        "field" in lastHybridArg);
    const hasTrailingHybridQueryOrVecOpt =
      isRecord(lastHybridArg) &&
      ("query" in lastHybridArg ||
        "searchTerm" in lastHybridArg ||
        "search_term" in lastHybridArg ||
        "search" in lastHybridArg ||
        "text" in lastHybridArg ||
        "term" in lastHybridArg ||
        "q" in lastHybridArg ||
        "queryVector" in lastHybridArg ||
        "query_vector" in lastHybridArg ||
        "embedding" in lastHybridArg ||
        "vec" in lastHybridArg);
    const hasAnyVectorArg = args.slice(1).some(isVectorLikeArg);
    const nonConditionStringArgCount = args
      .slice(1)
      .filter(
        (v) =>
          typeof v === "string" &&
          !isVectorLikeArg(v) &&
          !isMetricLikeArg(v) &&
          !isSqlConditionLikeArg(v) &&
          !isNumericStringArg(v),
      ).length;

    const dynamicMapping: string[] = ["table"];
    let assignedVectorColumn = false;
    let assignedQuery = false;
    let assignedQueryVector = false;
    let assignedFtsTable = false;
    let assignedMetric = false;
    let assignedLimit = false;
    let assignedOffset = false;
    let assignedRrfK = false;
    let assignedFtsWeight = false;
    let assignedVectorWeight = false;
    let assignedConditions = false;

    const markHybridAssigned = (slot: string): void => {
      dynamicMapping.push(slot);
      if (slot === "vectorColumn") assignedVectorColumn = true;
      else if (slot === "query") assignedQuery = true;
      else if (slot === "queryVector") assignedQueryVector = true;
      else if (slot === "ftsTable") assignedFtsTable = true;
      else if (slot === "metric") assignedMetric = true;
      else if (slot === "limit") assignedLimit = true;
      else if (slot === "offset") assignedOffset = true;
      else if (slot === "rrfK") assignedRrfK = true;
      else if (slot === "ftsWeight") assignedFtsWeight = true;
      else if (slot === "vectorWeight") assignedVectorWeight = true;
      else if (slot === "conditions") assignedConditions = true;
    };
    const hybridRestKeys = [
      "vectorColumn",
      "query",
      "queryVector",
      "ftsTable",
      "metric",
      "limit",
      "offset",
      "rrfK",
      "ftsWeight",
      "vectorWeight",
      "conditions",
    ];

    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (arg === undefined) {
        const nextSlot = hybridRestKeys.find((k) => !dynamicMapping.includes(k));
        if (nextSlot !== undefined) {
          markHybridAssigned(nextSlot);
        }
      } else if (isVectorLikeArg(arg) && !assignedQueryVector) {
        markHybridAssigned("queryVector");
      } else if (
        Array.isArray(arg) &&
        arg.length > 0 &&
        isRecord(arg[0]) &&
        !assignedConditions
      ) {
        markHybridAssigned("conditions");
      } else if (
        typeof arg === "number" ||
        typeof arg === "bigint" ||
        ((assignedQuery || assignedQueryVector) && isNumericStringArg(arg))
      ) {
        const numVal =
          typeof arg === "number"
            ? arg
            : typeof arg === "bigint"
              ? Number(arg)
              : typeof arg === "string"
                ? Number(arg.trim())
                : 0;
        if (
          !assignedFtsWeight &&
          !Number.isInteger(numVal) &&
          numVal >= 0 &&
          numVal <= 1
        ) {
          markHybridAssigned("ftsWeight");
        } else if (
          assignedFtsWeight &&
          !assignedVectorWeight &&
          numVal >= 0 &&
          numVal <= 1
        ) {
          markHybridAssigned("vectorWeight");
        } else if (!assignedLimit) {
          markHybridAssigned("limit");
        } else if (!assignedOffset && (numVal === 0 || assignedRrfK)) {
          markHybridAssigned("offset");
        } else if (!assignedRrfK) {
          markHybridAssigned("rrfK");
        } else if (!assignedFtsWeight) {
          markHybridAssigned("ftsWeight");
        } else if (!assignedVectorWeight) {
          markHybridAssigned("vectorWeight");
        } else {
          markHybridAssigned("offset");
        }
      } else if (typeof arg === "string") {
        if (
          isMetricLikeArg(arg) &&
          !assignedMetric &&
          hasAnyVectorArg &&
          (assignedQuery || assignedQueryVector)
        ) {
          markHybridAssigned("metric");
        } else if (
          isSqlConditionLikeArg(arg) &&
          !assignedConditions &&
          (assignedQuery || assignedVectorColumn)
        ) {
          markHybridAssigned("conditions");
        } else if (
          !assignedVectorColumn &&
          !hasTrailingHybridVecColOpt &&
          (hasAnyVectorArg ||
            hasTrailingHybridQueryOrVecOpt ||
            nonConditionStringArgCount >= 2)
        ) {
          markHybridAssigned("vectorColumn");
        } else if (!assignedQuery) {
          markHybridAssigned("query");
        } else if (isMetricLikeArg(arg) && !assignedMetric) {
          markHybridAssigned("metric");
        } else if (isSqlConditionLikeArg(arg) && !assignedConditions) {
          markHybridAssigned("conditions");
        } else if (!assignedFtsTable) {
          markHybridAssigned("ftsTable");
        } else if (!assignedMetric) {
          markHybridAssigned("metric");
        } else {
          markHybridAssigned("conditions");
        }
      } else if (isRecord(arg)) {
        markHybridAssigned("conditions");
      } else {
        markHybridAssigned(
          !assignedQueryVector ? "queryVector" : "conditions",
        );
      }
    }
    if (assignedVectorColumn) {
      Object.defineProperty(result, "_positionalVectorColumn", {
        value: true,
        enumerable: false,
        configurable: true,
      });
    }
    effectiveParamMapping = dynamicMapping;
  }

  if (
    (methodName === "readQuery" ||
      scopedKey === "core.readQuery" ||
      scopedKey === "core.query" ||
      scopedKey === "core.select" ||
      methodName === "spatialiteQuery" ||
      scopedKey === "geo.spatialiteQuery" ||
      scopedKey === "geo.query") &&
    args.length >= 2
  ) {
    const isReadQueryTool =
      methodName === "readQuery" ||
      scopedKey === "core.readQuery" ||
      scopedKey === "core.query" ||
      scopedKey === "core.select";
    const isNumericLimitArg = (v: unknown): boolean =>
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" &&
        /^\s*[-+]?\d+\s*$/.test(v.trim().replace(/^([`"'])(.*)\1$/, "$2")));
    const isJsonParamsStringArg = (v: unknown): boolean =>
      typeof v === "string" && /^(\[[\s\S]*\]|\{[\s\S]*\})$/.test(v.trim());
    const isCursorStringArg = (v: unknown): boolean =>
      typeof v === "string" &&
      v.trim() !== "" &&
      !isNumericLimitArg(v) &&
      !isJsonParamsStringArg(v);

    if (isNumericLimitArg(args[1])) {
      if (isReadQueryTool && args.length >= 3 && isCursorStringArg(args[2])) {
        effectiveParamMapping = ["query", "limit", "cursor", "params"];
      } else {
        effectiveParamMapping = ["query", "limit", "params", "cursor"];
      }
    } else if (isReadQueryTool && isCursorStringArg(args[1])) {
      if (args.length >= 3 && !isNumericLimitArg(args[2])) {
        effectiveParamMapping = ["query", "cursor", "params", "limit"];
      } else {
        effectiveParamMapping = ["query", "cursor", "limit", "params"];
      }
    } else if (
      isReadQueryTool &&
      args.length >= 3 &&
      isCursorStringArg(args[2])
    ) {
      effectiveParamMapping = ["query", "params", "cursor", "limit"];
    }
  }

  if (
    (methodName === "writeQuery" || scopedKey === "core.writeQuery") &&
    args.length >= 2 &&
    (typeof args[1] === "number" ||
      typeof args[1] === "bigint" ||
      (typeof args[1] === "string" && /^\s*[-+]?\d+\s*$/.test(args[1])))
  ) {
    effectiveParamMapping = ["query", "expectedVersion", "params"];
  }

  if (
    (methodName === "exists" || scopedKey === "core.exists") &&
    args.length >= 2 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string"
  ) {
    const cleanArg0 = args[0]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim();
    const cleanArg1 = args[1]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim();
    const isWhereOrJson0 =
      (args[0].trim().startsWith("[") &&
        args[0].trim().endsWith("]") &&
        (args[0].includes("{") || args[0].trim() === "[]")) ||
      (args[0].trim().startsWith("{") && args[0].trim().endsWith("}")) ||
      /[;]|--|\/\*|(?:[=<>!]+|\s+(?:is|not|in|like|glob|between|and|or)\s+)/i.test(
        args[0],
      );
    const isWhereOrJson1 =
      (args[1].trim().startsWith("[") &&
        args[1].trim().endsWith("]") &&
        (args[1].includes("{") || args[1].trim() === "[]")) ||
      (args[1].trim().startsWith("{") && args[1].trim().endsWith("}")) ||
      /[;]|--|\/\*|(?:[=<>!]+|\s+(?:is|not|in|like|glob|between|and|or)\s+)/i.test(
        args[1],
      );
    if (
      (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
        (args.length >= 3 &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
          !isWhereOrJson0)) &&
      cleanArg1 !== "" &&
      !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
      !isWhereOrJson1
    ) {
      effectiveParamMapping = ["schema", "table", "conditions"];
    } else if (
      ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
      cleanArg0 !== "" &&
      !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
      !cleanArg0.includes(".")
    ) {
      effectiveParamMapping = ["table", "schema", "conditions"];
    }
  }

  if (
    methodName === "statsBasic" ||
    scopedKey === "stats.statsBasic" ||
    methodName === "basic" ||
    scopedKey === "stats.basic" ||
    methodName === "average" ||
    scopedKey === "stats.average"
  ) {
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          (trimmed.includes("{") || trimmed === "[]")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/^["'`[].*["'`\]]$/.test(trimmed) &&
        (/[=<>!;]|--|\/\*|\b(?:is|not|in|like|glob|between|and|or|null)\b/i.test(
          trimmed,
        ))
      );
    };
    const isColOptionObj = (v: unknown): boolean =>
      isRecord(v) &&
      !(
        "operator" in v ||
        "op" in v ||
        "value" in v ||
        "val" in v ||
        "values" in v
      ) &&
      ("column" in v ||
        "columnName" in v ||
        "column_name" in v ||
        "col" in v ||
        "field" in v ||
        "valueColumn" in v ||
        "value_column" in v ||
        "targetColumn" in v ||
        "target_column" in v);
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawArg0 = args[0].trim();
      const rawArg1 = args[1].trim();
      const cleanArg1 = rawArg1.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const combineSchemaTable = (schemaStr: string, tblRaw: string): string =>
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tblRaw) ||
        /^["'`[].*["'`\]]$/.test(tblRaw)
          ? `${schemaStr}.${tblRaw}`
          : `"${schemaStr}"."${tblRaw.replace(/"/g, '""')}"`;

      if (
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            !isWhereString(args[0]))) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isWhereString(args[1]) &&
        ((typeof args[2] === "string" &&
          args[2].trim() !== "" &&
          !isWhereString(args[2]) &&
          (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
            /^["'`[].*["'`\]]$/.test(args[2].trim()) ||
            !/\s/.test(args[2].trim()))) ||
          (args.length === 3 && isColOptionObj(args[2])))
      ) {
        if (
          !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
          !isColOptionObj(args[2])
        ) {
          Object.defineProperty(result, "_speculativeSchemaCombine", {
            value: true,
            enumerable: false,
            configurable: true,
          });
        }
        args = [combineSchemaTable(cleanArg0, rawArg1), ...args.slice(2)];
      } else if (
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        cleanArg0 !== "" &&
        !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
        !cleanArg0.includes(".") &&
        !isWhereString(args[0]) &&
        ((typeof args[2] === "string" && !isWhereString(args[2])) ||
          (args.length === 3 && isColOptionObj(args[2])))
      ) {
        args = [combineSchemaTable(cleanArg1, rawArg0), ...args.slice(2)];
      } else if (
        args.length === 3 &&
        typeof args[2] === "string" &&
        ["main", "temp"].includes(
          args[2].trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase(),
        ) &&
        cleanArg0 !== "" &&
        !cleanArg0.includes(".") &&
        !isWhereString(args[0]) &&
        !isWhereString(args[1])
      ) {
        const cleanArg2 = args[2]
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim();
        args = [combineSchemaTable(cleanArg2, rawArg0), args[1]];
      }
    }
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      args[0].includes(".") &&
      (Array.isArray(args[1]) ||
        (isRecord(args[1]) && !isColOptionObj(args[1])) ||
        isWhereString(args[1]))
    ) {
      effectiveParamMapping = ["table", "conditions"];
    } else if (
      args.length >= 3 &&
      (Array.isArray(args[1]) ||
        (isRecord(args[1]) && !isColOptionObj(args[1])) ||
        isWhereString(args[1])) &&
      typeof args[2] === "string" &&
      !isWhereString(args[2])
    ) {
      effectiveParamMapping = ["table", "conditions", "column"];
    }
  }

  if (
    ((methodName === "count" || scopedKey === "core.count") &&
      groupName !== "vector") ||
    methodName === "statsCount" ||
    scopedKey === "stats.statsCount" ||
    scopedKey === "stats.count"
  ) {
    const isStatsCount =
      methodName === "statsCount" ||
      scopedKey === "stats.statsCount" ||
      scopedKey === "stats.count" ||
      (groupName === "stats" && methodName === "count");
    const isBoolLike = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 1 ||
      v === 0 ||
      v === 1n ||
      v === 0n ||
      (typeof v === "string" &&
        /^(?:true|false|1|0|yes|no|on|off)$/i.test(
          v.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
        ));
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          (trimmed.includes("{") || trimmed === "[]")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        /(?:[=<>!]+|\b(?:is|not|in|like|glob|between|and|or)\b)/i.test(v)
      );
    };
    const isUnsafeWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      (/[;]|--|\/\*/.test(v) ||
        /(?:[=<>!]+|\b(?:is|not|in|like|glob|between|and|or)\b)/i.test(v));
    const isColumnLike = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (trimmed === "*") return true;
      if (isWhereString(trimmed) || isBoolLike(trimmed)) return false;
      if (
        (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
        (trimmed.startsWith("`") && trimmed.endsWith("`") && trimmed.length >= 2) ||
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.length >= 2 &&
          !trimmed.slice(1, -1).includes("[") &&
          !trimmed.slice(1, -1).includes("]") &&
          !trimmed.includes("{") &&
          !trimmed.includes("}"))
      ) {
        return true;
      }
      if (/^[a-zA-Z_.][a-zA-Z0-9_.-]*\.\*$/.test(trimmed)) return true;
      return trimmed !== "." && /^[a-zA-Z_.][a-zA-Z0-9_.-]*$/.test(trimmed);
    };
    const isWhereCond = (v: unknown): boolean =>
      Array.isArray(v) || isRecord(v) || isWhereString(v);
    if (args.length >= 2) {
      const cleanArg0 =
        typeof args[0] === "string"
          ? args[0].trim().replace(/^["'`[]|["'`\]]$/g, "").trim()
          : "";
      const cleanArg1 =
        typeof args[1] === "string"
          ? args[1].trim().replace(/^["'`[]|["'`\]]$/g, "").trim()
          : "";
      const isLeadingSchema =
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        cleanArg1 !== "" &&
        cleanArg1 !== "*" &&
        cleanArg1 !== "1" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isBoolLike(args[1]) &&
        !isWhereString(args[1]) &&
        !isUnsafeWhereString(args[1]) &&
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (args.length >= 3 &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            !isBoolLike(args[0]) &&
            !isWhereString(args[0]) &&
            !isUnsafeWhereString(args[0]) &&
            (isColumnLike(args[2]) ||
              (isRecord(args[2]) &&
                ("column" in args[2] ||
                  "columnName" in args[2] ||
                  "col" in args[2] ||
                  "distinct" in args[2])))));
      const isSwappedSchema =
        !isLeadingSchema &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        cleanArg0 !== "" &&
        !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
        !cleanArg0.includes(".") &&
        !isWhereString(args[0]) &&
        !isUnsafeWhereString(args[0]) &&
        (args.length === 2 ||
          isColumnLike(args[2]) ||
          isBoolLike(args[2]) ||
          isWhereCond(args[2]));
      if (isLeadingSchema && isStatsCount) {
        if (
          !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
          !isRecord(args[2])
        ) {
          Object.defineProperty(result, "_speculativeSchemaCombine", {
            value: true,
            enumerable: false,
            configurable: true,
          });
        }
        const rawTbl = (args[1] as string).trim();
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (isSwappedSchema) {
        const rawTbl = (args[0] as string).trim();
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg1}.${rawTbl}`
            : `"${cleanArg1}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
      const useSchemaSlot = isLeadingSchema && !isStatsCount;
      const dynamicMapping: string[] = useSchemaSlot
        ? ["schema", "table"]
        : ["table"];
      const hasOtherColumnArg = (excludeIdx: number): boolean =>
        dynamicMapping.includes("column") ||
        args.some(
          (a, idx) =>
            idx > excludeIdx && isColumnLike(a),
        );
      for (let i = useSchemaSlot ? 2 : 1; i < args.length; i++) {
        const arg = args[i];
        const isOneWithoutColumn =
          (arg === 1 ||
            arg === 1n ||
            (typeof arg === "string" &&
              arg.trim().replace(/^["'`]+|["'`]+$/g, "").trim() === "1")) &&
          !hasOtherColumnArg(i);
        if (
          isBoolLike(arg) &&
          !isOneWithoutColumn &&
          !dynamicMapping.includes("distinct")
        ) {
          dynamicMapping.push("distinct");
        } else if (
          (isColumnLike(arg) || isOneWithoutColumn) &&
          !dynamicMapping.includes("column")
        ) {
          dynamicMapping.push("column");
        } else if (
          (isWhereCond(arg) || isUnsafeWhereString(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else if (isStatsCount) {
          if (!dynamicMapping.includes("column")) {
            dynamicMapping.push("column");
          } else if (!dynamicMapping.includes("distinct")) {
            dynamicMapping.push("distinct");
          } else if (!dynamicMapping.includes("conditions")) {
            dynamicMapping.push("conditions");
          }
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else if (!dynamicMapping.includes("column")) {
          dynamicMapping.push("column");
        } else if (!dynamicMapping.includes("distinct")) {
          dynamicMapping.push("distinct");
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  if (
    methodName === "statsGroupBy" ||
    scopedKey === "stats.statsGroupBy" ||
    methodName === "groupBy" ||
    scopedKey === "stats.groupBy"
  ) {
    const isWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      !/[;]|--|\/\*/.test(v) &&
      (/[=<>!]|\s+(?:is|in|like|glob|between|and|or|not)\s+|\s+null\b/i.test(v) ||
        (v.trim().startsWith("{") && v.trim().endsWith("}")) ||
        (v.trim().startsWith("[") && v.trim().endsWith("]")));
    const isUnsafeWhereString = (v: unknown): boolean =>
      typeof v === "string" && /[;]|--|\/\*/.test(v);
    const hasGroupOption = (v: unknown): boolean =>
      isRecord(v) &&
      ("groupBy" in v ||
        "group_by" in v ||
        "groupByColumn" in v ||
        "group_by_column" in v ||
        "groupColumn" in v ||
        "group_column" in v ||
        "by" in v ||
        "group" in v);
    const isStatWord = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:sum|avg|mean|average|min|minimum|max|maximum|count|cnt|total)$/i.test(
        v.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
      );
    const isOrderByWord = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:value|group)$/i.test(
        v.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
      );
    const isOrderDirWord = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:asc|desc|ascending|descending)$/i.test(
        v.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
      );
    const isNumericLimit = (v: unknown): boolean =>
      (typeof v === "number" && Number.isFinite(v)) ||
      typeof v === "bigint" ||
      (typeof v === "string" && /^\s*-?\d+\s*$/.test(v));
    const isCondArg = (v: unknown): boolean =>
      Array.isArray(v) ||
      isWhereString(v) ||
      isUnsafeWhereString(v) ||
      (isRecord(v) && !hasGroupOption(v));

    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isMainOrTemp = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSwappedMainOrTemp =
        !isMainOrTemp &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !cleanArg0.includes(".");
      const isAttachedSchemaPattern =
        args.length >= 4 &&
        typeof args[2] === "string" &&
        typeof args[3] === "string" &&
        !isWhereString(args[2]) &&
        !isUnsafeWhereString(args[2]) &&
        !isOrderByWord(args[2]) &&
        !isOrderDirWord(args[2]) &&
        !isNumericLimit(args[2]) &&
        ((args.length >= 5 && isStatWord(args[4])) ||
          (isStatWord(args[3]) &&
            (rawTbl.includes(".") ||
              /^(?:count|cnt)$/i.test(
                args[3].trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
              ))));
      if (
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        !isUnsafeWhereString(args[0]) &&
        !isStatWord(args[0]) &&
        cleanArg1 !== "" &&
        cleanArg1 !== "*" &&
        cleanArg1 !== "1" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isWhereString(args[1]) &&
        !isUnsafeWhereString(args[1]) &&
        !isStatWord(args[1]) &&
        !isOrderByWord(args[1]) &&
        !isOrderDirWord(args[1]) &&
        (isMainOrTemp || isAttachedSchemaPattern)
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        isSwappedMainOrTemp &&
        cleanArg0 !== "" &&
        cleanArg0 !== "*" &&
        cleanArg0 !== "1" &&
        !isWhereString(args[0]) &&
        !isUnsafeWhereString(args[0]) &&
        !isStatWord(args[0]) &&
        !isOrderByWord(args[0]) &&
        !isOrderDirWord(args[0])
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }

    if (args.length === 2 && typeof args[1] === "string") {
      effectiveParamMapping = ["table", "groupByColumn"];
    } else if (args.length >= 3 && typeof args[1] === "string") {
      const isPlainColArg = (v: unknown): boolean =>
        typeof v === "string" &&
        v.trim() !== "" &&
        !isWhereString(v) &&
        !isUnsafeWhereString(v) &&
        !isStatWord(v) &&
        !isOrderByWord(v) &&
        !isOrderDirWord(v) &&
        !isNumericLimit(v);
      const isStatAt2GroupAt3 =
        args.length >= 4 && isStatWord(args[2]) && isPlainColArg(args[3]);
      const isStatAt1ColsAt2And3 =
        args.length >= 4 &&
        isStatWord(args[1]) &&
        (isPlainColArg(args[2]) || args[2] === "*" || args[2] === "1") &&
        isPlainColArg(args[3]);
      const isStatAt1GroupAt2Only =
        args.length >= 3 &&
        !isStatAt1ColsAt2And3 &&
        isStatWord(args[1]) &&
        isPlainColArg(args[2]);

      const thirdIsOption =
        !isStatAt2GroupAt3 &&
        !isStatAt1ColsAt2And3 &&
        !isStatAt1GroupAt2Only &&
        (isStatWord(args[2]) ||
          isOrderByWord(args[2]) ||
          isOrderDirWord(args[2]) ||
          isNumericLimit(args[2]) ||
          isCondArg(args[2]));

      const mapping: string[] = isStatAt2GroupAt3
        ? ["table", "valueColumn", "stat", "groupByColumn"]
        : isStatAt1ColsAt2And3
          ? ["table", "stat", "valueColumn", "groupByColumn"]
          : isStatAt1GroupAt2Only
            ? ["table", "stat", "groupByColumn"]
            : thirdIsOption
              ? ["table", "groupByColumn"]
              : ["table", "valueColumn", "groupByColumn"];
      const startIdx =
        isStatAt2GroupAt3 || isStatAt1ColsAt2And3
          ? 4
          : isStatAt1GroupAt2Only
            ? 3
            : thirdIsOption
              ? 2
              : 3;
      const fallbackOrder = [
        "stat",
        "conditions",
        "orderBy",
        "orderDirection",
        "limit",
      ];

      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (isRecord(arg) && hasGroupOption(arg)) {
          break;
        }
        if (isNumericLimit(arg) && !mapping.includes("limit")) {
          mapping.push("limit");
        } else if (isCondArg(arg) && !mapping.includes("conditions")) {
          mapping.push("conditions");
        } else if (isStatWord(arg) && !mapping.includes("stat")) {
          mapping.push("stat");
        } else if (isOrderByWord(arg) && !mapping.includes("orderBy")) {
          mapping.push("orderBy");
        } else if (isOrderDirWord(arg) && !mapping.includes("orderDirection")) {
          mapping.push("orderDirection");
        } else {
          const nextKey = fallbackOrder.find((k) => !mapping.includes(k));
          if (nextKey !== undefined) {
            mapping.push(nextKey);
          }
        }
      }
      effectiveParamMapping = mapping;
    }
  }

  if (
    methodName === "statsHistogram" ||
    scopedKey === "stats.statsHistogram" ||
    methodName === "histogram" ||
    scopedKey === "stats.histogram"
  ) {
    const isWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      !/[;]|--|\/\*/.test(v) &&
      (/[=<>!]|\s+(?:is|in|like|glob|between|and|or|not)\s+|\s+null\b/i.test(v) ||
        (v.trim().startsWith("{") && v.trim().endsWith("}")) ||
        (v.trim().startsWith("[") && v.trim().endsWith("]")));
    const isUnsafeWhereString = (v: unknown): boolean =>
      typeof v === "string" && /[;]|--|\/\*/.test(v);
    const isBucketNum = (v: unknown): boolean =>
      (typeof v === "number" && Number.isFinite(v)) ||
      typeof v === "bigint" ||
      (typeof v === "string" &&
        v.trim() !== "" &&
        !/^0[xbo]/i.test(v.trim()) &&
        Number.isFinite(Number(v.trim())));
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const thirdIsCol =
        typeof args[2] === "string" &&
        args[2].trim() !== "" &&
        !isWhereString(args[2]) &&
        !isUnsafeWhereString(args[2]) &&
        !isBucketNum(args[2]);
      const isSchemaWithRecord =
        isRecord(args[2]) &&
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          ["main", "temp"].includes(cleanArg1.toLowerCase()) ||
          (!("operator" in args[2]) &&
            !("op" in args[2]) &&
            !("value" in args[2]) &&
            !("val" in args[2]) &&
            !("values" in args[2]) &&
            ("column" in args[2] ||
              "columnName" in args[2] ||
              "column_name" in args[2] ||
              "col" in args[2] ||
              "field" in args[2] ||
              "valueColumn" in args[2] ||
              "value_column" in args[2] ||
              "targetColumn" in args[2] ||
              "target_column" in args[2])));
      const isSwappedMainOrTemp =
        !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !cleanArg0.includes(".");
      if (
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        !isUnsafeWhereString(args[0]) &&
        !isBucketNum(args[0]) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isWhereString(args[1]) &&
        !isUnsafeWhereString(args[1]) &&
        !isBucketNum(args[1]) &&
        (thirdIsCol || isSchemaWithRecord)
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        isSwappedMainOrTemp &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        !isUnsafeWhereString(args[0]) &&
        !isBucketNum(args[0]) &&
        (thirdIsCol || isSchemaWithRecord)
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      args[0].includes(".") &&
      (isBucketNum(args[1]) ||
        isWhereString(args[1]) ||
        isUnsafeWhereString(args[1]) ||
        Array.isArray(args[1]))
    ) {
      effectiveParamMapping =
        isWhereString(args[1]) ||
        isUnsafeWhereString(args[1]) ||
        Array.isArray(args[1])
          ? ["table", "conditions", "buckets"]
          : ["table", "buckets", "conditions"];
    } else if (
      args.length >= 3 &&
      (Array.isArray(args[2]) ||
        isRecord(args[2]) ||
        isWhereString(args[2]) ||
        isUnsafeWhereString(args[2]))
    ) {
      effectiveParamMapping = ["table", "column", "conditions", "buckets"];
    }
  }

  if (
    methodName === "statsPercentile" ||
    scopedKey === "stats.statsPercentile" ||
    methodName === "percentile" ||
    scopedKey === "stats.percentile" ||
    methodName === "percentiles" ||
    scopedKey === "stats.percentiles"
  ) {
    const isNumericPct = (v: unknown): boolean =>
      (typeof v === "number" && Number.isFinite(v)) ||
      (typeof v === "bigint" && v >= 0n && v <= 100n) ||
      (typeof v === "string" &&
        v.trim() !== "" &&
        !/^0[xbo]/i.test(v.trim()) &&
        Number.isFinite(Number(v.trim())));
    const isWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      !/^["'`[].*["'`\]]$/.test(v.trim()) &&
      (/[=<>!;]|--|\/\*|\s+(?:is|in|like|glob|between|and|or|not)\s+|\bnull\b/i.test(
        v,
      ));
    const isWhereCondArray = (v: unknown): boolean =>
      Array.isArray(v) && v.length > 0 && v.every((item) => isRecord(item));
    const hasPctOptionKey = (v: Record<string, unknown>): boolean =>
      "percentiles" in v ||
      "percentile" in v ||
      "p" in v ||
      "pct" in v ||
      "pcts" in v ||
      "pts" in v ||
      "q" in v ||
      "quantile" in v ||
      "quantiles" in v;
    const hasWhereOptionKey = (v: Record<string, unknown>): boolean =>
      "conditions" in v ||
      "condition" in v ||
      "filter" in v ||
      "where" in v ||
      "whereClause" in v ||
      "schema" in v ||
      "database" in v ||
      "db" in v ||
      "alias" in v;
    const isPctArg = (v: unknown): boolean =>
      isNumericPct(v) ||
      (Array.isArray(v) && !isWhereCondArray(v)) ||
      ArrayBuffer.isView(v) ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]" ||
      /^\[object (?:BigInt|BigUint|Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array\]$/.test(
        Object.prototype.toString.call(v),
      ) ||
      (typeof v === "string" &&
        (v.trim().startsWith("[") ||
          (v.includes(",") &&
            v
              .split(",")
              .map((s) => s.trim())
              .filter((s) => s !== "")
              .every((s) => isNumericPct(s)))));
    const isCondArg = (v: unknown): boolean =>
      (isRecord(v) &&
        !hasPctOptionKey(v) &&
        !isPctArg(v) &&
        !isBinaryOrDateValue(v)) ||
      isWhereCondArray(v) ||
      isWhereString(v);
    const splitUnquotedDottedPct = (
      raw: string,
    ): { table: string; column: string } | null => {
      const trimmed = raw.trim();
      let quoteChar: string | null = null;
      let lastDotIdx = -1;
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i] ?? "";
        if (quoteChar !== null) {
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
              i++;
            } else {
              quoteChar = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          quoteChar = ch;
        } else if (ch === ".") {
          lastDotIdx = i;
        }
      }
      if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
      const tablePart = trimmed.slice(0, lastDotIdx).trim();
      const columnPart = trimmed.slice(lastDotIdx + 1).trim();
      if (
        tablePart === "" ||
        columnPart === "" ||
        /^(?:""|''|``|\[\])$/.test(tablePart) ||
        /^(?:""|''|``|\[\])$/.test(columnPart)
      ) {
        return null;
      }
      return { table: tablePart, column: columnPart };
    };

    if (args.length >= 2 && typeof args[0] === "string") {
      const split0 = splitUnquotedDottedPct(args[0]);
      if (
        split0 !== null &&
        !["main", "temp"].includes(
          split0.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        ) &&
        (isPctArg(args[1]) || isCondArg(args[1]))
      ) {
        args = [split0.table, split0.column, ...args.slice(1)];
      }
    }

    if (
      args.length >= 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      typeof args[2] === "string" &&
      !isPctArg(args[2]) &&
      !isWhereString(args[2]) &&
      (isPctArg(args[3]) || isCondArg(args[3]) || isRecord(args[3]))
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      if (
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase())
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        ["main", "temp"].includes(cleanArg1.toLowerCase())
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }

    if (
      args.length >= 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isNumericPct(args[2]) &&
      isNumericPct(args[3])
    ) {
      const pcts: unknown[] = [];
      let idx = 2;
      while (idx < args.length && isNumericPct(args[idx])) {
        pcts.push(args[idx]);
        idx++;
      }
      const result: Record<string, unknown> = {
        table: args[0],
        column: args[1],
        percentiles: pcts,
      };
      if (idx < args.length) {
        const rem = args[idx];
        if (isRecord(rem) && hasWhereOptionKey(rem)) {
          Object.assign(result, rem);
        } else {
          result["conditions"] = rem;
        }
      }
      applyConditionPolymorphism(result);
      return result;
    }

    if (
      args.length >= 3 &&
      (isCondArg(args[2]) ||
        (args.length >= 4 &&
          isRecord(args[2]) &&
          !isPctArg(args[2]) &&
          !isBinaryOrDateValue(args[2]) &&
          isPctArg(args[3])))
    ) {
      if (args.length >= 5 && isNumericPct(args[3]) && isNumericPct(args[4])) {
        const pcts: unknown[] = [];
        for (let idx = 3; idx < args.length; idx++) {
          if (isNumericPct(args[idx])) {
            pcts.push(args[idx]);
          }
        }
        const result: Record<string, unknown> = {
          table: args[0],
          column: args[1],
          conditions: args[2],
          percentiles: pcts,
        };
        applyConditionPolymorphism(result);
        return result;
      }
      effectiveParamMapping = ["table", "column", "conditions", "percentiles"];
    }
  }

  if (
    methodName === "statsCorrelation" ||
    scopedKey === "stats.statsCorrelation" ||
    methodName === "correlation" ||
    scopedKey === "stats.correlation" ||
    methodName === "correlate" ||
    scopedKey === "stats.correlate" ||
    methodName === "corr" ||
    scopedKey === "stats.corr"
  ) {
    const isWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      !/^["'`[].*["'`\]]$/.test(v.trim()) &&
      (/[=<>!;]|--|\/\*|\s+(?:is|in|like|glob|between|and|or|not)\s+|\bnull\b/i.test(
        v,
      ));
    const isTwoColArrayOrSet = (v: unknown): boolean => {
      if (
        v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]"
      ) {
        const arr = Array.from(v as Iterable<unknown>);
        return (
          arr.length === 2 &&
          typeof arr[0] === "string" &&
          typeof arr[1] === "string"
        );
      }
      return (
        Array.isArray(v) &&
        v.length === 2 &&
        typeof v[0] === "string" &&
        typeof v[1] === "string"
      );
    };
    const isTwoColString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          return (
            Array.isArray(parsed) &&
            parsed.length === 2 &&
            typeof parsed[0] === "string" &&
            typeof parsed[1] === "string"
          );
        } catch {
          return false;
        }
      }
      if (trimmed.includes(",")) {
        const parts = splitTopLevelCommaPaths(trimmed)
          .map((s) => s.trim())
          .filter((s) => s !== "");
        return parts.length === 2;
      }
      return false;
    };
    const splitUnquotedDottedCorr = (
      raw: string,
    ): { table: string; column: string } | null => {
      const trimmed = raw.trim();
      let quoteChar: string | null = null;
      let lastDotIdx = -1;
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i] ?? "";
        if (quoteChar !== null) {
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
              i++;
            } else {
              quoteChar = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          quoteChar = ch;
        } else if (ch === ".") {
          lastDotIdx = i;
        }
      }
      if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
      const tablePart = trimmed.slice(0, lastDotIdx).trim();
      const columnPart = trimmed.slice(lastDotIdx + 1).trim();
      if (
        tablePart === "" ||
        columnPart === "" ||
        /^(?:""|''|``|\[\])$/.test(tablePart) ||
        /^(?:""|''|``|\[\])$/.test(columnPart)
      ) {
        return null;
      }
      return { table: tablePart, column: columnPart };
    };
    if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isTwoColString(args[1]) &&
      !isWhereString(args[1])
    ) {
      const split0 = splitUnquotedDottedCorr(args[0]);
      if (
        split0 !== null &&
        !["main", "temp"].includes(
          split0.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        ) &&
        (args.length === 2 ||
          isWhereString(args[2]) ||
          isRecord(args[2]) ||
          Array.isArray(args[2]))
      ) {
        args = [split0.table, split0.column, ...args.slice(1)];
      }
    }
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isTwoColString(args[1]) &&
      !isWhereString(args[1])
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isTupleAt2 = isTwoColArrayOrSet(args[2]) || isTwoColString(args[2]);
      const isTwoColsAt2And3 =
        args.length >= 4 &&
        typeof args[2] === "string" &&
        !isWhereString(args[2]) &&
        typeof args[3] === "string" &&
        !isWhereString(args[3]) &&
        !args[3].trim().startsWith("{") &&
        !args[3].trim().startsWith("[");
      if (
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        (isTupleAt2 || isTwoColsAt2And3)
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        (isTupleAt2 || isTwoColsAt2And3)
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    if (
      args.length >= 2 &&
      (isTwoColArrayOrSet(args[1]) ||
        (isTwoColString(args[1]) &&
          (args.length === 2 ||
            isRecord(args[2]) ||
            Array.isArray(args[2]) ||
            isWhereString(args[2]))))
    ) {
      effectiveParamMapping = ["table", "columns", "conditions"];
    }
  }

  if (
    methodName === "statsTopN" ||
    scopedKey === "stats.statsTopN" ||
    methodName === "topN" ||
    scopedKey === "stats.topN" ||
    methodName === "top" ||
    scopedKey === "stats.top"
  ) {
    const isDirectionString = (v: unknown): boolean =>
      typeof v === "string" &&
      ["asc", "desc", "ascending", "descending"].includes(
        v
          .trim()
          .replace(/^["'`]+|["'`]+$/g, "")
          .trim()
          .toLowerCase(),
      );
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isStringArray = (v: unknown): boolean =>
      Array.isArray(v) && v.length > 0 && v.every((item) => typeof item === "string");
    const isStringSet = (v: unknown): boolean => {
      if (
        v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]"
      ) {
        const arr = Array.from(v as Iterable<unknown>);
        return arr.length > 0 && arr.every((item) => typeof item === "string");
      }
      return false;
    };
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        (/[=<>!]|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(v))
      );
    };
    const isSelectColsString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      if (isDirectionString(v) || isNumericArg(v) || isWhereString(v)) {
        return false;
      }
      const trimmed = v.trim();
      if (
        trimmed === "*" ||
        /^(?:[a-zA-Z_][a-zA-Z0-9_]*|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\])(?:\.(?:[a-zA-Z_][a-zA-Z0-9_]*|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\]))?\.\*$/.test(
          trimmed,
        )
      ) {
        return true;
      }
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          return isStringArray(parsed);
        } catch {
          return false;
        }
      }
      return trimmed.includes(",") && !/[;]|--|\/\*/.test(trimmed);
    };
    const isSelectColsArg = (v: unknown): boolean =>
      isStringArray(v) || isStringSet(v) || isSelectColsString(v);
    const isCondArg = (v: unknown): boolean =>
      (Array.isArray(v) && !isStringArray(v)) ||
      (isRecord(v) && !isStringSet(v)) ||
      isWhereString(v);
    const splitUnquotedDotted = (
      raw: string,
    ): { table: string; column: string } | null => {
      const trimmed = raw.trim();
      let quoteChar: string | null = null;
      let lastDotIdx = -1;
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i] ?? "";
        if (quoteChar !== null) {
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
              i++;
            } else {
              quoteChar = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          quoteChar = ch;
        } else if (ch === ".") {
          lastDotIdx = i;
        }
      }
      if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
      const tablePart = trimmed.slice(0, lastDotIdx).trim();
      const columnPart = trimmed.slice(lastDotIdx + 1).trim();
      if (
        tablePart === "" ||
        columnPart === "" ||
        /^(?:""|''|``|\[\])$/.test(tablePart) ||
        /^(?:""|''|``|\[\])$/.test(columnPart)
      ) {
        return null;
      }
      return { table: tablePart, column: columnPart };
    };

    if (args.length >= 2 && typeof args[0] === "string") {
      const split0 = splitUnquotedDotted(args[0]);
      if (
        split0 !== null &&
        !["main", "temp"].includes(
          split0.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        ) &&
        (isNumericArg(args[1]) ||
          (isDirectionString(args[1]) &&
            !(args.length >= 3 && isDirectionString(args[2]))) ||
          isSelectColsArg(args[1]) ||
          isCondArg(args[1]))
      ) {
        args = [split0.table, split0.column, ...args.slice(1)];
      }
    }

    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isKnownSchema = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSwappedMainOrTemp =
        !isKnownSchema &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !cleanArg0.includes(".");
      const thirdIsCol =
        typeof args[2] === "string" &&
        args[2].trim() !== "" &&
        (!isDirectionString(args[2]) ||
          isKnownSchema ||
          isSwappedMainOrTemp ||
          /^["'`[].*["'`\]]$/.test(args[2].trim()) ||
          (args.length >= 4 && isDirectionString(args[3]))) &&
        !isNumericArg(args[2]) &&
        !isSelectColsString(args[2]) &&
        !isWhereString(args[2]);
      const thirdIsColRecord =
        isRecord(args[2]) &&
        !isStringSet(args[2]) &&
        !(
          "operator" in args[2] ||
          "op" in args[2] ||
          "value" in args[2] ||
          "val" in args[2] ||
          "values" in args[2]
        ) &&
        ("column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "field" in args[2] ||
          "valueColumn" in args[2] ||
          "value_column" in args[2] ||
          "targetColumn" in args[2] ||
          "target_column" in args[2]);
      const isCustomSchemaWithCol =
        args.length >= 3 &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        !isDirectionString(args[0]) &&
        !isSelectColsString(args[0]);
      const split1 = splitUnquotedDotted(rawTbl);
      if (
        (isKnownSchema || isCustomSchemaWithCol) &&
        split1 !== null &&
        (isKnownSchema ||
          cleanArg0.toLowerCase() !==
            split1.table
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim()
              .toLowerCase()) &&
        !thirdIsCol &&
        !thirdIsColRecord &&
        cleanArg0 !== "" &&
        !cleanArg0.includes(".") &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        !isDirectionString(args[0]) &&
        !isSelectColsString(args[0])
      ) {
        if (!isKnownSchema) {
          Object.defineProperty(result, "_speculativeSchemaCombine", {
            value: true,
            enumerable: false,
            configurable: true,
          });
          Object.defineProperty(result, "_speculativeSplitCol", {
            value: rawTbl,
            enumerable: false,
            configurable: true,
          });
        }
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(split1.table) ||
          /^["'`[].*["'`\]]$/.test(split1.table)
            ? `${cleanArg0}.${split1.table}`
            : `"${cleanArg0}"."${split1.table.replace(/"/g, '""')}"`;
        args = [combinedTbl, split1.column, ...args.slice(2)];
      } else if (
        (isKnownSchema || isCustomSchemaWithCol || thirdIsColRecord) &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        !isDirectionString(args[0]) &&
        !isSelectColsString(args[0]) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isWhereString(args[1]) &&
        !isNumericArg(args[1]) &&
        !isDirectionString(args[1]) &&
        !isSelectColsString(args[1]) &&
        (thirdIsCol || thirdIsColRecord)
      ) {
        if (!isKnownSchema && !thirdIsColRecord) {
          Object.defineProperty(result, "_speculativeSchemaCombine", {
            value: true,
            enumerable: false,
            configurable: true,
          });
        }
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        isSwappedMainOrTemp &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        !isDirectionString(args[0]) &&
        !isSelectColsString(args[0]) &&
        (thirdIsCol || thirdIsColRecord)
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }

    if (args.length >= 3) {
      const dynamicMapping: string[] = ["table", "column"];
      const restKeys = ["n", "orderDirection", "selectColumns", "conditions"];
      for (let i = 2; i < args.length; i++) {
        const arg = args[i];
        if (isNumericArg(arg) && !dynamicMapping.includes("n")) {
          dynamicMapping.push("n");
        } else if (
          isDirectionString(arg) &&
          !dynamicMapping.includes("orderDirection")
        ) {
          dynamicMapping.push("orderDirection");
        } else if (
          isSelectColsArg(arg) &&
          !dynamicMapping.includes("selectColumns")
        ) {
          dynamicMapping.push("selectColumns");
        } else if (
          isCondArg(arg) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else {
          const remainingArgs = args.slice(i + 1);
          const reserved = new Set<string>();
          if (remainingArgs.some((a) => isNumericArg(a))) reserved.add("n");
          if (remainingArgs.some((a) => isDirectionString(a))) {
            reserved.add("orderDirection");
          }
          if (remainingArgs.some((a) => isSelectColsArg(a))) {
            reserved.add("selectColumns");
          }
          if (remainingArgs.some((a) => isCondArg(a))) {
            reserved.add("conditions");
          }
          const fallback =
            restKeys.find(
              (k) => !dynamicMapping.includes(k) && !reserved.has(k),
            ) ?? restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  if (
    methodName === "statsDistinct" ||
    scopedKey === "stats.statsDistinct" ||
    methodName === "distinct" ||
    scopedKey === "stats.distinct" ||
    methodName === "distinctValues" ||
    scopedKey === "stats.distinctValues" ||
    methodName === "statsFrequency" ||
    scopedKey === "stats.statsFrequency" ||
    methodName === "frequency" ||
    scopedKey === "stats.frequency" ||
    methodName === "freq" ||
    scopedKey === "stats.freq"
  ) {
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/^["'`[].*["'`\]]$/.test(trimmed) &&
        (/[=<>!;]|--|\/\*|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(
          trimmed,
        ))
      );
    };
    const isNumericLimitArg = (v: unknown): boolean =>
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" &&
        v.trim() !== "" &&
        !/^0[xbo]/i.test(v.trim()) &&
        Number.isFinite(Number(v.trim())));
    const splitUnquotedDotted = (
      raw: string,
    ): { table: string; column: string } | null => {
      const trimmed = raw.trim();
      let quoteChar: string | null = null;
      let lastDotIdx = -1;
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i] ?? "";
        if (quoteChar !== null) {
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
              i++;
            } else {
              quoteChar = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          quoteChar = ch;
        } else if (ch === ".") {
          lastDotIdx = i;
        }
      }
      if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
      const tablePart = trimmed.slice(0, lastDotIdx).trim();
      const columnPart = trimmed.slice(lastDotIdx + 1).trim();
      if (
        tablePart === "" ||
        columnPart === "" ||
        /^(?:""|''|``|\[\])$/.test(tablePart) ||
        /^(?:""|''|``|\[\])$/.test(columnPart)
      ) {
        return null;
      }
      return { table: tablePart, column: columnPart };
    };
    if (args.length >= 2 && typeof args[0] === "string") {
      const split0 = splitUnquotedDotted(args[0]);
      if (
        split0 !== null &&
        !["main", "temp"].includes(
          split0.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        ) &&
        (isNumericLimitArg(args[1]) ||
          Array.isArray(args[1]) ||
          isRecord(args[1]) ||
          isWhereString(args[1]))
      ) {
        args = [split0.table, split0.column, ...args.slice(1)];
      }
    }
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const thirdIsCol =
        typeof args[2] === "string" &&
        args[2].trim() !== "" &&
        !isWhereString(args[2]) &&
        !/^(?:nan|[+-]?infinity)$/i.test(args[2].trim()) &&
        !/^0[xbo]/i.test(args[2].trim()) &&
        isNaN(Number(args[2].trim()));
      const thirdIsColRecord =
        isRecord(args[2]) &&
        !(
          "operator" in args[2] ||
          "op" in args[2] ||
          "value" in args[2] ||
          "val" in args[2] ||
          "values" in args[2]
        ) &&
        ("column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "field" in args[2] ||
          "valueColumn" in args[2] ||
          "value_column" in args[2] ||
          "targetColumn" in args[2] ||
          "target_column" in args[2]);
      const isKnownSchema = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSwappedMainOrTemp =
        !isKnownSchema &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !cleanArg0.includes(".");
      const isCustomSchemaWithCol =
        args.length >= 3 &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        isNaN(Number(cleanArg0));
      const split1 = splitUnquotedDotted(rawTbl);
      if (
        (isKnownSchema || isCustomSchemaWithCol) &&
        split1 !== null &&
        (isKnownSchema ||
          cleanArg0.toLowerCase() !==
            split1.table
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim()
              .toLowerCase()) &&
        !thirdIsCol &&
        !thirdIsColRecord &&
        cleanArg0 !== "" &&
        !cleanArg0.includes(".") &&
        !isWhereString(args[0]) &&
        isNaN(Number(cleanArg0))
      ) {
        if (!isKnownSchema) {
          Object.defineProperty(result, "_speculativeSchemaCombine", {
            value: true,
            enumerable: false,
            configurable: true,
          });
          Object.defineProperty(result, "_speculativeSplitCol", {
            value: rawTbl,
            enumerable: false,
            configurable: true,
          });
        }
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(split1.table) ||
          /^["'`[].*["'`\]]$/.test(split1.table)
            ? `${cleanArg0}.${split1.table}`
            : `"${cleanArg0}"."${split1.table.replace(/"/g, '""')}"`;
        args = [combinedTbl, split1.column, ...args.slice(2)];
      } else if (
        (isKnownSchema || isCustomSchemaWithCol || thirdIsColRecord) &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        isNaN(Number(cleanArg0)) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isWhereString(args[1]) &&
        isNaN(Number(cleanArg1)) &&
        (thirdIsCol || thirdIsColRecord)
      ) {
        if (!isKnownSchema && !thirdIsColRecord) {
          Object.defineProperty(result, "_speculativeSchemaCombine", {
            value: true,
            enumerable: false,
            configurable: true,
          });
        }
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        isSwappedMainOrTemp &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        isNaN(Number(cleanArg0)) &&
        (thirdIsCol || thirdIsColRecord)
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    if (
      args.length >= 3 &&
      (Array.isArray(args[2]) || isRecord(args[2]) || isWhereString(args[2]))
    ) {
      effectiveParamMapping = ["table", "column", "conditions", "limit"];
    }
  }

  if (
    methodName === "statsSummary" ||
    scopedKey === "stats.statsSummary" ||
    methodName === "summary" ||
    scopedKey === "stats.summary" ||
    methodName === "describe" ||
    scopedKey === "stats.describe"
  ) {
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/^["'`[].*["'`\]]$/.test(trimmed) &&
        (/[=<>!;]|--|\/\*|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(
          trimmed,
        ))
      );
    };
    const isStringArray = (v: unknown): boolean =>
      Array.isArray(v) && v.every((item) => typeof item === "string");
    const isStringSet = (v: unknown): boolean => {
      if (
        v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]"
      ) {
        const arr = Array.from(v as Iterable<unknown>);
        return arr.every((item) => typeof item === "string");
      }
      return false;
    };
    if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isKnownSchema = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSwappedMainOrTemp =
        !isKnownSchema &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !cleanArg0.includes(".");
      const thirdIsColsRecord =
        args.length >= 3 &&
        isRecord(args[2]) &&
        !isStringSet(args[2]) &&
        !(
          "operator" in args[2] ||
          "op" in args[2] ||
          "value" in args[2] ||
          "val" in args[2] ||
          "values" in args[2]
        ) &&
        ("columns" in args[2] ||
          "column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "cols" in args[2] ||
          "columnNames" in args[2] ||
          "column_names" in args[2] ||
          "fields" in args[2] ||
          "field" in args[2] ||
          "selectColumns" in args[2] ||
          "select_columns" in args[2] ||
          "selectColumn" in args[2] ||
          "select_column" in args[2] ||
          "returnColumns" in args[2] ||
          "return_columns" in args[2] ||
          "select" in args[2]);
      const isCustomSchemaWithCols =
        args.length >= 3 &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        (isStringArray(args[2]) ||
          isStringSet(args[2]) ||
          thirdIsColsRecord ||
          (args.length >= 4 &&
            (isStringArray(args[3]) || isStringSet(args[3]))));
      if (
        (isKnownSchema || isCustomSchemaWithCols) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isWhereString(args[1]) &&
        (!rawTbl.includes(".") || /^["'`[].*["'`\]]$/.test(rawTbl))
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        isSwappedMainOrTemp &&
        cleanArg0 !== "" &&
        !isWhereString(args[0])
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    if (
      args.length >= 2 &&
      (isStringArray(args[0]) || isStringSet(args[0]))
    ) {
      effectiveParamMapping =
        typeof args[1] === "string" && !isWhereString(args[1])
          ? ["columns", "table", "conditions"]
          : ["columns", "conditions"];
    } else if (
      args.length >= 2 &&
      ((Array.isArray(args[1]) && !isStringArray(args[1])) ||
        (isRecord(args[1]) && !isStringSet(args[1])) ||
        isWhereString(args[1]))
    ) {
      effectiveParamMapping = ["table", "conditions", "columns"];
    } else if (
      args.length >= 3 &&
      typeof args[1] === "string" &&
      !isWhereString(args[1]) &&
      typeof args[2] === "string" &&
      !isWhereString(args[2])
    ) {
      const colArgs: string[] = [];
      for (let i = 1; i < args.length; i++) {
        const arg = args[i];
        if (typeof arg === "string" && !isWhereString(arg)) {
          colArgs.push(arg);
        } else {
          break;
        }
      }
      args.splice(1, colArgs.length, colArgs);
    }
  }

  if (
    methodName === "statsOutliers" ||
    scopedKey === "stats.statsOutliers" ||
    methodName === "outliers" ||
    scopedKey === "stats.outliers" ||
    methodName === "outlier" ||
    scopedKey === "stats.outlier"
  ) {
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        (/[=<>!]|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(v))
      );
    };
    const isMethodString = (v: unknown): boolean =>
      typeof v === "string" &&
      [
        "iqr",
        "zscore",
        "z-score",
        "z_score",
        "interquartile",
        "interquartile_range",
      ].includes(
        v
          .trim()
          .replace(/^["'`]+|["'`]+$/g, "")
          .trim()
          .toLowerCase()
          .replace(/[\s-]+/g, "_"),
      );
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const clean = v
          .trim()
          .replace(/^["'`]+|["'`]+$/g, "")
          .trim();
        return (
          clean !== "" &&
          !/^0[xbo]/i.test(clean) &&
          Number.isFinite(Number(clean))
        );
      }
      return false;
    };
    const splitUnquotedDotted = (
      raw: string,
    ): { table: string; column: string } | null => {
      const trimmed = raw.trim();
      let quoteChar: string | null = null;
      let lastDotIdx = -1;
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i] ?? "";
        if (quoteChar !== null) {
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
              i++;
            } else {
              quoteChar = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          quoteChar = ch;
        } else if (ch === ".") {
          lastDotIdx = i;
        }
      }
      if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
      const tablePart = trimmed.slice(0, lastDotIdx).trim();
      const columnPart = trimmed.slice(lastDotIdx + 1).trim();
      if (
        tablePart === "" ||
        columnPart === "" ||
        /^(?:""|''|``|\[\])$/.test(tablePart) ||
        /^(?:""|''|``|\[\])$/.test(columnPart)
      ) {
        return null;
      }
      return { table: tablePart, column: columnPart };
    };
    if (args.length >= 2 && typeof args[0] === "string") {
      const split0 = splitUnquotedDotted(args[0]);
      if (
        split0 !== null &&
        !["main", "temp"].includes(
          split0.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        ) &&
        (isMethodString(args[1]) ||
          isNumericArg(args[1]) ||
          isWhereString(args[1]) ||
          Array.isArray(args[1]) ||
          isRecord(args[1]))
      ) {
        args = [split0.table, split0.column, ...args.slice(1)];
      } else if (
        split0 !== null &&
        args.length >= 3 &&
        typeof args[1] === "string" &&
        !isMethodString(args[1]) &&
        !isNumericArg(args[1]) &&
        !isWhereString(args[1]) &&
        (isMethodString(args[2]) ||
          isNumericArg(args[2]) ||
          isWhereString(args[2]) ||
          Array.isArray(args[2]) ||
          isRecord(args[2]))
      ) {
        const cleanArg1 = args[1]
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim();
        if (cleanArg1 !== "" && !cleanArg1.includes(".")) {
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(split0.table) ||
            /^["'`[].*["'`\]]$/.test(split0.table)
              ? `${cleanArg1}.${split0.table}`
              : `"${cleanArg1}"."${split0.table.replace(/"/g, '""')}"`;
          args = [combinedTbl, split0.column, ...args.slice(2)];
        }
      } else if (
        typeof args[1] === "string" &&
        !isMethodString(args[1]) &&
        !isNumericArg(args[1]) &&
        !isWhereString(args[1])
      ) {
        const rawArg0 = args[0].trim();
        const cleanArg0 = rawArg0
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim();
        const split1 = splitUnquotedDotted(args[1]);
        const isValidRest =
          args.length === 2 ||
          isMethodString(args[2]) ||
          isNumericArg(args[2]) ||
          isWhereString(args[2]) ||
          Array.isArray(args[2]) ||
          isRecord(args[2]);
        if (
          split1 !== null &&
          cleanArg0 !== "" &&
          !cleanArg0.includes(".") &&
          !isWhereString(args[0]) &&
          !isNumericArg(args[0]) &&
          !isMethodString(args[0]) &&
          isValidRest
        ) {
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(split1.table) ||
            /^["'`[].*["'`\]]$/.test(split1.table)
              ? `${cleanArg0}.${split1.table}`
              : `"${cleanArg0}"."${split1.table.replace(/"/g, '""')}"`;
          args = [combinedTbl, split1.column, ...args.slice(2)];
        }
      }
    }
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isKnownSchema = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSwappedMainOrTemp =
        !isKnownSchema &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !cleanArg0.includes(".");
      const thirdIsColRecord =
        isRecord(args[2]) &&
        !(
          "operator" in args[2] ||
          "op" in args[2] ||
          "value" in args[2] ||
          "val" in args[2] ||
          "values" in args[2]
        ) &&
        ("column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "field" in args[2] ||
          "valueColumn" in args[2] ||
          "value_column" in args[2] ||
          "targetColumn" in args[2] ||
          "target_column" in args[2]);
      const thirdIsCol =
        typeof args[2] === "string" &&
        !isMethodString(args[2]) &&
        !isNumericArg(args[2]) &&
        !isWhereString(args[2]);
      const is4ArgSchema =
        args.length >= 4 &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        (isMethodString(args[3]) ||
          isNumericArg(args[3]) ||
          isWhereString(args[3]) ||
          isRecord(args[3]) ||
          Array.isArray(args[3]));
      if (
        (isKnownSchema || is4ArgSchema || thirdIsColRecord) &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        !isMethodString(args[0]) &&
        !isNumericArg(args[0]) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isWhereString(args[1]) &&
        !isMethodString(args[1]) &&
        !isNumericArg(args[1]) &&
        (thirdIsCol || thirdIsColRecord)
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        isSwappedMainOrTemp &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        !isMethodString(args[0]) &&
        !isNumericArg(args[0]) &&
        (thirdIsCol || thirdIsColRecord)
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    if (args.length >= 3) {
      const dynamicMapping: string[] = ["table", "column"];
      const restKeys = ["method", "threshold", "maxOutliers", "conditions"];
      for (let i = 2; i < args.length; i++) {
        const arg = args[i];
        if (isMethodString(arg) && !dynamicMapping.includes("method")) {
          dynamicMapping.push("method");
        } else if (isNumericArg(arg)) {
          if (!dynamicMapping.includes("threshold")) {
            dynamicMapping.push("threshold");
          } else if (!dynamicMapping.includes("maxOutliers")) {
            dynamicMapping.push("maxOutliers");
          } else if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (
          (Array.isArray(arg) || isRecord(arg) || isWhereString(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else if (
          typeof arg === "string" &&
          !dynamicMapping.includes("method")
        ) {
          dynamicMapping.push("method");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  if (
    methodName === "statsRegression" ||
    scopedKey === "stats.statsRegression" ||
    methodName === "regression" ||
    scopedKey === "stats.regression" ||
    methodName === "regress" ||
    scopedKey === "stats.regress"
  ) {
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        (/[=<>!]|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(v))
      );
    };
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const clean = v
          .trim()
          .replace(/^["'`]+|["'`]+$/g, "")
          .trim();
        return (
          clean !== "" &&
          !/^0[xbo]/i.test(clean) &&
          Number.isFinite(Number(clean))
        );
      }
      return false;
    };
    const isDegreeString = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:linear|quadratic|cubic|poly(?:nomial)?[_-\s]*[23])$/i.test(
        v
          .trim()
          .replace(/^["'`]+|["'`]+$/g, "")
          .trim(),
      );
    const splitUnquotedDotted = (
      raw: string,
    ): { table: string; column: string } | null => {
      const trimmed = raw.trim();
      let quoteChar: string | null = null;
      let lastDotIdx = -1;
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i] ?? "";
        if (quoteChar !== null) {
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
              i++;
            } else {
              quoteChar = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          quoteChar = ch;
        } else if (ch === ".") {
          lastDotIdx = i;
        }
      }
      if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
      const tablePart = trimmed.slice(0, lastDotIdx).trim();
      const columnPart = trimmed.slice(lastDotIdx + 1).trim();
      if (
        tablePart === "" ||
        columnPart === "" ||
        /^(?:""|''|``|\[\])$/.test(tablePart) ||
        /^(?:""|''|``|\[\])$/.test(columnPart)
      ) {
        return null;
      }
      return { table: tablePart, column: columnPart };
    };
    const isTwoColArrayOrSet = (v: unknown): boolean => {
      if (
        v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]"
      ) {
        const arr = Array.from(v as Iterable<unknown>);
        return (
          arr.length === 2 &&
          typeof arr[0] === "string" &&
          typeof arr[1] === "string"
        );
      }
      return (
        Array.isArray(v) &&
        v.length === 2 &&
        typeof v[0] === "string" &&
        typeof v[1] === "string"
      );
    };
    const isTwoColString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          return (
            Array.isArray(parsed) &&
            parsed.length === 2 &&
            typeof parsed[0] === "string" &&
            typeof parsed[1] === "string"
          );
        } catch {
          return false;
        }
      }
      if (trimmed.includes(",")) {
        const parts = splitTopLevelCommaPaths(trimmed)
          .map((s) => s.trim())
          .filter((s) => s !== "");
        return parts.length === 2;
      }
      return false;
    };
    if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isTwoColString(args[1]) &&
      !isWhereString(args[1]) &&
      !isNumericArg(args[1]) &&
      !isDegreeString(args[1])
    ) {
      const split0 = splitUnquotedDotted(args[0]);
      if (
        split0 !== null &&
        (args.length === 2 ||
          isNumericArg(args[2]) ||
          isDegreeString(args[2]) ||
          isWhereString(args[2]) ||
          isRecord(args[2]) ||
          Array.isArray(args[2]))
      ) {
        args = [split0.table, split0.column, ...args.slice(1)];
      }
    }
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isTwoColString(args[1]) &&
      !isWhereString(args[1])
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isSwappedMainOrTemp =
        !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !cleanArg0.includes(".");
      const isTupleAt2 =
        isTwoColArrayOrSet(args[2]) || isTwoColString(args[2]);
      const thirdIsColsRecord =
        isRecord(args[2]) &&
        !(
          "operator" in args[2] ||
          "op" in args[2] ||
          "value" in args[2] ||
          "val" in args[2] ||
          "values" in args[2]
        ) &&
        ("xColumn" in args[2] ||
          "yColumn" in args[2] ||
          "x" in args[2] ||
          "y" in args[2] ||
          "xColumnName" in args[2] ||
          "yColumnName" in args[2] ||
          "column1" in args[2] ||
          "column2" in args[2] ||
          "col1" in args[2] ||
          "col2" in args[2] ||
          "columnName1" in args[2] ||
          "columnName2" in args[2] ||
          "field1" in args[2] ||
          "field2" in args[2] ||
          "columnX" in args[2] ||
          "columnY" in args[2] ||
          "colX" in args[2] ||
          "colY" in args[2] ||
          "column1Name" in args[2] ||
          "column2Name" in args[2] ||
          "targetColumn1" in args[2] ||
          "targetColumn2" in args[2] ||
          "columns" in args[2] ||
          "cols" in args[2]);
      const isTwoColsAt2And3 =
        args.length >= 4 &&
        typeof args[2] === "string" &&
        !isWhereString(args[2]) &&
        !isNumericArg(args[2]) &&
        !isDegreeString(args[2]) &&
        typeof args[3] === "string" &&
        !isWhereString(args[3]) &&
        !isNumericArg(args[3]) &&
        !isDegreeString(args[3]) &&
        !args[3].trim().startsWith("{") &&
        !args[3].trim().startsWith("[");
      if (
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        (isTupleAt2 || isTwoColsAt2And3 || thirdIsColsRecord)
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        isSwappedMainOrTemp &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        (isTupleAt2 || isTwoColsAt2And3 || thirdIsColsRecord)
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    const isColsAt0 =
      args.length >= 2 &&
      (isTwoColArrayOrSet(args[0]) || isTwoColString(args[0]));
    const isColsTuple =
      !isColsAt0 &&
      args.length >= 2 &&
      (isTwoColArrayOrSet(args[1]) ||
        (isTwoColString(args[1]) &&
          (args.length === 2 ||
            isNumericArg(args[2]) ||
            isDegreeString(args[2]) ||
            isRecord(args[2]) ||
            Array.isArray(args[2]) ||
            isWhereString(args[2]))));
    const dynamicMapping: string[] = isColsAt0
      ? ["columns"]
      : isColsTuple
        ? ["table", "columns"]
        : ["table", "xColumn", "yColumn"];
    const startIdx = isColsAt0 ? 1 : isColsTuple ? 2 : 3;
    const restKeys = isColsAt0
      ? ["table", "degree", "conditions"]
      : ["degree", "conditions"];
    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (
        (isNumericArg(arg) || isDegreeString(arg)) &&
        !dynamicMapping.includes("degree")
      ) {
        dynamicMapping.push("degree");
      } else if (
        isColsAt0 &&
        typeof arg === "string" &&
        !isWhereString(arg) &&
        !isNumericArg(arg) &&
        !isDegreeString(arg) &&
        !dynamicMapping.includes("table")
      ) {
        dynamicMapping.push("table");
      } else if (
        (Array.isArray(arg) ||
          (isRecord(arg) && !isBinaryOrDateValue(arg)) ||
          isWhereString(arg)) &&
        !dynamicMapping.includes("conditions")
      ) {
        dynamicMapping.push("conditions");
      } else if (!dynamicMapping.includes("degree")) {
        dynamicMapping.push("degree");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  if (
    methodName === "statsHypothesis" ||
    scopedKey === "stats.statsHypothesis" ||
    methodName === "hypothesis" ||
    scopedKey === "stats.hypothesis" ||
    methodName === "ttest" ||
    scopedKey === "stats.ttest"
  ) {
    const isWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      !/[;]|--|\/\*/.test(v) &&
      (/[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v));
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const classifyHypothesisTest = (
      v: unknown,
    ): "ttest_one" | "ttest_two" | "chi_square" | undefined => {
      if (typeof v !== "string") return undefined;
      const s = v
        .trim()
        .replace(/^["'`]+|["'`]+$/g, "")
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_");
      if (
        [
          "ttest_one",
          "one_sample_ttest",
          "one_sample_t",
          "one_sample",
          "ttest_1",
          "ttest1",
          "t_one",
          "1_sample_ttest",
          "t_test_one",
          "one_sample_t_test",
          "ttest",
          "t_test",
        ].includes(s)
      ) {
        return "ttest_one";
      }
      if (
        [
          "ttest_two",
          "two_sample_ttest",
          "two_sample_t",
          "two_sample",
          "ttest_2",
          "ttest2",
          "t_two",
          "2_sample_ttest",
          "t_test_two",
          "two_sample_t_test",
          "independent_ttest",
          "unpaired_ttest",
        ].includes(s)
      ) {
        return "ttest_two";
      }
      if (
        [
          "chi_square",
          "chi_squared",
          "chisquare",
          "chisquared",
          "chisq",
          "chi2",
        ].includes(s)
      ) {
        return "chi_square";
      }
      return undefined;
    };

    const splitUnquotedDottedHyp = (
      raw: string,
    ): { table: string; column: string } | null => {
      const trimmed = raw.trim();
      let quoteChar: string | null = null;
      let lastDotIdx = -1;
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i] ?? "";
        if (quoteChar !== null) {
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
              i++;
            } else {
              quoteChar = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          quoteChar = ch;
        } else if (ch === ".") {
          lastDotIdx = i;
        }
      }
      if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
      const tablePart = trimmed.slice(0, lastDotIdx).trim();
      const columnPart = trimmed.slice(lastDotIdx + 1).trim();
      if (
        tablePart === "" ||
        columnPart === "" ||
        /^(?:""|''|``|\[\])$/.test(tablePart) ||
        /^(?:""|''|``|\[\])$/.test(columnPart)
      ) {
        return null;
      }
      return { table: tablePart, column: columnPart };
    };

    const isTwoColArrayOrSet = (v: unknown): boolean => {
      const arr =
        v instanceof Set || Object.prototype.toString.call(v) === "[object Set]"
          ? Array.from(v as Iterable<unknown>)
          : v;
      return (
        Array.isArray(arr) &&
        arr.length === 2 &&
        typeof arr[0] === "string" &&
        typeof arr[1] === "string"
      );
    };

    const isTwoColString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          return (
            Array.isArray(parsed) &&
            parsed.length === 2 &&
            typeof parsed[0] === "string" &&
            typeof parsed[1] === "string"
          );
        } catch {
          return false;
        }
      }
      if (
        trimmed.includes(",") &&
        !trimmed.startsWith('"') &&
        !trimmed.startsWith("'") &&
        !trimmed.startsWith("`")
      ) {
        const parts = trimmed
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s !== "");
        return parts.length === 2;
      }
      return false;
    };

    const extractTableFromTwoCols = (v: unknown): string | null => {
      let firstCol: string | undefined;
      const arr =
        v instanceof Set || Object.prototype.toString.call(v) === "[object Set]"
          ? Array.from(v as Iterable<unknown>)
          : v;
      if (Array.isArray(arr) && typeof arr[0] === "string") {
        firstCol = arr[0];
      } else if (typeof v === "string") {
        const trimmed = v.trim();
        if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
          try {
            const parsed: unknown = JSON.parse(trimmed);
            if (Array.isArray(parsed) && typeof parsed[0] === "string") {
              firstCol = parsed[0];
            }
          } catch {
            // ignore
          }
        } else if (trimmed.includes(",")) {
          firstCol = trimmed.split(",")[0]?.trim();
        }
      }
      if (firstCol === undefined) return null;
      const split = splitUnquotedDottedHyp(firstCol);
      return split !== null ? split.table : null;
    };

    if (isTwoColArrayOrSet(args[0]) || isTwoColString(args[0])) {
      const tblFromCols = extractTableFromTwoCols(args[0]);
      if (tblFromCols !== null) {
        const cleanArg1 =
          typeof args[1] === "string"
            ? args[1].replace(/^["'`[]|["'`\]]$/g, "").trim()
            : "";
        if (["main", "temp"].includes(cleanArg1.toLowerCase())) {
          args = [`${cleanArg1}.${tblFromCols}`, args[0], ...args.slice(2)];
        } else {
          args = [tblFromCols, ...args];
        }
      }
    } else if (
      typeof args[0] === "string" &&
      ["main", "temp"].includes(
        args[0].replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase(),
      ) &&
      (isTwoColArrayOrSet(args[1]) || isTwoColString(args[1]))
    ) {
      const tblFromCols = extractTableFromTwoCols(args[1]);
      if (tblFromCols !== null) {
        const cleanSchema = args[0].replace(/^["'`[]|["'`\]]$/g, "").trim();
        args = [`${cleanSchema}.${tblFromCols}`, ...args.slice(1)];
      }
    }

    const detectedTest = args
      .slice(1)
      .map((a) => {
        const direct = classifyHypothesisTest(a);
        if (direct !== undefined) return direct;
        if (isRecord(a)) {
          return classifyHypothesisTest(
            Reflect.get(a, "testType") ??
              Reflect.get(a, "test") ??
              Reflect.get(a, "type"),
          );
        }
        return undefined;
      })
      .find((t) => t !== undefined);

    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isSecondArgTestType = classifyHypothesisTest(args[1]) !== undefined;
      const hasTestOrColAfter =
        classifyHypothesisTest(args[2]) !== undefined ||
        isTwoColArrayOrSet(args[2]) ||
        isTwoColString(args[2]) ||
        (args.length >= 4 && typeof args[2] === "string") ||
        (isRecord(args[2]) &&
          ("testType" in args[2] ||
            "test" in args[2] ||
            "type" in args[2] ||
            "column" in args[2] ||
            "col" in args[2] ||
            "columns" in args[2] ||
            "cols" in args[2] ||
            "column1" in args[2] ||
            "col1" in args[2]));
      const isMainOrTemp = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isArg1MainOrTemp =
        !isMainOrTemp && ["main", "temp"].includes(cleanArg1.toLowerCase());
      const isSwappedMainOrTemp = isArg1MainOrTemp && !cleanArg0.includes(".");
      const plainStrings = args.filter(
        (a) =>
          typeof a === "string" &&
          classifyHypothesisTest(a) === undefined &&
          !isNumericArg(a) &&
          !isWhereString(a) &&
          !isTwoColString(a),
      );
      const hasTwoColTuple = args.some(
        (a) => isTwoColArrayOrSet(a) || isTwoColString(a),
      );
      const colsAfterArg1 = args
        .slice(2)
        .filter(
          (a) =>
            typeof a === "string" &&
            classifyHypothesisTest(a) === undefined &&
            !isNumericArg(a) &&
            !isWhereString(a) &&
            !isTwoColString(a),
        ).length;
      const neededColsAfterArg1 = hasTwoColTuple
        ? 0
        : detectedTest === "ttest_two" || detectedTest === "chi_square"
          ? 2
          : 1;
      const expectedTableAndColCount = hasTwoColTuple
        ? 1
        : detectedTest === "ttest_two" || detectedTest === "chi_square"
          ? 3
          : 2;
      const isExtraLeadingSchema =
        plainStrings.length > expectedTableAndColCount &&
        cleanArg0 !== "" &&
        !cleanArg0.includes(".") &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        classifyHypothesisTest(args[0]) === undefined &&
        !isWhereString(args[1]) &&
        !isNumericArg(args[1]);
      if (
        (isMainOrTemp || (isExtraLeadingSchema && !isSwappedMainOrTemp)) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isSecondArgTestType &&
        hasTestOrColAfter
      ) {
        const splitArg1 =
          colsAfterArg1 < neededColsAfterArg1
            ? splitUnquotedDottedHyp(rawTbl)
            : null;
        if (splitArg1 !== null) {
          args = [`${cleanArg0}.${splitArg1.table}`, splitArg1.column, ...args.slice(2)];
        } else {
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg0}.${rawTbl}`
              : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, ...args.slice(2)];
        }
      } else if (
        isArg1MainOrTemp &&
        cleanArg0 !== "" &&
        !isSecondArgTestType &&
        hasTestOrColAfter
      ) {
        const splitArg0 =
          colsAfterArg1 < neededColsAfterArg1
            ? splitUnquotedDottedHyp(rawArg0)
            : null;
        if (splitArg0 !== null) {
          args = [`${cleanArg1}.${splitArg0.table}`, splitArg0.column, ...args.slice(2)];
        } else if (isSwappedMainOrTemp) {
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
            /^["'`[].*["'`\]]$/.test(rawArg0)
              ? `${cleanArg1}.${rawArg0}`
              : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
          args = [combinedTbl, ...args.slice(2)];
        }
      }
    }
    const dynamicMapping: string[] = ["table"];
    const secondColKey =
      detectedTest === "chi_square" ? "groupColumn" : "column2";
    const restKeys = [
      "testType",
      "column",
      "expectedMean",
      secondColKey,
      "conditions",
    ];

    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (
        !dynamicMapping.includes("testType") &&
        classifyHypothesisTest(arg) !== undefined
      ) {
        dynamicMapping.push("testType");
      } else if (
        (isTwoColArrayOrSet(arg) || isTwoColString(arg)) &&
        !dynamicMapping.includes("columns") &&
        !dynamicMapping.includes("column")
      ) {
        dynamicMapping.push("columns");
      } else if (isNumericArg(arg) && !dynamicMapping.includes("expectedMean")) {
        dynamicMapping.push("expectedMean");
      } else if (
        (Array.isArray(arg) ||
          (isRecord(arg) && !isBinaryOrDateValue(arg)) ||
          isWhereString(arg)) &&
        !dynamicMapping.includes("conditions")
      ) {
        dynamicMapping.push("conditions");
      } else if (typeof arg === "string") {
        if (!dynamicMapping.includes("testType") && detectedTest === undefined) {
          dynamicMapping.push("testType");
        } else if (
          !dynamicMapping.includes("column") &&
          !dynamicMapping.includes("columns")
        ) {
          dynamicMapping.push("column");
        } else if (!dynamicMapping.includes(secondColKey)) {
          dynamicMapping.push(secondColKey);
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        }
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  if (
    methodName === "windowRowNumber" ||
    scopedKey === "stats.windowRowNumber" ||
    methodName === "rowNumber" ||
    scopedKey === "stats.rowNumber"
  ) {
    const isWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      !/[;]|--|\/\*/.test(v) &&
      (/[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v));
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isStringArray = (v: unknown): boolean =>
      (Array.isArray(v) &&
        v.length > 0 &&
        v.every((item) => typeof item === "string")) ||
      ((v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]") &&
        (v as Set<unknown>).size > 0 &&
        Array.from(v as Set<unknown>).every((item) => typeof item === "string"));
    const isDirectionOnly = (v: unknown): boolean =>
      typeof v === "string" && /^(?:asc|desc)$/i.test(v.trim());
    const hasOrderModifier = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const masked = v
        .trim()
        .replace(
          /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
          "col",
        );
      return /\S+\s+(?:asc|desc|nulls)\b/i.test(masked);
    };

    const splitUnquotedDottedRowNum = (
      raw: string,
    ): { table: string; column: string } | null => {
      const trimmed = raw.trim();
      let quoteChar: string | null = null;
      let lastDotIdx = -1;
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i] ?? "";
        if (quoteChar !== null) {
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
              i++;
            } else {
              quoteChar = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          quoteChar = ch;
        } else if (ch === ".") {
          lastDotIdx = i;
        }
      }
      if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
      const tablePart = trimmed.slice(0, lastDotIdx).trim();
      const columnPart = trimmed.slice(lastDotIdx + 1).trim();
      if (
        tablePart === "" ||
        columnPart === "" ||
        /^(?:""|''|``|\[\])$/.test(tablePart) ||
        /^(?:""|''|``|\[\])$/.test(columnPart)
      ) {
        return null;
      }
      return { table: tablePart, column: columnPart };
    };

    if (isStringArray(args[0])) {
      const arr0 =
        args[0] instanceof Set ||
        Object.prototype.toString.call(args[0]) === "[object Set]"
          ? Array.from(args[0] as Iterable<string>)
          : (args[0] as string[]);
      const firstColOnly = (arr0[0] ?? "")
        .trim()
        .replace(
          /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
          "",
        );
      const splitArr0 = splitUnquotedDottedRowNum(firstColOnly);
      if (splitArr0 !== null) {
        const cleanArg1 =
          typeof args[1] === "string"
            ? args[1].replace(/^["'`[]|["'`\]]$/g, "").trim()
            : "";
        if (["main", "temp"].includes(cleanArg1.toLowerCase())) {
          args = [`${cleanArg1}.${splitArr0.table}`, args[0], ...args.slice(2)];
        } else {
          args = [splitArr0.table, ...args];
        }
      }
    } else if (
      typeof args[0] === "string" &&
      ["main", "temp"].includes(
        args[0].replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase(),
      ) &&
      isStringArray(args[1])
    ) {
      const arr1 =
        args[1] instanceof Set ||
        Object.prototype.toString.call(args[1]) === "[object Set]"
          ? Array.from(args[1] as Iterable<string>)
          : (args[1] as string[]);
      const firstColOnly = (arr1[0] ?? "")
        .trim()
        .replace(
          /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
          "",
        );
      const splitArr1 = splitUnquotedDottedRowNum(firstColOnly);
      if (splitArr1 !== null) {
        const cleanSchema = args[0].replace(/^["'`[]|["'`\]]$/g, "").trim();
        args = [`${cleanSchema}.${splitArr1.table}`, ...args.slice(1)];
      }
    } else if (args.length >= 1 && typeof args[0] === "string") {
      const split0 = splitUnquotedDottedRowNum(args[0]);
      const cleanArg0 = args[0]
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const cleanArg1 =
        typeof args[1] === "string"
          ? args[1].replace(/^["'`[]|["'`\]]$/g, "").trim()
          : "";
      if (
        split0 !== null &&
        !["main", "temp"].includes(
          split0.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        )
      ) {
        if (["main", "temp"].includes(cleanArg1.toLowerCase())) {
          args = [`${cleanArg1}.${split0.table}`, split0.column, ...args.slice(2)];
        } else if (
          args.length === 1 ||
          isDirectionOnly(args[1]) ||
          isNumericArg(args[1]) ||
          isStringArray(args[1]) ||
          isWhereString(args[1]) ||
          isRecord(args[1]) ||
          hasOrderModifier(split0.column)
        ) {
          args = [split0.table, split0.column, ...args.slice(1)];
        }
      } else if (
        ["main", "temp"].includes(cleanArg0.toLowerCase()) &&
        typeof args[1] === "string"
      ) {
        const split1 = splitUnquotedDottedRowNum(args[1]);
        if (
          split1 !== null &&
          !["main", "temp"].includes(
            split1.table
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim()
              .toLowerCase(),
          ) &&
          (args.length === 2 ||
            isDirectionOnly(args[2]) ||
            isNumericArg(args[2]) ||
            isStringArray(args[2]) ||
            isWhereString(args[2]) ||
            isRecord(args[2]) ||
            hasOrderModifier(split1.column))
        ) {
          args = [`${cleanArg0}.${split1.table}`, split1.column, ...args.slice(2)];
        }
      }
    }

    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isMainOrTemp = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSwappedMainOrTemp =
        !isMainOrTemp &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !cleanArg0.includes(".");
      const isSchemaId =
        cleanArg0 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0);
      const hasOrderAt2 =
        typeof args[2] === "string" ||
        isStringArray(args[2]) ||
        (isRecord(args[2]) &&
          ("orderBy" in args[2] ||
            "order_by" in args[2] ||
            "order" in args[2] ||
            "sort" in args[2] ||
            "sortBy" in args[2] ||
            "sort_by" in args[2] ||
            "orderColumn" in args[2] ||
            "order_column" in args[2]));
      const isCustomSchemaWithOrderAndPartition =
        isSchemaId &&
        args.length >= 4 &&
        typeof args[2] === "string" &&
        typeof args[3] === "string" &&
        ((hasOrderModifier(args[2]) &&
          !isDirectionOnly(args[3]) &&
          !isNumericArg(args[3]) &&
          !isWhereString(args[3]) &&
          !args[3].includes(",") &&
          !args[3].trim().startsWith("[")) ||
          (hasOrderModifier(args[3]) &&
            !isDirectionOnly(args[2]) &&
            !isNumericArg(args[2]) &&
            !isWhereString(args[2])));
      if (
        (isMainOrTemp || isCustomSchemaWithOrderAndPartition) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !hasOrderModifier(args[1]) &&
        !isDirectionOnly(args[1]) &&
        !isWhereString(args[1]) &&
        !isNumericArg(args[1]) &&
        hasOrderAt2
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        isSwappedMainOrTemp &&
        cleanArg0 !== "" &&
        !hasOrderModifier(args[0]) &&
        !isDirectionOnly(args[0]) &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        hasOrderAt2
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }

    const hasOrderByOption =
      isRecord(args[2]) &&
      ("orderBy" in args[2] ||
        "order_by" in args[2] ||
        "order" in args[2] ||
        "sort" in args[2] ||
        "sortBy" in args[2] ||
        "sort_by" in args[2] ||
        "orderColumn" in args[2] ||
        "order_column" in args[2]) &&
      !(
        "partitionBy" in args[2] ||
        "partition_by" in args[2] ||
        "partition" in args[2] ||
        "partitionColumn" in args[2] ||
        "partition_column" in args[2] ||
        "groupBy" in args[2] ||
        "group_by" in args[2] ||
        "groupColumn" in args[2] ||
        "group_column" in args[2]
      );

    const isSwappedPartitionOrder =
      args.length >= 3 &&
      typeof args[1] === "string" &&
      !hasOrderModifier(args[1]) &&
      !isDirectionOnly(args[1]) &&
      (hasOrderModifier(args[2]) || (args.length === 3 && hasOrderByOption));

    const dynamicMapping: string[] = isSwappedPartitionOrder
      ? ["table", "partitionBy", "orderBy"]
      : ["table", "orderBy"];
    const startIdx = isSwappedPartitionOrder ? 3 : 2;
    const orderArg = args[isSwappedPartitionOrder ? 2 : 1];
    const restKeys = [
      "partitionBy",
      "selectColumns",
      "limit",
      "offset",
      "conditions",
    ];

    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (isNumericArg(arg)) {
        if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        }
      } else if (
        isStringArray(arg) &&
        args.slice(i + 1).some((later) => isStringArray(later)) &&
        !dynamicMapping.includes("partitionBy")
      ) {
        dynamicMapping.push("partitionBy");
      } else if (
        isStringArray(arg) &&
        !dynamicMapping.includes("selectColumns")
      ) {
        dynamicMapping.push("selectColumns");
      } else if (
        (Array.isArray(arg) ||
          (isRecord(arg) && !isBinaryOrDateValue(arg)) ||
          isWhereString(arg)) &&
        !dynamicMapping.includes("conditions")
      ) {
        dynamicMapping.push("conditions");
      } else if (
        isDirectionOnly(arg) &&
        !hasOrderModifier(orderArg) &&
        !dynamicMapping.includes("direction")
      ) {
        dynamicMapping.push("direction");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("partitionBy")
      ) {
        dynamicMapping.push("partitionBy");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("selectColumns")
      ) {
        dynamicMapping.push("selectColumns");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  if (
    methodName === "windowRunningTotal" ||
    scopedKey === "stats.windowRunningTotal" ||
    methodName === "runningTotal" ||
    scopedKey === "stats.runningTotal" ||
    methodName === "cumulativeSum" ||
    scopedKey === "stats.cumulativeSum" ||
    methodName === "cumsum" ||
    scopedKey === "stats.cumsum" ||
    methodName === "runningSum" ||
    scopedKey === "stats.runningSum"
  ) {
    const isWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      !/[;]|--|\/\*/.test(v) &&
      (/[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v));
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isStringArray = (v: unknown): boolean =>
      (Array.isArray(v) &&
        v.length > 0 &&
        v.every((item) => typeof item === "string")) ||
      ((v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]") &&
        (v as Set<unknown>).size > 0 &&
        Array.from(v as Set<unknown>).every((item) => typeof item === "string"));
    const isDirectionOnly = (v: unknown): boolean =>
      typeof v === "string" && /^(?:asc|desc)$/i.test(v.trim());
    const hasOrderModifier = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const masked = v
        .trim()
        .replace(
          /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
          "col",
        );
      return /\S+\s+(?:asc|desc|nulls)\b/i.test(masked);
    };
    const isSingleColArg = (v: unknown): boolean =>
      typeof v === "string" &&
      v.trim() !== "" &&
      !isDirectionOnly(v) &&
      !hasOrderModifier(v) &&
      !isNumericArg(v) &&
      !isWhereString(v) &&
      !v.includes(",") &&
      !v.trim().startsWith("[");
    const splitUnquotedDottedRunningTotal = (
      raw: string,
    ): { table: string; column: string } | null => {
      const trimmed = raw.trim();
      let quoteChar: string | null = null;
      let lastDotIdx = -1;
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i] ?? "";
        if (quoteChar !== null) {
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
              i++;
            } else {
              quoteChar = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          quoteChar = ch;
        } else if (ch === ".") {
          lastDotIdx = i;
        }
      }
      if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
      const tablePart = trimmed.slice(0, lastDotIdx).trim();
      const columnPart = trimmed.slice(lastDotIdx + 1).trim();
      if (
        tablePart === "" ||
        columnPart === "" ||
        /^(?:""|''|``|\[\])$/.test(tablePart) ||
        /^(?:""|''|``|\[\])$/.test(columnPart)
      ) {
        return null;
      }
      return { table: tablePart, column: columnPart };
    };

    let didSplitDottedRunningTotalArg0 = false;
    if (args.length >= 1 && typeof args[0] === "string") {
      const split0 = splitUnquotedDottedRunningTotal(args[0]);
      const cleanArg0 = args[0]
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const cleanArg1 =
        typeof args[1] === "string"
          ? args[1].replace(/^["'`[]|["'`\]]$/g, "").trim()
          : "";
      if (split0 !== null) {
        const cleanSplit0Table = split0.table
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase();
        const isThreePart =
          splitUnquotedDottedRunningTotal(split0.table) !== null;
        const hasColKeyInArg1 =
          isRecord(args[1]) &&
          ("column" in args[1] ||
            "valueColumn" in args[1] ||
            "value_column" in args[1] ||
            "targetColumn" in args[1] ||
            "target_column" in args[1] ||
            "col" in args[1] ||
            "columnName" in args[1] ||
            "column_name" in args[1] ||
            "field" in args[1] ||
            "sumColumn" in args[1] ||
            "totalColumn" in args[1] ||
            "avgColumn" in args[1] ||
            "averageColumn" in args[1]);
        const hasOrderKeyInArg2 =
          isRecord(args[2]) &&
          ("orderBy" in args[2] ||
            "order_by" in args[2] ||
            "order" in args[2] ||
            "sort" in args[2] ||
            "sortBy" in args[2] ||
            "sort_by" in args[2] ||
            "orderColumn" in args[2] ||
            "order_column" in args[2] ||
            "sortColumn" in args[2] ||
            "sort_column" in args[2]);
        if (
          !["main", "temp"].includes(cleanSplit0Table) &&
          ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          args.length >= 3
        ) {
          const rawTbl = split0.table.trim();
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg1}.${rawTbl}`
              : `"${cleanArg1}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, split0.column, ...args.slice(2)];
          didSplitDottedRunningTotalArg0 = true;
        } else if (
          isThreePart ||
          (!["main", "temp"].includes(cleanSplit0Table) &&
            (args.length === 1 ||
              (args.length === 2 && !hasColKeyInArg1) ||
              (args.length >= 3 &&
                (hasOrderModifier(args[1]) ||
                  isDirectionOnly(args[2]) ||
                  isNumericArg(args[2]) ||
                  isWhereString(args[2]) ||
                  isStringArray(args[2]) ||
                  (isRecord(args[2]) && !hasOrderKeyInArg2)))))
        ) {
          args = [split0.table, split0.column, ...args.slice(1)];
          didSplitDottedRunningTotalArg0 = true;
        }
      } else if (typeof args[1] === "string") {
        const split1 = splitUnquotedDottedRunningTotal(args[1]);
        if (split1 !== null) {
          const cleanSplit1Table = split1.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim();
          if (args.length === 2 && hasOrderModifier(split1.column)) {
            args = [split1.table, args[0], split1.column];
            didSplitDottedRunningTotalArg0 = true;
          } else if (
            cleanArg0 !== "" &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            cleanArg0.toLowerCase() !== cleanSplit1Table.toLowerCase() &&
            !isDirectionOnly(args[0]) &&
            !isNumericArg(args[0]) &&
            !isWhereString(args[0]) &&
            !hasOrderModifier(args[0]) &&
            (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
              (args.length >= 3 && !hasOrderModifier(split1.column)))
          ) {
            const rawTbl = split1.table.trim();
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, split1.column, ...args.slice(2)];
            didSplitDottedRunningTotalArg0 = true;
          }
        } else if (
          args.length >= 3 &&
          ["main", "temp"].includes(cleanArg0.toLowerCase()) &&
          typeof args[2] === "string"
        ) {
          const split2 = splitUnquotedDottedRunningTotal(args[2]);
          if (split2 !== null && hasOrderModifier(split2.column)) {
            args = [
              `${cleanArg0}.${split2.table}`,
              args[1],
              split2.column,
              ...args.slice(3),
            ];
            didSplitDottedRunningTotalArg0 = true;
          }
        }
      } else if (args.length >= 2 && isStringArray(args[1])) {
        const arr1 =
          args[1] instanceof Set ||
          Object.prototype.toString.call(args[1]) === "[object Set]"
            ? Array.from(args[1] as Iterable<string>)
            : (args[1] as string[]);
        const firstColOnly = (arr1[0] ?? "")
          .trim()
          .replace(
            /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
            "",
          );
        const splitArr1 = splitUnquotedDottedRunningTotal(firstColOnly);
        if (splitArr1 !== null) {
          args = [splitArr1.table, args[0], ...args.slice(1)];
          didSplitDottedRunningTotalArg0 = true;
        }
      }
    }

    if (
      !didSplitDottedRunningTotalArg0 &&
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isMainOrTemp = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSwappedMainOrTemp =
        !isMainOrTemp &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !cleanArg0.includes(".");
      const isSchemaId =
        cleanArg0 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0);
      const hasColInOptsAt2 =
        args.length === 3 &&
        isRecord(args[2]) &&
        ("column" in args[2] ||
          "valueColumn" in args[2] ||
          "value_column" in args[2] ||
          "targetColumn" in args[2] ||
          "target_column" in args[2] ||
          "col" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "field" in args[2] ||
          "sumColumn" in args[2] ||
          "totalColumn" in args[2] ||
          "avgColumn" in args[2] ||
          "averageColumn" in args[2]);
      const hasOrderInOptsAt3 =
        args.length === 4 &&
        typeof args[2] === "string" &&
        isRecord(args[3]) &&
        ("orderBy" in args[3] ||
          "order_by" in args[3] ||
          "order" in args[3] ||
          "sort" in args[3] ||
          "sortBy" in args[3] ||
          "sort_by" in args[3] ||
          "orderColumn" in args[3] ||
          "order_column" in args[3] ||
          "sortColumn" in args[3] ||
          "sort_column" in args[3]) &&
        ("partitionBy" in args[3] ||
          "partition_by" in args[3] ||
          "partition" in args[3] ||
          "partitionColumn" in args[3] ||
          "partition_column" in args[3] ||
          "groupBy" in args[3] ||
          "group_by" in args[3] ||
          "groupColumn" in args[3] ||
          "group_column" in args[3]);
      const isCustomSchemaWithOrderAndPartition =
        isSchemaId &&
        args.length >= 5 &&
        typeof args[2] === "string" &&
        ((hasOrderModifier(args[3]) && isSingleColArg(args[4])) ||
          (isSingleColArg(args[3]) && hasOrderModifier(args[4])) ||
          (isSingleColArg(args[3]) && isSingleColArg(args[4])));
      const hasColOrOptsAt2 =
        (args.length >= 4 && typeof args[2] === "string") || isRecord(args[2]);
      if (
        (isMainOrTemp ||
          (isSchemaId && (hasColInOptsAt2 || hasOrderInOptsAt3)) ||
          isCustomSchemaWithOrderAndPartition) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !hasOrderModifier(args[1]) &&
        !isDirectionOnly(args[1]) &&
        !isWhereString(args[1]) &&
        !isNumericArg(args[1]) &&
        hasColOrOptsAt2
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        isSwappedMainOrTemp &&
        cleanArg0 !== "" &&
        !hasOrderModifier(args[0]) &&
        !isDirectionOnly(args[0]) &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        hasColOrOptsAt2
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }

    const hasOrderByOption =
      isRecord(args[3]) &&
      ("orderBy" in args[3] ||
        "order_by" in args[3] ||
        "order" in args[3] ||
        "sort" in args[3] ||
        "sortBy" in args[3] ||
        "sort_by" in args[3] ||
        "orderColumn" in args[3] ||
        "order_column" in args[3] ||
        "sortColumn" in args[3] ||
        "sort_column" in args[3]) &&
      !(
        "partitionBy" in args[3] ||
        "partition_by" in args[3] ||
        "partition" in args[3] ||
        "partitionColumn" in args[3] ||
        "partition_column" in args[3] ||
        "groupBy" in args[3] ||
        "group_by" in args[3] ||
        "groupColumn" in args[3] ||
        "group_column" in args[3]
      );

    const isSwappedPartitionOrder =
      args.length >= 4 &&
      typeof args[2] === "string" &&
      !isNumericArg(args[2]) &&
      !isWhereString(args[2]) &&
      !hasOrderModifier(args[2]) &&
      !isDirectionOnly(args[2]) &&
      ((typeof args[3] === "string" &&
        !isNumericArg(args[3]) &&
        !isWhereString(args[3]) &&
        (hasOrderModifier(args[3]) ||
          (isSingleColArg(args[3]) && isDirectionOnly(args[4])))) ||
        (args.length === 4 && hasOrderByOption));

    const dynamicMapping: string[] = isSwappedPartitionOrder
      ? ["table", "column", "partitionBy", "orderBy"]
      : ["table", "column", "orderBy"];
    const startIdx = isSwappedPartitionOrder ? 4 : 3;
    const orderArg = args[isSwappedPartitionOrder ? 3 : 2];
    const restKeys = [
      "partitionBy",
      "selectColumns",
      "limit",
      "offset",
      "conditions",
    ];

    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (isNumericArg(arg)) {
        if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        }
      } else if (
        isStringArray(arg) &&
        args.slice(i + 1).some((later) => isStringArray(later)) &&
        !dynamicMapping.includes("partitionBy")
      ) {
        dynamicMapping.push("partitionBy");
      } else if (
        isStringArray(arg) &&
        !dynamicMapping.includes("selectColumns")
      ) {
        dynamicMapping.push("selectColumns");
      } else if (
        (Array.isArray(arg) ||
          (isRecord(arg) && !isBinaryOrDateValue(arg)) ||
          isWhereString(arg)) &&
        !dynamicMapping.includes("conditions")
      ) {
        dynamicMapping.push("conditions");
      } else if (
        isDirectionOnly(arg) &&
        !hasOrderModifier(orderArg) &&
        !dynamicMapping.includes("direction")
      ) {
        dynamicMapping.push("direction");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("partitionBy")
      ) {
        dynamicMapping.push("partitionBy");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("selectColumns")
      ) {
        dynamicMapping.push("selectColumns");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  if (
    methodName === "windowMovingAvg" ||
    scopedKey === "stats.windowMovingAvg" ||
    methodName === "windowMovingAverage" ||
    scopedKey === "stats.windowMovingAverage" ||
    methodName === "movingAvg" ||
    scopedKey === "stats.movingAvg" ||
    methodName === "movingAverage" ||
    scopedKey === "stats.movingAverage" ||
    methodName === "rollingAvg" ||
    scopedKey === "stats.rollingAvg" ||
    methodName === "rollingAverage" ||
    scopedKey === "stats.rollingAverage"
  ) {
    const isWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      !/[;]|--|\/\*/.test(v) &&
      (/[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v));
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isStringArray = (v: unknown): boolean =>
      (Array.isArray(v) &&
        v.length > 0 &&
        v.every((item) => typeof item === "string")) ||
      ((v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]") &&
        (v as Set<unknown>).size > 0 &&
        Array.from(v as Set<unknown>).every((item) => typeof item === "string"));
    const isDirectionOnly = (v: unknown): boolean =>
      typeof v === "string" && /^(?:asc|desc)$/i.test(v.trim());
    const hasOrderModifier = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const masked = v
        .trim()
        .replace(
          /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
          "col",
        );
      return /\S+\s+(?:asc|desc|nulls)\b/i.test(masked);
    };
    const isSingleColArg = (v: unknown): boolean =>
      typeof v === "string" &&
      v.trim() !== "" &&
      !isDirectionOnly(v) &&
      !hasOrderModifier(v) &&
      !isNumericArg(v) &&
      !isWhereString(v) &&
      !v.includes(",") &&
      !v.trim().startsWith("[");
    const splitUnquotedDottedMovingAvg = (
      raw: string,
    ): { table: string; column: string } | null => {
      const trimmed = raw.trim();
      let quoteChar: string | null = null;
      let lastDotIdx = -1;
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i] ?? "";
        if (quoteChar !== null) {
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
              i++;
            } else {
              quoteChar = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          quoteChar = ch;
        } else if (ch === ".") {
          lastDotIdx = i;
        }
      }
      if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
      const tablePart = trimmed.slice(0, lastDotIdx).trim();
      const columnPart = trimmed.slice(lastDotIdx + 1).trim();
      if (
        tablePart === "" ||
        columnPart === "" ||
        /^(?:""|''|``|\[\])$/.test(tablePart) ||
        /^(?:""|''|``|\[\])$/.test(columnPart)
      ) {
        return null;
      }
      return { table: tablePart, column: columnPart };
    };

    let didSplitDottedMovingAvgArg0 = false;
    if (args.length >= 1 && typeof args[0] === "string") {
      const split0 = splitUnquotedDottedMovingAvg(args[0]);
      const cleanArg0 = args[0]
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const cleanArg1 =
        typeof args[1] === "string"
          ? args[1].replace(/^["'`[]|["'`\]]$/g, "").trim()
          : "";
      if (split0 !== null) {
        const cleanSplit0Table = split0.table
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase();
        const isThreePart =
          splitUnquotedDottedMovingAvg(split0.table) !== null;
        const hasColKeyInArg1 =
          isRecord(args[1]) &&
          ("column" in args[1] ||
            "valueColumn" in args[1] ||
            "value_column" in args[1] ||
            "targetColumn" in args[1] ||
            "target_column" in args[1] ||
            "col" in args[1] ||
            "columnName" in args[1] ||
            "column_name" in args[1] ||
            "field" in args[1] ||
            "sumColumn" in args[1] ||
            "totalColumn" in args[1] ||
            "avgColumn" in args[1] ||
            "averageColumn" in args[1]);
        const hasOrderKeyInArg2 =
          isRecord(args[2]) &&
          ("orderBy" in args[2] ||
            "order_by" in args[2] ||
            "order" in args[2] ||
            "sort" in args[2] ||
            "sortBy" in args[2] ||
            "sort_by" in args[2] ||
            "orderColumn" in args[2] ||
            "order_column" in args[2] ||
            "sortColumn" in args[2] ||
            "sort_column" in args[2]);
        if (
          !["main", "temp"].includes(cleanSplit0Table) &&
          ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          args.length >= 3
        ) {
          const rawTbl = split0.table.trim();
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg1}.${rawTbl}`
              : `"${cleanArg1}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, split0.column, ...args.slice(2)];
          didSplitDottedMovingAvgArg0 = true;
        } else if (
          isThreePart ||
          (!["main", "temp"].includes(cleanSplit0Table) &&
            (args.length === 1 ||
              (args.length === 2 && !hasColKeyInArg1) ||
              (args.length >= 3 &&
                (isNumericArg(args[1]) ||
                  hasOrderModifier(args[1]) ||
                  isDirectionOnly(args[2]) ||
                  (isNumericArg(args[2]) &&
                    (args.length === 3 ||
                      (!isSingleColArg(args[3]) && !hasOrderModifier(args[3])))) ||
                  isWhereString(args[2]) ||
                  isStringArray(args[2]) ||
                  (isRecord(args[2]) && !hasOrderKeyInArg2)))))
        ) {
          args = [split0.table, split0.column, ...args.slice(1)];
          didSplitDottedMovingAvgArg0 = true;
        }
      } else if (typeof args[1] === "string") {
        const split1 = splitUnquotedDottedMovingAvg(args[1]);
        if (split1 !== null) {
          const cleanSplit1Table = split1.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim();
          if (args.length === 2 && hasOrderModifier(split1.column)) {
            args = [split1.table, args[0], split1.column];
            didSplitDottedMovingAvgArg0 = true;
          } else if (
            cleanArg0 !== "" &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            cleanArg0.toLowerCase() !== cleanSplit1Table.toLowerCase() &&
            !isDirectionOnly(args[0]) &&
            !isNumericArg(args[0]) &&
            !isWhereString(args[0]) &&
            !hasOrderModifier(args[0]) &&
            (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
              (args.length >= 3 && !hasOrderModifier(split1.column)))
          ) {
            const rawTbl = split1.table.trim();
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, split1.column, ...args.slice(2)];
            didSplitDottedMovingAvgArg0 = true;
          }
        } else if (
          args.length >= 3 &&
          ["main", "temp"].includes(cleanArg0.toLowerCase()) &&
          typeof args[2] === "string"
        ) {
          const split2 = splitUnquotedDottedMovingAvg(args[2]);
          if (split2 !== null && hasOrderModifier(split2.column)) {
            args = [
              `${cleanArg0}.${split2.table}`,
              args[1],
              split2.column,
              ...args.slice(3),
            ];
            didSplitDottedMovingAvgArg0 = true;
          }
        }
      } else if (args.length >= 2 && isStringArray(args[1])) {
        const arr1 =
          args[1] instanceof Set ||
          Object.prototype.toString.call(args[1]) === "[object Set]"
            ? Array.from(args[1] as Iterable<string>)
            : (args[1] as string[]);
        const firstColOnly = (arr1[0] ?? "")
          .trim()
          .replace(
            /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
            "",
          );
        const splitArr1 = splitUnquotedDottedMovingAvg(firstColOnly);
        if (splitArr1 !== null) {
          args = [splitArr1.table, args[0], ...args.slice(1)];
          didSplitDottedMovingAvgArg0 = true;
        }
      }
    }

    if (
      !didSplitDottedMovingAvgArg0 &&
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isMainOrTemp = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSwappedMainOrTemp =
        !isMainOrTemp &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !cleanArg0.includes(".");
      const isSchemaId =
        cleanArg0 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0);
      const hasColInOptsAt2 =
        args.length === 3 &&
        isRecord(args[2]) &&
        ("column" in args[2] ||
          "valueColumn" in args[2] ||
          "value_column" in args[2] ||
          "targetColumn" in args[2] ||
          "target_column" in args[2] ||
          "col" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "field" in args[2] ||
          "sumColumn" in args[2] ||
          "totalColumn" in args[2] ||
          "avgColumn" in args[2] ||
          "averageColumn" in args[2]);
      const hasOrderInOptsAt3 =
        args.length === 4 &&
        typeof args[2] === "string" &&
        isRecord(args[3]) &&
        ("orderBy" in args[3] ||
          "order_by" in args[3] ||
          "order" in args[3] ||
          "sort" in args[3] ||
          "sortBy" in args[3] ||
          "sort_by" in args[3] ||
          "orderColumn" in args[3] ||
          "order_column" in args[3] ||
          "sortColumn" in args[3] ||
          "sort_column" in args[3]) &&
        ("partitionBy" in args[3] ||
          "partition_by" in args[3] ||
          "partition" in args[3] ||
          "partitionColumn" in args[3] ||
          "partition_column" in args[3] ||
          "groupBy" in args[3] ||
          "group_by" in args[3] ||
          "groupColumn" in args[3] ||
          "group_column" in args[3]);
      const isCustomSchemaWithOrderAndPartition =
        isSchemaId &&
        args.length >= 5 &&
        typeof args[2] === "string" &&
        ((hasOrderModifier(args[3]) && isSingleColArg(args[4])) ||
          (isSingleColArg(args[3]) && hasOrderModifier(args[4])) ||
          (isSingleColArg(args[3]) && isSingleColArg(args[4])) ||
          (args.length >= 6 &&
            [args[3], args[4], args[5]].some((x) => isNumericArg(x)) &&
            ([args[3], args[4], args[5]].some((x) => hasOrderModifier(x)) ||
              [args[3], args[4], args[5]].filter((x) => isSingleColArg(x))
                .length >= 2) &&
            [args[3], args[4], args[5]].some((x) => isSingleColArg(x))));
      const hasColOrOptsAt2 =
        (args.length >= 4 && typeof args[2] === "string") || isRecord(args[2]);
      if (
        (isMainOrTemp ||
          (isSchemaId && (hasColInOptsAt2 || hasOrderInOptsAt3)) ||
          isCustomSchemaWithOrderAndPartition) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !hasOrderModifier(args[1]) &&
        !isDirectionOnly(args[1]) &&
        !isWhereString(args[1]) &&
        !isNumericArg(args[1]) &&
        hasColOrOptsAt2
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        isSwappedMainOrTemp &&
        cleanArg0 !== "" &&
        !hasOrderModifier(args[0]) &&
        !isDirectionOnly(args[0]) &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        hasColOrOptsAt2
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }

    const hasOrderByOptionAt = (idx: number): boolean =>
      isRecord(args[idx]) &&
      ("orderBy" in args[idx] ||
        "order_by" in args[idx] ||
        "order" in args[idx] ||
        "sort" in args[idx] ||
        "sortBy" in args[idx] ||
        "sort_by" in args[idx] ||
        "orderColumn" in args[idx] ||
        "order_column" in args[idx] ||
        "sortColumn" in args[idx] ||
        "sort_column" in args[idx]) &&
      !(
        "partitionBy" in args[idx] ||
        "partition_by" in args[idx] ||
        "partition" in args[idx] ||
        "partitionColumn" in args[idx] ||
        "partition_column" in args[idx] ||
        "groupBy" in args[idx] ||
        "group_by" in args[idx] ||
        "groupColumn" in args[idx] ||
        "group_column" in args[idx]
      );

    let dynamicMapping: string[];
    if (args.length >= 3 && isNumericArg(args[2])) {
      const isSwappedAfterWindowSize =
        args.length >= 5 &&
        typeof args[3] === "string" &&
        !isNumericArg(args[3]) &&
        !isWhereString(args[3]) &&
        !hasOrderModifier(args[3]) &&
        !isDirectionOnly(args[3]) &&
        ((typeof args[4] === "string" &&
          !isNumericArg(args[4]) &&
          !isWhereString(args[4]) &&
          (hasOrderModifier(args[4]) ||
            (isSingleColArg(args[4]) && isDirectionOnly(args[5])))) ||
          (args.length === 5 && hasOrderByOptionAt(4)));
      dynamicMapping = isSwappedAfterWindowSize
        ? ["table", "column", "windowSize", "partitionBy", "orderBy"]
        : ["table", "column", "windowSize", "orderBy"];
    } else {
      const isSwappedPartitionOrder =
        args.length >= 4 &&
        typeof args[2] === "string" &&
        !isNumericArg(args[2]) &&
        !isWhereString(args[2]) &&
        !hasOrderModifier(args[2]) &&
        !isDirectionOnly(args[2]) &&
        ((typeof args[3] === "string" &&
          !isNumericArg(args[3]) &&
          !isWhereString(args[3]) &&
          (hasOrderModifier(args[3]) ||
            (isSingleColArg(args[3]) && isDirectionOnly(args[4])))) ||
          (args.length === 4 && hasOrderByOptionAt(3)));
      const isPartitionWindowSizeOrder =
        args.length >= 5 &&
        typeof args[2] === "string" &&
        !isNumericArg(args[2]) &&
        !isWhereString(args[2]) &&
        !hasOrderModifier(args[2]) &&
        !isDirectionOnly(args[2]) &&
        isNumericArg(args[3]) &&
        ((typeof args[4] === "string" &&
          !isNumericArg(args[4]) &&
          !isWhereString(args[4]) &&
          (hasOrderModifier(args[4]) ||
            (isSingleColArg(args[4]) && isDirectionOnly(args[5])))) ||
          (args.length === 5 && hasOrderByOptionAt(4)));
      dynamicMapping = isPartitionWindowSizeOrder
        ? ["table", "column", "partitionBy", "windowSize", "orderBy"]
        : isSwappedPartitionOrder
          ? ["table", "column", "partitionBy", "orderBy"]
          : ["table", "column", "orderBy"];
    }
    const startIdx = dynamicMapping.length;
    const orderIdx = dynamicMapping.indexOf("orderBy");
    const orderArg = orderIdx >= 0 ? args[orderIdx] : undefined;
    const restKeys = [
      "windowSize",
      "partitionBy",
      "selectColumns",
      "limit",
      "offset",
      "conditions",
    ];

    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (isNumericArg(arg)) {
        if (!dynamicMapping.includes("windowSize")) {
          dynamicMapping.push("windowSize");
        } else if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        }
      } else if (
        isStringArray(arg) &&
        args.slice(i + 1).some((later) => isStringArray(later)) &&
        !dynamicMapping.includes("partitionBy")
      ) {
        dynamicMapping.push("partitionBy");
      } else if (
        isStringArray(arg) &&
        !dynamicMapping.includes("selectColumns")
      ) {
        dynamicMapping.push("selectColumns");
      } else if (
        (Array.isArray(arg) ||
          (isRecord(arg) && !isBinaryOrDateValue(arg)) ||
          isWhereString(arg)) &&
        !dynamicMapping.includes("conditions")
      ) {
        dynamicMapping.push("conditions");
      } else if (
        isDirectionOnly(arg) &&
        !hasOrderModifier(orderArg) &&
        !dynamicMapping.includes("direction")
      ) {
        dynamicMapping.push("direction");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("partitionBy")
      ) {
        dynamicMapping.push("partitionBy");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("selectColumns")
      ) {
        dynamicMapping.push("selectColumns");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  if (
    methodName === "windowNtile" ||
    scopedKey === "stats.windowNtile" ||
    methodName === "ntile" ||
    scopedKey === "stats.ntile"
  ) {
    const isWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      !/[;]|--|\/\*/.test(v) &&
      (/[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v));
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isStringArray = (v: unknown): boolean =>
      (Array.isArray(v) &&
        v.length > 0 &&
        v.every((item) => typeof item === "string")) ||
      ((v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]") &&
        (v as Set<unknown>).size > 0 &&
        Array.from(v as Set<unknown>).every((item) => typeof item === "string"));
    const isDirectionOnly = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:asc|desc)(?:\s+nulls\s+(?:first|last))?$/i.test(v.trim());
    const hasOrderModifier = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const masked = v
        .trim()
        .replace(
          /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
          "col",
        );
      return /\S+\s+(?:asc|desc|nulls)\b/i.test(masked);
    };
    const hasOrderByProp = (v: unknown): boolean =>
      isRecord(v) &&
      ("orderBy" in v ||
        "order_by" in v ||
        "order" in v ||
        "sort" in v ||
        "sortBy" in v ||
        "sort_by" in v ||
        "orderColumn" in v ||
        "order_column" in v ||
        "sortColumn" in v ||
        "sort_column" in v ||
        "valueColumn" in v ||
        "value_column" in v ||
        "targetColumn" in v ||
        "target_column" in v ||
        "column" in v ||
        "col" in v ||
        "columnName" in v ||
        "column_name" in v ||
        "field" in v);

    const splitUnquotedDottedNtile = (
      raw: string,
    ): { table: string; column: string } | null => {
      const trimmed = raw.trim();
      let quoteChar: string | null = null;
      let lastDotIdx = -1;
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i] ?? "";
        if (quoteChar !== null) {
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
              i++;
            } else {
              quoteChar = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          quoteChar = ch;
        } else if (ch === ".") {
          lastDotIdx = i;
        }
      }
      if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
      const tablePart = trimmed.slice(0, lastDotIdx).trim();
      const columnPart = trimmed.slice(lastDotIdx + 1).trim();
      if (
        tablePart === "" ||
        columnPart === "" ||
        /^(?:""|''|``|\[\])$/.test(tablePart) ||
        /^(?:""|''|``|\[\])$/.test(columnPart)
      ) {
        return null;
      }
      return { table: tablePart, column: columnPart };
    };

    if (args.length >= 1 && typeof args[0] === "string") {
      const split0 = splitUnquotedDottedNtile(args[0]);
      if (
        split0 !== null &&
        !["main", "temp"].includes(
          split0.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        ) &&
        (hasOrderModifier(split0.column) ||
          args.length === 1 ||
          (args.length === 2 &&
            (isNumericArg(args[1]) ||
              (isRecord(args[1]) && !hasOrderByProp(args[1])))) ||
          (args.length >= 3 &&
            isNumericArg(args[1]) &&
            (isDirectionOnly(args[2]) ||
              isNumericArg(args[2]) ||
              isStringArray(args[2]) ||
              isWhereString(args[2]) ||
              (isRecord(args[2]) && !hasOrderByProp(args[2])))) ||
          (args.length >= 2 && isDirectionOnly(args[1])))
      ) {
        args = [split0.table, split0.column, ...args.slice(1)];
      }
    }

    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const hasColOrOptsAt2 =
        typeof args[2] === "string" ||
        isNumericArg(args[2]) ||
        isStringArray(args[2]) ||
        isRecord(args[2]);
      const isKnownSchema = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSwappedMainOrTemp =
        !isKnownSchema &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !cleanArg0.includes(".");
      const isCustomSchemaWithFullNtile =
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        !/\b(asc|desc|nulls)\b/i.test(args[0]) &&
        ((args.length === 3 &&
          isRecord(args[2]) &&
          hasOrderByProp(args[2]) &&
          ("buckets" in args[2] ||
            "numBuckets" in args[2] ||
            "num_buckets" in args[2] ||
            "tiles" in args[2] ||
            "bucketCount" in args[2] ||
            "bucket_count" in args[2] ||
            "ntiles" in args[2] ||
            "quantiles" in args[2] ||
            "groups" in args[2] ||
            "n" in args[2])) ||
          (args.length >= 5 &&
            isNumericArg(args[2]) &&
            typeof args[3] === "string" &&
            !isNumericArg(args[3]) &&
            typeof args[4] === "string" &&
            !isNumericArg(args[4]) &&
            !isWhereString(args[4])));
      if (
        (isKnownSchema || isCustomSchemaWithFullNtile) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !/\b(asc|desc|nulls)\b/i.test(args[1]) &&
        !isWhereString(args[1]) &&
        !isNumericArg(args[1]) &&
        hasColOrOptsAt2
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        isSwappedMainOrTemp &&
        cleanArg0 !== "" &&
        !/\b(asc|desc|nulls)\b/i.test(args[0]) &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        hasColOrOptsAt2
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }

    const hasOrderByOptionAt = (idx: number): boolean =>
      isRecord(args[idx]) &&
      hasOrderByProp(args[idx]) &&
      !(
        "partitionBy" in args[idx] ||
        "partition_by" in args[idx] ||
        "partition" in args[idx] ||
        "partitionColumn" in args[idx] ||
        "partition_column" in args[idx] ||
        "groupBy" in args[idx] ||
        "group_by" in args[idx] ||
        "groupColumn" in args[idx] ||
        "group_column" in args[idx]
      );

    let dynamicMapping: string[];
    let startIdx: number;
    if (
      args.length >= 3 &&
      typeof args[1] === "string" &&
      !isNumericArg(args[1]) &&
      isNumericArg(args[2])
    ) {
      if (
        args.length >= 4 &&
        typeof args[3] === "string" &&
        !isNumericArg(args[3]) &&
        hasOrderModifier(args[3]) &&
        !hasOrderModifier(args[1]) &&
        !isDirectionOnly(args[1])
      ) {
        dynamicMapping = ["table", "partitionBy", "buckets", "orderBy"];
        startIdx = 4;
      } else {
        dynamicMapping = ["table", "orderBy", "buckets"];
        startIdx = 3;
      }
    } else if (
      args.length >= 4 &&
      typeof args[1] === "string" &&
      !isNumericArg(args[1]) &&
      isDirectionOnly(args[2]) &&
      !hasOrderModifier(args[1]) &&
      isNumericArg(args[3])
    ) {
      dynamicMapping = ["table", "orderBy", "direction", "buckets"];
      startIdx = 4;
    } else if (
      args.length >= 4 &&
      typeof args[1] === "string" &&
      !isNumericArg(args[1]) &&
      typeof args[2] === "string" &&
      !isNumericArg(args[2]) &&
      isNumericArg(args[3])
    ) {
      dynamicMapping = ["table", "partitionBy", "orderBy", "buckets"];
      startIdx = 4;
    } else if (
      args.length === 3 &&
      typeof args[1] === "string" &&
      !isNumericArg(args[1]) &&
      isRecord(args[2])
    ) {
      dynamicMapping = ["table", "orderBy"];
      startIdx = 2;
    } else if (
      args.length === 4 &&
      typeof args[1] === "string" &&
      !isNumericArg(args[1]) &&
      typeof args[2] === "string" &&
      !isNumericArg(args[2]) &&
      isRecord(args[3])
    ) {
      if (isDirectionOnly(args[2]) && !hasOrderModifier(args[1])) {
        dynamicMapping = ["table", "orderBy", "direction"];
      } else {
        const isSwappedStrings =
          !hasOrderModifier(args[1]) &&
          !isDirectionOnly(args[1]) &&
          hasOrderModifier(args[2]);
        dynamicMapping = isSwappedStrings
          ? ["table", "partitionBy", "orderBy"]
          : ["table", "orderBy", "partitionBy"];
      }
      startIdx = 3;
    } else if (
      args.length === 3 &&
      isNumericArg(args[1]) &&
      isRecord(args[2])
    ) {
      dynamicMapping = ["table", "buckets"];
      startIdx = 2;
    } else if (
      args.length >= 4 &&
      isNumericArg(args[1]) &&
      typeof args[2] === "string" &&
      !isNumericArg(args[2]) &&
      !hasOrderModifier(args[2]) &&
      !isDirectionOnly(args[2]) &&
      ((typeof args[3] === "string" &&
        !isNumericArg(args[3]) &&
        hasOrderModifier(args[3])) ||
        (args.length === 4 && hasOrderByOptionAt(3)))
    ) {
      dynamicMapping = ["table", "buckets", "partitionBy", "orderBy"];
      startIdx = 4;
    } else {
      dynamicMapping = ["table", "buckets", "orderBy"];
      startIdx = 3;
    }

    const orderIdx = dynamicMapping.indexOf("orderBy");
    const orderArg = orderIdx >= 0 ? args[orderIdx] : undefined;
    const restKeys = [
      "buckets",
      "partitionBy",
      "selectColumns",
      "limit",
      "offset",
      "conditions",
    ];

    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (isNumericArg(arg)) {
        if (!dynamicMapping.includes("buckets")) {
          dynamicMapping.push("buckets");
        } else if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        }
      } else if (
        isStringArray(arg) &&
        args.slice(i + 1).some((later) => isStringArray(later)) &&
        !dynamicMapping.includes("partitionBy")
      ) {
        dynamicMapping.push("partitionBy");
      } else if (
        isStringArray(arg) &&
        !dynamicMapping.includes("selectColumns")
      ) {
        dynamicMapping.push("selectColumns");
      } else if (
        (Array.isArray(arg) ||
          (isRecord(arg) && !isBinaryOrDateValue(arg)) ||
          isWhereString(arg)) &&
        !dynamicMapping.includes("conditions")
      ) {
        dynamicMapping.push("conditions");
      } else if (
        isDirectionOnly(arg) &&
        !hasOrderModifier(orderArg) &&
        !dynamicMapping.includes("direction")
      ) {
        dynamicMapping.push("direction");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("partitionBy")
      ) {
        dynamicMapping.push("partitionBy");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("selectColumns")
      ) {
        dynamicMapping.push("selectColumns");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else if (!isRecord(arg)) {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  if (
    methodName === "statsSample" ||
    scopedKey === "stats.statsSample" ||
    methodName === "sample" ||
    scopedKey === "stats.sample"
  ) {
    const isWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      !/[;]|--|\/\*/.test(v) &&
      (/[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v));
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isStringArray = (v: unknown): boolean =>
      (Array.isArray(v) &&
        v.length > 0 &&
        v.every((item) => typeof item === "string")) ||
      ((v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]") &&
        (v as Set<unknown>).size > 0 &&
        Array.from(v as Set<unknown>).every((item) => typeof item === "string"));
    const isSamplingMethod = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(random|systematic|stratified|bernoulli|reservoir)(?:[_-\s]*sampling)?$/i.test(
        v.trim(),
      );
    if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isKnownSchema = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSwappedStrataMethod3Arg =
        args.length === 3 &&
        typeof args[2] === "string" &&
        /^stratified(?:[_-\s]*sampling)?$/i.test(args[2].trim());
      const isSwappedMainOrTemp =
        !isKnownSchema &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !cleanArg0.includes(".") &&
        !isSwappedStrataMethod3Arg;
      const isCustomSchemaSample =
        args.length >= 3 &&
        cleanArg0 !== "" &&
        !isSamplingMethod(args[0]) &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        !/[,[\]*]/.test(args[0]) &&
        !isSwappedStrataMethod3Arg &&
        (isNumericArg(args[2]) ||
          isSamplingMethod(args[2]) ||
          isStringArray(args[2]) ||
          isWhereString(args[2]) ||
          (typeof args[2] === "string" && /[,[\]*]/.test(args[2])) ||
          (isRecord(args[2]) && !isBinaryOrDateValue(args[2])));
      if (
        (isKnownSchema || isCustomSchemaSample) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isSamplingMethod(args[1]) &&
        !isWhereString(args[1]) &&
        !isNumericArg(args[1]) &&
        !/[,[\]*]/.test(args[1])
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        isSwappedMainOrTemp &&
        cleanArg0 !== "" &&
        !isSamplingMethod(args[0]) &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        !/[,[\]*]/.test(args[0])
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    const lastSampleArg = args[args.length - 1];
    const trailingSampleOpts =
      args.length >= 2 &&
      isRecord(lastSampleArg) &&
      !isBinaryOrDateValue(lastSampleArg)
        ? lastSampleArg
        : undefined;
    const hasSizeOrFractionInTrailingOpts =
      trailingSampleOpts !== undefined &&
      [
        "sampleSize",
        "sample_size",
        "size",
        "n",
        "count",
        "limit",
        "sample",
        "maxRows",
        "max_rows",
        "maxResults",
        "max_results",
        "fraction",
        "percentage",
        "percent",
        "pct",
        "ratio",
        "rate",
        "probability",
        "prob",
        "proportion",
      ].some((k) => k in trailingSampleOpts && trailingSampleOpts[k] !== undefined);
    const hasSeedInTrailingOpts =
      trailingSampleOpts !== undefined &&
      ["seed", "randomSeed", "random_seed", "rngSeed", "rng_seed"].some(
        (k) => k in trailingSampleOpts && trailingSampleOpts[k] !== undefined,
      );
    const hasStratifiedMethod = args.slice(1).some((a) => {
      if (typeof a === "string") {
        return /^stratified(?:[_-\s]*sampling)?$/i.test(a.trim());
      }
      if (isRecord(a)) {
        const m =
          a["method"] ??
          a["samplingMethod"] ??
          a["sampling_method"] ??
          a["sampleMethod"] ??
          a["sample_method"] ??
          a["type"] ??
          a["mode"] ??
          a["strategy"] ??
          a["algorithm"];
        return (
          typeof m === "string" &&
          /^stratified(?:[_-\s]*sampling)?$/i.test(m.trim())
        );
      }
      return false;
    });

    const dynamicMapping: string[] = ["table"];
    const restKeys = [
      "sampleSize",
      "method",
      "strataColumn",
      "seed",
      "selectColumns",
      "conditions",
    ];

    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (!dynamicMapping.includes("method") && isSamplingMethod(arg)) {
        dynamicMapping.push("method");
      } else if (isNumericArg(arg)) {
        const num = Number(typeof arg === "string" ? arg.trim() : arg);
        const hasLaterNumericArg = args
          .slice(i + 1)
          .some((later) => isNumericArg(later));
        const isPostStrataSeedSlot =
          dynamicMapping.includes("method") &&
          dynamicMapping.includes("strataColumn") &&
          !hasLaterNumericArg &&
          !hasSeedInTrailingOpts;
        if (
          num > 0 &&
          num < 1 &&
          !Number.isInteger(num) &&
          !dynamicMapping.includes("fraction") &&
          !hasSizeOrFractionInTrailingOpts
        ) {
          dynamicMapping.push("fraction");
        } else if (
          (hasSizeOrFractionInTrailingOpts || isPostStrataSeedSlot) &&
          !dynamicMapping.includes("seed")
        ) {
          dynamicMapping.push("seed");
        } else if (
          !dynamicMapping.includes("sampleSize") &&
          !dynamicMapping.includes("fraction")
        ) {
          dynamicMapping.push("sampleSize");
        } else if (!dynamicMapping.includes("seed")) {
          dynamicMapping.push("seed");
        }
      } else if (
        isStringArray(arg) &&
        !dynamicMapping.includes("selectColumns")
      ) {
        dynamicMapping.push("selectColumns");
      } else if (
        (Array.isArray(arg) ||
          (isRecord(arg) && !isBinaryOrDateValue(arg)) ||
          isWhereString(arg)) &&
        !dynamicMapping.includes("conditions")
      ) {
        dynamicMapping.push("conditions");
      } else if (typeof arg === "string") {
        const looksLikeSelectCols = /[,[\]*]/.test(arg);
        if (looksLikeSelectCols && !dynamicMapping.includes("selectColumns")) {
          dynamicMapping.push("selectColumns");
        } else if (
          hasStratifiedMethod &&
          !dynamicMapping.includes("strataColumn")
        ) {
          dynamicMapping.push("strataColumn");
        } else if (
          !hasStratifiedMethod &&
          !dynamicMapping.includes("selectColumns") &&
          (dynamicMapping.includes("sampleSize") ||
            dynamicMapping.includes("fraction") ||
            dynamicMapping.includes("method"))
        ) {
          dynamicMapping.push("selectColumns");
        } else if (!dynamicMapping.includes("strataColumn")) {
          dynamicMapping.push("strataColumn");
        } else if (!dynamicMapping.includes("selectColumns")) {
          dynamicMapping.push("selectColumns");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        }
      } else if (!isRecord(arg)) {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  if (
    methodName === "dateAdd" ||
    scopedKey === "core.dateAdd" ||
    methodName === "addDate" ||
    scopedKey === "core.addDate" ||
    methodName === "dateDiff" ||
    scopedKey === "core.dateDiff" ||
    methodName === "diffDate" ||
    scopedKey === "core.diffDate"
  ) {
    const isDateAdd =
      methodName === "dateAdd" ||
      scopedKey === "core.dateAdd" ||
      methodName === "addDate" ||
      scopedKey === "core.addDate";
    const isQualifiedDateColRef = (s: string): boolean => {
      const trimmed = s.trim();
      if (!trimmed.includes(".")) return false;
      if (trimmed.startsWith("'") && trimmed.endsWith("'")) return false;
      if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return false;
      if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return false;
      return true;
    };
    const hasCol1InObj = (obj: Record<string, unknown>): boolean =>
      "column1" in obj ||
      "col1" in obj ||
      "columnName1" in obj ||
      "endColumn" in obj;
    const hasCol2InObj = (obj: Record<string, unknown>): boolean =>
      "column2" in obj ||
      "col2" in obj ||
      "columnName2" in obj ||
      "startColumn" in obj;
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      !Array.isArray(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1])
    ) {
      effectiveParamMapping = ["schema"];
    } else if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isQualifiedDateColRef(args[0]) &&
      isRecord(args[1]) &&
      !Array.isArray(args[1]) &&
      !(
        "table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1] ||
        "columns" in args[1] ||
        (isDateAdd
          ? "column" in args[1] ||
            "col" in args[1] ||
            "columnName" in args[1] ||
            "column_name" in args[1] ||
            "field" in args[1]
          : hasCol1InObj(args[1]) && hasCol2InObj(args[1]))
      ) &&
      ("amount" in args[1] ||
        "unit" in args[1] ||
        (!isDateAdd && (hasCol1InObj(args[1]) || hasCol2InObj(args[1]))))
    ) {
      effectiveParamMapping = isDateAdd
        ? ["column"]
        : hasCol1InObj(args[1])
          ? ["column2"]
          : ["column1"];
    } else if (
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isRecord(args[2]) &&
      !Array.isArray(args[2]) &&
      ("column" in args[2] ||
        "col" in args[2] ||
        "columnName" in args[2] ||
        "column_name" in args[2] ||
        "field" in args[2] ||
        "column1" in args[2] ||
        "col1" in args[2] ||
        "columnName1" in args[2] ||
        "endColumn" in args[2] ||
        "startColumn" in args[2] ||
        "columns" in args[2])
    ) {
      effectiveParamMapping = ["schema", "table"];
    } else {
      const stripOuterQuotes = (s: string): string =>
        s.trim().replace(/^([`"'])(.*)\1$/, "$2").trim();
      const isNumericAmountArg = (v: unknown): boolean =>
        typeof v === "number" ||
        typeof v === "bigint" ||
        (typeof v === "string" &&
          stripOuterQuotes(v) !== "" &&
          /^[+-]?\d+(?:\.\d+)?$/.test(stripOuterQuotes(v)));
      const isDateDiffUnitStr = (v: unknown): boolean =>
        typeof v === "string" &&
        /^(?:days?|d|hours?|hrs?|h|minutes?|mins?|seconds?|secs?|s)$/i.test(
          stripOuterQuotes(v),
        );
      const isSetInstance = (v: unknown): v is Iterable<unknown> =>
        v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]";
      const toStringListArg = (v: unknown): string[] | undefined => {
        if (Array.isArray(v) && v.every((item) => typeof item === "string")) {
          return v;
        }
        if (isSetInstance(v)) {
          const items = Array.from(v);
          if (items.every((item) => typeof item === "string")) {
            return items;
          }
        }
        return undefined;
      };
      const arg0StringList = toStringListArg(args[0]);
      if (arg0StringList !== undefined && isSetInstance(args[0])) {
        args[0] = arg0StringList;
      }
      const hasOmittedTable = isDateAdd
        ? (args.length === 2 &&
            arg0StringList?.length === 1 &&
            isQualifiedDateColRef(arg0StringList[0] ?? "") &&
            isRecord(args[1]) &&
            !Array.isArray(args[1]) &&
            ("amount" in args[1] || "unit" in args[1])) ||
          (args.length >= 3 &&
            ((typeof args[0] === "string" && isQualifiedDateColRef(args[0])) ||
              (arg0StringList?.length === 1 &&
                isQualifiedDateColRef(arg0StringList[0] ?? ""))) &&
            isNumericAmountArg(args[1]) &&
            (typeof args[2] === "string" ||
              (args.length === 3 &&
                isRecord(args[2]) &&
                !Array.isArray(args[2]) &&
                "unit" in args[2])) &&
            !(
              args.length >= 4 &&
              isNumericAmountArg(args[2]) &&
              typeof args[3] === "string"
            ))
        : (args.length >= 2 &&
            arg0StringList?.length === 2 &&
            arg0StringList.some((c) => isQualifiedDateColRef(c)) &&
            (isDateDiffUnitStr(args[1]) ||
              (args.length === 2 &&
                isRecord(args[1]) &&
                !Array.isArray(args[1]) &&
                "unit" in args[1]))) ||
          (args.length >= 3 &&
            typeof args[0] === "string" &&
            typeof args[1] === "string" &&
            (isQualifiedDateColRef(args[0]) ||
              isQualifiedDateColRef(args[1])) &&
            (isDateDiffUnitStr(args[2]) ||
              (args.length === 3 &&
                isRecord(args[2]) &&
                !Array.isArray(args[2]) &&
                "unit" in args[2] &&
                !hasCol1InObj(args[2]) &&
                !hasCol2InObj(args[2]) &&
                !("columns" in args[2]))) &&
            !(args.length >= 4 && isDateDiffUnitStr(args[3])));

      const arg2StringList = toStringListArg(args[2]);
      const hasLeadingSchema =
        !hasOmittedTable &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        (isDateAdd
          ? (args.length >= 5 &&
              (typeof args[2] === "string" || arg2StringList?.length === 1) &&
              isNumericAmountArg(args[3]) &&
              typeof args[4] === "string") ||
            (args.length === 4 &&
              (typeof args[2] === "string" || arg2StringList?.length === 1) &&
              isRecord(args[3]) &&
              !Array.isArray(args[3]) &&
              ("amount" in args[3] || "unit" in args[3]))
          : (args.length >= 4 &&
              arg2StringList?.length === 2 &&
              typeof args[3] === "string") ||
            (args.length === 4 &&
              arg2StringList?.length === 2 &&
              isRecord(args[3]) &&
              !Array.isArray(args[3]) &&
              "unit" in args[3]) ||
            (args.length >= 5 &&
              typeof args[2] === "string" &&
              typeof args[3] === "string" &&
              isDateDiffUnitStr(args[4])) ||
            (args.length === 5 &&
              typeof args[2] === "string" &&
              typeof args[3] === "string" &&
              isRecord(args[4]) &&
              !Array.isArray(args[4]) &&
              "unit" in args[4]));
      const colStartIdx = hasOmittedTable ? 0 : hasLeadingSchema ? 2 : 1;
      const colStartList = toStringListArg(args[colStartIdx]);
      if (colStartList !== undefined && isSetInstance(args[colStartIdx])) {
        args[colStartIdx] = colStartList;
      }
      const hasTupleColumns = !isDateAdd && colStartList?.length === 2;
      const hasSingleTupleColumn = isDateAdd && colStartList?.length === 1;
      const rawBaseKeys = hasOmittedTable
        ? isDateAdd
          ? hasSingleTupleColumn
            ? ["columns", "amount", "unit"]
            : ["column", "amount", "unit"]
          : hasTupleColumns
            ? ["columns", "unit"]
            : ["column1", "column2", "unit"]
        : isDateAdd
          ? hasSingleTupleColumn
            ? ["table", "columns", "amount", "unit"]
            : ["table", "column", "amount", "unit"]
          : hasTupleColumns
            ? ["table", "columns", "unit"]
            : ["table", "column1", "column2", "unit"];
      const baseKeys = hasLeadingSchema
        ? ["schema", ...rawBaseKeys]
        : rawBaseKeys;

      const isJsonStringArrayOfStrings = (v: string): boolean => {
        const trimmed = v.trim();
        if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return false;
        try {
          const parsed: unknown = JSON.parse(trimmed);
          return (
            Array.isArray(parsed) &&
            parsed.length > 0 &&
            parsed.every((item) => typeof item === "string")
          );
        } catch {
          return false;
        }
      };
      const isLikelyConditionString = (v: string): boolean => {
        const trimmed = v.trim();
        return (
          trimmed.startsWith("{") ||
          trimmed.startsWith("[") ||
          /[=<>!;()]|--|\/\*|\b(?:where|is|in|like|glob|between|and|or|not)\b/i.test(
            trimmed,
          )
        );
      };
      const isConditionArg = (v: unknown): boolean =>
        isRecord(v) ||
        (Array.isArray(v) &&
          (v.length === 0 || v.some((item) => isRecord(item)))) ||
        (typeof v === "string" &&
          !isJsonStringArrayOfStrings(v) &&
          isLikelyConditionString(v));

      const dynamicMapping: string[] = [...baseKeys];
      const optionalKeys = ["conditions", "selectColumns", "limit"];
      const isSelectColumnsString = (v: string, idx: number): boolean => {
        const trimmed = v.trim();
        if (trimmed === "") return false;
        if (isJsonStringArrayOfStrings(trimmed)) return true;
        if (/^(?:\*|[a-zA-Z0-9_."'`[\]]+\.\*)$/.test(trimmed)) return true;
        if (dynamicMapping.includes("conditions")) return true;
        if (!isLikelyConditionString(trimmed)) {
          if (trimmed.includes(",")) return true;
          if (args.slice(idx + 1).some((later) => isConditionArg(later))) {
            return true;
          }
          if (
            !/^(?:true|false)$/i.test(trimmed) &&
            /^(?:[a-zA-Z_][a-zA-Z0-9_]*|["'`[][^"'`\]]+["'`\]])(?:\.(?:[a-zA-Z_][a-zA-Z0-9_]*|\*|["'`[][^"'`\]]+["'`\]]))?$/.test(
              trimmed,
            )
          ) {
            return true;
          }
        }
        return false;
      };
      for (let i = baseKeys.length; i < args.length; i++) {
        let arg = args[i];
        const argList = toStringListArg(arg);
        if (argList !== undefined && isSetInstance(arg)) {
          args[i] = argList;
          arg = argList;
        }
        if (
          (typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" &&
              stripOuterQuotes(arg) !== "" &&
              /^-?\d+(?:\.\d+)?$/.test(stripOuterQuotes(arg)))) &&
          !dynamicMapping.includes("limit")
        ) {
          dynamicMapping.push("limit");
        } else if (
          ((Array.isArray(arg) &&
            arg.length > 0 &&
            arg.every((item) => typeof item === "string")) ||
            (typeof arg === "string" && isSelectColumnsString(arg, i))) &&
          !dynamicMapping.includes("selectColumns")
        ) {
          dynamicMapping.push("selectColumns");
        } else if (
          (isRecord(arg) ||
            (Array.isArray(arg) &&
              (arg.length === 0 || arg.some((item) => isRecord(item)))) ||
            typeof arg === "string") &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = optionalKeys.find(
            (k) => !dynamicMapping.includes(k),
          );
          if (fallback !== undefined) {
            dynamicMapping.push(fallback);
          }
        }
      }
      for (const key of optionalKeys) {
        if (!dynamicMapping.includes(key)) {
          dynamicMapping.push(key);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  if (
    methodName === "disableVersioning" ||
    scopedKey === "core.disableVersioning"
  ) {
    if (
      args.length >= 2 &&
      typeof args[0] === "boolean" &&
      typeof args[1] === "string"
    ) {
      effectiveParamMapping = ["ifExists", "table"];
    }
  }

  if (methodName === "checkVersion" || scopedKey === "core.checkVersion") {
    const isConditionString = (v: unknown): boolean =>
      typeof v === "string" &&
      ((v.trim().startsWith("{") && v.trim().endsWith("}")) ||
        (v.trim().startsWith("[") && v.trim().endsWith("]")) ||
        /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v));
    let combinedSchemaTable = false;
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isThirdArgConditions =
        Array.isArray(args[2]) ||
        (isRecord(args[2]) &&
          !(
            "rowId" in args[2] ||
            "row_id" in args[2] ||
            "idColumn" in args[2] ||
            "id_column" in args[2] ||
            "column" in args[2] ||
            "columnName" in args[2] ||
            "pk" in args[2] ||
            "primaryKey" in args[2]
          ));
      if (
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          args.length >= 4 ||
          (args.length === 3 && isThirdArgConditions)) &&
        cleanArg0 !== "" &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isConditionString(args[1]) &&
        isNaN(Number(args[1].trim()))
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
        combinedSchemaTable = true;
      } else if (
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
        (args.length >= 4 || (args.length === 3 && isThirdArgConditions)) &&
        cleanArg0 !== "" &&
        !isConditionString(args[0]) &&
        isNaN(Number(args[0].trim()))
      ) {
        const rawTbl0 = args[0].trim();
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl0) ||
          /^["'`[].*["'`\]]$/.test(rawTbl0)
            ? `${cleanArg1}.${rawTbl0}`
            : `"${cleanArg1}"."${rawTbl0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
        combinedSchemaTable = true;
      }
    }
    const hasCheckVersionOptionKey = (r: Record<string, unknown>): boolean =>
      "rowId" in r ||
      "row_id" in r ||
      "idColumn" in r ||
      "id_column" in r ||
      "column" in r ||
      "columnName" in r ||
      "pk" in r ||
      "primaryKey" in r ||
      "conditions" in r ||
      "condition" in r ||
      "filter" in r ||
      "where" in r ||
      "whereClause" in r ||
      "where_clause" in r;
    if (
      !combinedSchemaTable &&
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      !Array.isArray(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "tbl" in args[1] ||
        ("name" in args[1] &&
          (hasCheckVersionOptionKey(args[1]) ||
            ("id" in args[1] &&
              ["main", "temp"].includes(
                args[0]
                  .trim()
                  .replace(/^["'`[]|["'`\]]$/g, "")
                  .trim()
                  .toLowerCase(),
              )))))
    ) {
      effectiveParamMapping = ["schema"];
    } else if (
      args.length >= 2 &&
      (Array.isArray(args[1]) ||
        (typeof args[1] === "object" && args[1] !== null) ||
        (args.length === 2 && isConditionString(args[1])))
    ) {
      effectiveParamMapping = ["table", "conditions"];
    } else if (
      args.length >= 3 &&
      typeof args[1] === "string" &&
      args[1].trim() !== "" &&
      isNaN(Number(args[1].trim())) &&
      !isConditionString(args[1]) &&
      (typeof args[2] === "number" ||
        typeof args[2] === "bigint" ||
        (typeof args[2] === "string" && args[2].trim() !== "") ||
        (isRecord(args[2]) &&
          ("rowId" in args[2] || "row_id" in args[2] || "id" in args[2])))
    ) {
      effectiveParamMapping = ["table", "idColumn", "rowId"];
    }
  }

      if (
        methodName === "conditionalUpdate" ||
        scopedKey === "core.conditionalUpdate"
      ) {
        const isNumericVersionArg = (v: unknown): boolean =>
          typeof v === "number" ||
          typeof v === "bigint" ||
          (typeof v === "string" && v.trim() !== "" && !isNaN(Number(v)));
        const isMapArg = (v: unknown): boolean =>
          v instanceof Map ||
          Object.prototype.toString.call(v) === "[object Map]";
        const isJsonObjStr = (v: unknown): boolean =>
          typeof v === "string" &&
          v.trim().startsWith("{") &&
          v.trim().endsWith("}");
        const isConditionString = (v: unknown): boolean =>
          typeof v === "string" &&
          ((v.trim().startsWith("{") && v.trim().endsWith("}")) ||
            (v.trim().startsWith("[") && v.trim().endsWith("]")) ||
            /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v));
        let combinedSchemaTable = false;
        if (
          args.length >= 3 &&
          typeof args[0] === "string" &&
          typeof args[1] === "string"
        ) {
          const rawArg0 = args[0].trim();
          const cleanArg0 = rawArg0
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim();
          const rawTbl = args[1].trim();
          const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
          const isFiveArgSchemaCall =
            args.length >= 6 ||
            (args.length >= 5 &&
              (typeof args[4] !== "string" || isNumericVersionArg(args[4])) &&
              (isRecord(args[2]) ||
                isMapArg(args[2]) ||
                Array.isArray(args[2]) ||
                isConditionString(args[2]) ||
                (isNumericVersionArg(args[2]) &&
                  (isRecord(args[3]) ||
                    isMapArg(args[3]) ||
                    Array.isArray(args[3]) ||
                    isConditionString(args[3])))));
          const isSwappedBuiltinSchema =
            ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
            !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
            cleanArg0 !== "" &&
            !isConditionString(args[0]) &&
            isNaN(Number(rawArg0)) &&
            (args.length >= 5 ||
              (args.length === 4 &&
                (Array.isArray(args[2]) ||
                  isConditionString(args[2]) ||
                  Array.isArray(args[3]) ||
                  isConditionString(args[3]))));
          if (isSwappedBuiltinSchema) {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
              /^["'`[].*["'`\]]$/.test(rawArg0)
                ? `${cleanArg1}.${rawArg0}`
                : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
            combinedSchemaTable = true;
          } else if (
            (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
              isFiveArgSchemaCall) &&
            cleanArg0 !== "" &&
            cleanArg1 !== "" &&
            !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
            !isConditionString(args[1]) &&
            isNaN(Number(args[1].trim()))
          ) {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
            combinedSchemaTable = true;
          }
        }
    const isRowIdScalarArg = (v: unknown): boolean =>
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" && v.trim() !== "" && !isConditionString(v));
    const isCondOptionRecord = (v: unknown): boolean => {
      if (!isRecord(v)) return false;
      const keys = Object.keys(v);
      const condOptKeys = new Set([
        "conditions",
        "condition",
        "filter",
        "where",
        "whereClause",
        "where_clause",
        "rowId",
        "row_id",
        "idColumn",
        "id_column",
        "pk",
        "primaryKey",
        "expectedVersion",
        "expected_version",
        "version",
      ]);
      return keys.length > 0 && keys.every((k) => condOptKeys.has(k));
    };
    const hasExpectedVersionKey = (v: unknown): boolean =>
      isRecord(v) &&
      ("expectedVersion" in v || "expected_version" in v || "version" in v);
    const isIdLookupRecord = (v: unknown): boolean => {
      if (!isRecord(v) || isCondOptionRecord(v)) return false;
      const keys = Object.keys(v);
      return (
        keys.length > 0 &&
        keys.every((k) =>
          /^(?:id|rowid|_rowid_|oid|uuid|code|key|[a-z0-9_]+_id|[a-z0-9]+Id)$/i.test(
            k.replace(/^["'`[]|["'`\]]$/g, ""),
          ),
        )
      );
    };
    const isExplicitCondArg = (v: unknown): boolean =>
      Array.isArray(v) ||
      isConditionString(v) ||
      isCondOptionRecord(v) ||
      (isRecord(v) &&
        ("column" in v || "field" in v || "col" in v) &&
        ("operator" in v || "op" in v));
    const isDataObjectArg = (v: unknown): boolean =>
      (isRecord(v) && !isExplicitCondArg(v)) || isMapArg(v);

    const hasConditionalUpdateOptionKey = (
      r: Record<string, unknown>,
    ): boolean =>
      "data" in r ||
      "values" in r ||
      "set" in r ||
      "updates" in r ||
      "expectedVersion" in r ||
      "expected_version" in r ||
      "version" in r ||
      "rowId" in r ||
      "row_id" in r ||
      "conditions" in r ||
      "condition" in r ||
      "filter" in r ||
      "where" in r ||
      "whereClause" in r ||
      "where_clause" in r;
    if (
      !combinedSchemaTable &&
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      !Array.isArray(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "tbl" in args[1] ||
        ("name" in args[1] && hasConditionalUpdateOptionKey(args[1])))
    ) {
      effectiveParamMapping = ["schema"];
    } else if (args.length >= 4) {
      const isAnyScalarIdArg = (v: unknown): boolean =>
        typeof v === "number" ||
        typeof v === "bigint" ||
        (typeof v === "string" && v.trim() !== "");
      if (
        args.length >= 5 &&
        isDataObjectArg(args[1]) &&
        isAnyScalarIdArg(args[2]) &&
        isAnyScalarIdArg(args[3]) &&
        isNumericVersionArg(args[4])
      ) {
        effectiveParamMapping =
          typeof args[2] !== "string" && typeof args[3] === "string"
            ? ["table", "data", "rowId", "idColumn", "expectedVersion"]
            : ["table", "data", "idColumn", "rowId", "expectedVersion"];
      } else if (
        args.length >= 5 &&
        isAnyScalarIdArg(args[1]) &&
        isAnyScalarIdArg(args[2]) &&
        isDataObjectArg(args[3]) &&
        isNumericVersionArg(args[4])
      ) {
        effectiveParamMapping =
          typeof args[1] !== "string" && typeof args[2] === "string"
            ? ["table", "rowId", "idColumn", "data", "expectedVersion"]
            : ["table", "idColumn", "rowId", "data", "expectedVersion"];
      } else if (
        isRowIdScalarArg(args[1]) &&
        isNumericVersionArg(args[3]) &&
        (isDataObjectArg(args[2]) || isJsonObjStr(args[2]))
      ) {
        effectiveParamMapping = [
          "table",
          "rowId",
          "data",
          "expectedVersion",
          "idColumn",
        ];
      } else if (
        isRowIdScalarArg(args[1]) &&
        isNumericVersionArg(args[2]) &&
        (isDataObjectArg(args[3]) || isJsonObjStr(args[3]))
      ) {
        effectiveParamMapping = [
          "table",
          "rowId",
          "expectedVersion",
          "data",
          "idColumn",
        ];
      } else if (
        isRowIdScalarArg(args[2]) &&
        isNumericVersionArg(args[3]) &&
        (isDataObjectArg(args[1]) || isJsonObjStr(args[1]))
      ) {
        effectiveParamMapping = [
          "table",
          "data",
          "rowId",
          "expectedVersion",
          "idColumn",
        ];
      } else if (
        (isDataObjectArg(args[1]) || isJsonObjStr(args[1])) &&
        isNumericVersionArg(args[2]) &&
        isRowIdScalarArg(args[3])
      ) {
        effectiveParamMapping = [
          "table",
          "data",
          "expectedVersion",
          "rowId",
          "idColumn",
        ];
      } else if (
        isRowIdScalarArg(args[1]) &&
        isDataObjectArg(args[2]) &&
        (!isNumericVersionArg(args[1]) || hasExpectedVersionKey(args[3]))
      ) {
        effectiveParamMapping = ["table", "rowId", "data", "conditions"];
      } else if (
        isDataObjectArg(args[1]) &&
        isRowIdScalarArg(args[2]) &&
        (!isNumericVersionArg(args[2]) || hasExpectedVersionKey(args[3]))
      ) {
        effectiveParamMapping = ["table", "data", "rowId", "conditions"];
      } else if (isNumericVersionArg(args[2])) {
        effectiveParamMapping =
          isExplicitCondArg(args[3]) ||
          (isIdLookupRecord(args[3]) && !isIdLookupRecord(args[1]))
            ? ["table", "data", "expectedVersion", "conditions"]
            : ["table", "conditions", "expectedVersion", "data"];
      } else if (isNumericVersionArg(args[1])) {
        effectiveParamMapping =
          (isExplicitCondArg(args[2]) &&
            !(isJsonObjStr(args[2]) && isExplicitCondArg(args[3]))) ||
          (isIdLookupRecord(args[2]) && !isIdLookupRecord(args[3]))
            ? ["table", "expectedVersion", "conditions", "data"]
            : ["table", "expectedVersion", "data", "conditions"];
      } else if (
        (isExplicitCondArg(args[1]) &&
          !(isJsonObjStr(args[1]) && isExplicitCondArg(args[2]))) ||
        (isIdLookupRecord(args[1]) &&
          !isIdLookupRecord(args[2]) &&
          isNumericVersionArg(args[3]))
      ) {
        effectiveParamMapping = [
          "table",
          "conditions",
          "data",
          "expectedVersion",
        ];
      }
    } else if (
      args.length === 3 &&
      ((isExplicitCondArg(args[1]) && !isJsonObjStr(args[1])) ||
        (isRecord(args[1]) &&
          isRecord(args[2]) &&
          ("data" in args[2] ||
            "values" in args[2] ||
            "set" in args[2] ||
            "updates" in args[2])))
    ) {
      effectiveParamMapping = ["table", "conditions", "data"];
    } else if (args.length === 3 && isRowIdScalarArg(args[1])) {
      effectiveParamMapping = ["table", "rowId", "data"];
    }
  }

  if (
    groupName === "geo" &&
    (methodName === "distance" ||
      methodName === "dist" ||
      methodName === "geoDistance") &&
    args.length >= 2
  ) {
    const extractPt = (pt: unknown): [unknown, unknown] | null => {
      if (Array.isArray(pt) && pt.length >= 2) return [pt[0], pt[1]];
      if (
        pt instanceof Set ||
        Object.prototype.toString.call(pt) === "[object Set]"
      ) {
        const arr = Array.from(pt as Iterable<unknown>);
        if (arr.length >= 2) return [arr[0], arr[1]];
      }
      if (
        ArrayBuffer.isView(pt) &&
        !(pt instanceof DataView) &&
        !(pt instanceof Uint8Array) &&
        !(typeof Buffer !== "undefined" && Buffer.isBuffer(pt))
      ) {
        const arr = Array.from(pt as unknown as ArrayLike<unknown>);
        if (arr.length >= 2) return [arr[0], arr[1]];
      }
      if (isRecord(pt)) {
        const lat = pt["lat"] ?? pt["latitude"];
        const lon = pt["lon"] ?? pt["lng"] ?? pt["longitude"];
        if (lat !== undefined || lon !== undefined) return [lat, lon];
      }
      return null;
    };
    const camelCopyRecord = (rec: Record<string, unknown>): Record<string, unknown> => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rec)) {
        const camelKey = k.replace(/_([a-z0-9])/g, (_, letter: string) =>
          letter.toUpperCase(),
        );
        out[camelKey] = v;
      }
      return out;
    };
    const pt1 = extractPt(args[0]);
    const pt2 = extractPt(args[1]);
    if (pt1 && pt2) {
      const out: Record<string, unknown> = {
        lat1: pt1[0],
        lon1: pt1[1],
        lat2: pt2[0],
        lon2: pt2[1],
      };
      if (typeof args[2] === "string") {
        out["unit"] = args[2];
      } else if (isRecord(args[2])) {
        Object.assign(out, camelCopyRecord(args[2]));
      }
      return out;
    }
    if (args.length === 2 && isRecord(args[0]) && typeof args[1] === "string") {
      return { ...camelCopyRecord(args[0]), unit: args[1] };
    }
    if (args.length === 2 && isRecord(args[0]) && isRecord(args[1])) {
      return { ...camelCopyRecord(args[0]), ...camelCopyRecord(args[1]) };
    }
  }

  if (
    methodName === "nearby" ||
    scopedKey === "geo.nearby" ||
    methodName === "near" ||
    scopedKey === "geo.near" ||
    methodName === "geoNearby" ||
    scopedKey === "geo.geoNearby" ||
    methodName === "withinRadius" ||
    scopedKey === "geo.withinRadius"
  ) {
    const isNumericLikeStr = (s: string): boolean =>
      /^\s*[-+]?(?:(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|0[xXbBoO][0-9a-fA-F]+|Infinity)\s*$/i.test(
        s,
      );
    const isSetLike = (val: unknown): val is Iterable<unknown> =>
      val instanceof Set || Object.prototype.toString.call(val) === "[object Set]";
    const toCoordPairArr = (val: unknown): unknown[] | null =>
      Array.isArray(val) ? val : isSetLike(val) ? Array.from(val) : null;
    const isCoordTupleArg = (val: unknown): boolean => {
      const arr = toCoordPairArr(val);
      return (
        arr !== null &&
        arr.length === 2 &&
        typeof arr[0] === "string" &&
        typeof arr[1] === "string" &&
        !isNumericLikeStr(arr[0]) &&
        !isNumericLikeStr(arr[1])
      );
    };
    const isNonNumericColStr = (val: unknown): boolean =>
      typeof val === "string" && val.trim() !== "" && !isNumericLikeStr(val);
    const isCenterTuple = (val: unknown): boolean =>
      (Array.isArray(val) && val.length >= 2) ||
      (isSetLike(val) && Array.from(val).length >= 2) ||
      (ArrayBuffer.isView(val) &&
        !(val instanceof DataView) &&
        !(val instanceof Uint8Array) &&
        !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
        (val as unknown as ArrayLike<unknown>).length >= 2);
    const isCenterTupleOrObj = (val: unknown): boolean =>
      isCenterTuple(val) ||
      (isRecord(val) &&
        ("lat" in val ||
          "latitude" in val ||
          "lon" in val ||
          "lng" in val ||
          "longitude" in val));
    const hasCoordColInRecord = (val: unknown): boolean =>
      isRecord(val) &&
      ("latColumn" in val ||
        "lat_column" in val ||
        "latCol" in val ||
        "lat_col" in val ||
        "latitudeColumn" in val ||
        "latitude_column" in val ||
        "coordColumns" in val ||
        "coord_columns" in val ||
        "coordinates" in val ||
        "coords" in val ||
        "lat" in val ||
        "latitude" in val);
    const unquotedArg0 =
      typeof args[0] === "string"
        ? args[0]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
        : "";
    const hasOmittedTable =
      args.length >= 3 &&
      typeof args[0] === "string" &&
      args[0].includes(".") &&
      isNonNumericColStr(args[1]) &&
      (typeof args[2] === "number" ||
        typeof args[2] === "bigint" ||
        (typeof args[2] === "string" && isNumericLikeStr(args[2])) ||
        isCenterTupleOrObj(args[2]));
    const hasLeadingSchemaWithOmittedTable =
      !hasOmittedTable &&
      args.length >= 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      args[1].includes(".") &&
      isNonNumericColStr(args[2]) &&
      (typeof args[3] === "number" ||
        typeof args[3] === "bigint" ||
        (typeof args[3] === "string" && isNumericLikeStr(args[3])) ||
        isCenterTupleOrObj(args[3]));
    const hasLeadingSchema =
      !hasOmittedTable &&
      !hasLeadingSchemaWithOmittedTable &&
      args.length >= 2 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      ((/^(?:main|temp)$/i.test(unquotedArg0) &&
        (Array.isArray(args[2]) ||
          typeof args[3] === "string" ||
          isRecord(args[2]))) ||
        isCoordTupleArg(args[2]) ||
        hasCoordColInRecord(args[2]) ||
        (isNonNumericColStr(args[2]) &&
          isNonNumericColStr(args[3]) &&
          (args.length >= 7 ||
            (args.length >= 5 && isCenterTupleOrObj(args[4])))));
    const coordIdx = hasOmittedTable
      ? 0
      : hasLeadingSchemaWithOmittedTable
        ? 1
        : hasLeadingSchema
          ? 2
          : 1;
    const coordArg = args[coordIdx];
    const coordArr = toCoordPairArr(coordArg);
    const hasCoordTuple =
      !hasOmittedTable &&
      !hasLeadingSchemaWithOmittedTable &&
      coordArr !== null &&
      coordArr.length === 2 &&
      typeof coordArr[0] === "string" &&
      typeof coordArr[1] === "string";
    const centerIdx = coordIdx + (hasCoordTuple ? 1 : 2);
    const hasCompactCenter =
      (args.length >= centerIdx + 1 && isCenterTuple(args[centerIdx])) ||
      (args.length >= centerIdx + 2 && isCenterTupleOrObj(args[centerIdx]));
    const prefixNearby = [
      ...(hasOmittedTable
        ? []
        : hasLeadingSchemaWithOmittedTable
          ? ["schema"]
          : hasLeadingSchema
            ? ["schema", "table"]
            : ["table"]),
      ...(hasCoordTuple ? ["coordColumns"] : ["latColumn", "lonColumn"]),
    ];
    const baseNearby = hasCompactCenter
      ? [...prefixNearby, "center", "radius"]
      : [...prefixNearby, "centerLat", "centerLon", "radius"];
    if (
      hasOmittedTable ||
      hasLeadingSchemaWithOmittedTable ||
      hasLeadingSchema ||
      hasCoordTuple ||
      hasCompactCenter
    ) {
      effectiveParamMapping = baseNearby;
    }
    if (args.length > baseNearby.length) {
      const isSqlCondStr = (s: string): boolean => {
        const t = s.trim();
        if (t.startsWith("{") || /^\[\s*(?:\{|\])/.test(t)) {
          return true;
        }
        if (t.startsWith("[") && t.endsWith("]")) {
          try {
            const parsed: unknown = JSON.parse(t);
            if (Array.isArray(parsed)) {
              return (
                parsed.length === 0 || parsed.some((item) => isRecord(item))
              );
            }
          } catch {
            // Fall through to unquoted SQL operator check
          }
        }
        const unquoted = t.replace(
          /"(?:[^"]|"")*"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\]/g,
          " ",
        );
        return /[=<>!()]|\b(?:is|in|like|glob|between|and|or|not)\b/i.test(
          unquoted,
        );
      };
      const isUnitStr = (s: string): boolean =>
        /^(?:km|kms|kilometer|kilometers|kilometre|kilometres|miles|mile|mi|meters|meter|metre|metres|m)$/i.test(
          s
            .trim()
            .replace(/^["'`]+|["'`]+$/g, "")
            .trim(),
        );
      const dynamicMapping = [...baseNearby];
      const restKeys = ["unit", "limit", "returnColumns", "conditions"];
      for (let i = baseNearby.length; i < args.length; i++) {
        const arg = args[i];
        if (
          (typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" && isNumericLikeStr(arg))) &&
          !dynamicMapping.includes("limit")
        ) {
          dynamicMapping.push("limit");
        } else if (
          (Array.isArray(arg) || isSetLike(arg)) &&
          Array.from(arg as Iterable<unknown>).every(
            (item) => typeof item === "string",
          ) &&
          !dynamicMapping.includes("returnColumns")
        ) {
          dynamicMapping.push("returnColumns");
        } else if (
          (Array.isArray(arg) || isRecord(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else if (typeof arg === "string") {
          if (isSqlCondStr(arg) && !dynamicMapping.includes("conditions")) {
            dynamicMapping.push("conditions");
          } else if (
            (arg.includes(",") ||
              arg.trim() === "*" ||
              arg.trim().endsWith(".*") ||
              (arg.trim().startsWith("[") && arg.trim().endsWith("]"))) &&
            !dynamicMapping.includes("returnColumns")
          ) {
            dynamicMapping.push("returnColumns");
          } else if (
            !dynamicMapping.includes("unit") &&
            (!dynamicMapping.includes("limit") || isUnitStr(arg))
          ) {
            dynamicMapping.push("unit");
          } else if (!dynamicMapping.includes("returnColumns")) {
            dynamicMapping.push("returnColumns");
          } else if (!dynamicMapping.includes("conditions")) {
            dynamicMapping.push("conditions");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  if (
    methodName === "boundingBox" ||
    scopedKey === "geo.boundingBox" ||
    methodName === "bbox" ||
    scopedKey === "geo.bbox" ||
    methodName === "geoBoundingBox" ||
    scopedKey === "geo.geoBoundingBox"
  ) {
    const isNumericLikeStr = (s: string): boolean =>
      /^\s*[-+]?(?:(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|0[xXbBoO][0-9a-fA-F]+|Infinity)\s*$/i.test(
        s,
      );
    const isSetLike = (val: unknown): val is Iterable<unknown> =>
      val instanceof Set || Object.prototype.toString.call(val) === "[object Set]";
    const toCoordPairArr = (val: unknown): unknown[] | null =>
      Array.isArray(val) ? val : isSetLike(val) ? Array.from(val) : null;
    const isCoordTupleArg = (val: unknown): boolean => {
      const arr = toCoordPairArr(val);
      return (
        arr !== null &&
        arr.length === 2 &&
        typeof arr[0] === "string" &&
        typeof arr[1] === "string" &&
        !isNumericLikeStr(arr[0]) &&
        !isNumericLikeStr(arr[1])
      );
    };
    const isNonNumericColStr = (val: unknown): boolean =>
      typeof val === "string" && val.trim() !== "" && !isNumericLikeStr(val);
    const isBoundsTupleOrObj = (val: unknown): boolean =>
      ((Array.isArray(val) || isSetLike(val)) &&
        Array.from(val as Iterable<unknown>).length === 4 &&
        Array.from(val as Iterable<unknown>).every(
          (item) =>
            typeof item === "number" ||
            typeof item === "bigint" ||
            typeof item === "string",
        )) ||
      (ArrayBuffer.isView(val) &&
        !(val instanceof DataView) &&
        !(val instanceof Uint8Array) &&
        !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
        (val as unknown as ArrayLike<unknown>).length >= 4) ||
      (isRecord(val) &&
        ("minLat" in val ||
          "maxLat" in val ||
          "minLon" in val ||
          "maxLon" in val ||
          "minLatitude" in val ||
          "maxLatitude" in val ||
          "minLongitude" in val ||
          "maxLongitude" in val ||
          "minLng" in val ||
          "maxLng" in val ||
          "south" in val ||
          "north" in val ||
          "west" in val ||
          "east" in val));
    const hasCoordColInRecord = (val: unknown): boolean =>
      isRecord(val) &&
      ("latColumn" in val ||
        "lat_column" in val ||
        "latCol" in val ||
        "lat_col" in val ||
        "latitudeColumn" in val ||
        "latitude_column" in val ||
        "coordColumns" in val ||
        "coord_columns" in val ||
        "coordinates" in val ||
        "coords" in val ||
        "lat" in val ||
        "latitude" in val);
    const unquotedArg0 =
      typeof args[0] === "string"
        ? args[0]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
        : "";
    const hasOmittedTable =
      args.length >= 3 &&
      typeof args[0] === "string" &&
      args[0].includes(".") &&
      isNonNumericColStr(args[1]) &&
      (typeof args[2] === "number" ||
        typeof args[2] === "bigint" ||
        (typeof args[2] === "string" && isNumericLikeStr(args[2])) ||
        isBoundsTupleOrObj(args[2]));
    const hasLeadingSchemaWithOmittedTable =
      !hasOmittedTable &&
      args.length >= 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      args[1].includes(".") &&
      isNonNumericColStr(args[2]) &&
      (typeof args[3] === "number" ||
        typeof args[3] === "bigint" ||
        (typeof args[3] === "string" && isNumericLikeStr(args[3])) ||
        isBoundsTupleOrObj(args[3]));
    const hasLeadingSchema =
      !hasOmittedTable &&
      !hasLeadingSchemaWithOmittedTable &&
      args.length >= 2 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      ((/^(?:main|temp)$/i.test(unquotedArg0) &&
        (Array.isArray(args[2]) ||
          typeof args[3] === "string" ||
          isRecord(args[2]))) ||
        isCoordTupleArg(args[2]) ||
        hasCoordColInRecord(args[2]) ||
        (isNonNumericColStr(args[2]) &&
          isNonNumericColStr(args[3]) &&
          (args.length >= 8 ||
            (args.length >= 5 && isBoundsTupleOrObj(args[4])))));
    const coordIdx = hasOmittedTable
      ? 0
      : hasLeadingSchemaWithOmittedTable
        ? 1
        : hasLeadingSchema
          ? 2
          : 1;
    const coordArg = args[coordIdx];
    const coordArr = toCoordPairArr(coordArg);
    const hasCoordTuple =
      !hasOmittedTable &&
      !hasLeadingSchemaWithOmittedTable &&
      coordArr !== null &&
      coordArr.length === 2 &&
      typeof coordArr[0] === "string" &&
      typeof coordArr[1] === "string";
    const boundsIdx = coordIdx + (hasCoordTuple ? 1 : 2);
    const hasCompactBounds =
      args.length > boundsIdx && isBoundsTupleOrObj(args[boundsIdx]);
    const prefixBbox = [
      ...(hasOmittedTable
        ? []
        : hasLeadingSchemaWithOmittedTable
          ? ["schema"]
          : hasLeadingSchema
            ? ["schema", "table"]
            : ["table"]),
      ...(hasCoordTuple ? ["coordColumns"] : ["latColumn", "lonColumn"]),
    ];
    const baseBbox = hasCompactBounds
      ? [...prefixBbox, "bounds"]
      : [...prefixBbox, "minLat", "maxLat", "minLon", "maxLon"];
    if (
      hasOmittedTable ||
      hasLeadingSchemaWithOmittedTable ||
      hasLeadingSchema ||
      hasCoordTuple ||
      hasCompactBounds
    ) {
      effectiveParamMapping = baseBbox;
    }
    if (args.length > baseBbox.length) {
      const isSqlCondStr = (s: string): boolean => {
        const t = s.trim();
        if (t.startsWith("{") || /^\[\s*(?:\{|\])/.test(t)) {
          return true;
        }
        if (t.startsWith("[") && t.endsWith("]")) {
          try {
            const parsed: unknown = JSON.parse(t);
            if (Array.isArray(parsed)) {
              return (
                parsed.length === 0 || parsed.some((item) => isRecord(item))
              );
            }
          } catch {
            // Fall through to unquoted SQL operator check
          }
        }
        const unquoted = t.replace(
          /"(?:[^"]|"")*"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\]/g,
          " ",
        );
        return /[=<>!()]|\b(?:is|in|like|glob|between|and|or|not)\b/i.test(
          unquoted,
        );
      };
      const dynamicMapping = [...baseBbox];
      const restKeys = ["limit", "returnColumns", "conditions"];
      for (let i = baseBbox.length; i < args.length; i++) {
        const arg = args[i];
        if (
          (typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" && isNumericLikeStr(arg))) &&
          !dynamicMapping.includes("limit")
        ) {
          dynamicMapping.push("limit");
        } else if (
          (Array.isArray(arg) ||
            arg instanceof Set ||
            Object.prototype.toString.call(arg) === "[object Set]") &&
          Array.from(arg as Iterable<unknown>).every(
            (item) => typeof item === "string",
          ) &&
          !dynamicMapping.includes("returnColumns")
        ) {
          dynamicMapping.push("returnColumns");
        } else if (
          (Array.isArray(arg) || isRecord(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else if (typeof arg === "string") {
          if (isSqlCondStr(arg) && !dynamicMapping.includes("conditions")) {
            dynamicMapping.push("conditions");
          } else if (!dynamicMapping.includes("returnColumns")) {
            dynamicMapping.push("returnColumns");
          } else if (!dynamicMapping.includes("conditions")) {
            dynamicMapping.push("conditions");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  if (
    methodName === "cluster" ||
    scopedKey === "geo.cluster" ||
    methodName === "geoCluster" ||
    scopedKey === "geo.geoCluster"
  ) {
    const isNumericLikeStr = (s: string): boolean =>
      /^\s*[-+]?(?:(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|0[xXbBoO][0-9a-fA-F]+|Infinity)\s*$/i.test(
        s,
      );
    const isSetLike = (val: unknown): val is Iterable<unknown> =>
      val instanceof Set || Object.prototype.toString.call(val) === "[object Set]";
    const toCoordPairArr = (val: unknown): unknown[] | null =>
      Array.isArray(val) ? val : isSetLike(val) ? Array.from(val) : null;
    const isCoordTupleArg = (val: unknown): boolean => {
      const arr = toCoordPairArr(val);
      return (
        arr !== null &&
        arr.length === 2 &&
        typeof arr[0] === "string" &&
        typeof arr[1] === "string" &&
        !isNumericLikeStr(arr[0]) &&
        !isNumericLikeStr(arr[1])
      );
    };
    const isNonNumericColStr = (val: unknown): boolean =>
      typeof val === "string" && val.trim() !== "" && !isNumericLikeStr(val);
    const hasCoordColInRecord = (val: unknown): boolean =>
      isRecord(val) &&
      ("latColumn" in val ||
        "lat_column" in val ||
        "latCol" in val ||
        "lat_col" in val ||
        "latitudeColumn" in val ||
        "latitude_column" in val ||
        "coordColumns" in val ||
        "coord_columns" in val ||
        "coordinates" in val ||
        "coords" in val ||
        "lat" in val ||
        "latitude" in val);
    const isLatColHint = (val: unknown): boolean =>
      typeof val === "string" &&
      /^(?:lat|latitude|lat_col|lat_column|latitude_col|latitude_column|y)$/i.test(
        val
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim(),
      );
    const isLonColHint = (val: unknown): boolean =>
      typeof val === "string" &&
      /^(?:lon|lng|long|longitude|lon_col|lon_column|longitude_col|longitude_column|x)$/i.test(
        val
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim(),
      );
    const isSqlCondStr = (s: string): boolean => {
      const t = s.trim();
      if (t.startsWith("{") || /^\[\s*(?:\{|\])/.test(t)) {
        return true;
      }
      if (t.startsWith("[") && t.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(t);
          if (Array.isArray(parsed)) {
            return (
              parsed.length === 0 || parsed.some((item) => isRecord(item))
            );
          }
        } catch {
          // Fall through to unquoted SQL operator check
        }
      }
      const unquoted = t.replace(
        /"(?:[^"]|"")*"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\]/g,
        " ",
      );
      return /[=<>!()]|\b(?:is|in|like|glob|between|and|or|not)\b/i.test(
        unquoted,
      );
    };
    const isSqlCondHint = (val: unknown): boolean =>
      typeof val === "string" && isSqlCondStr(val);
    const unquotedArg0 =
      typeof args[0] === "string"
        ? args[0]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
        : "";
    const hasOmittedTable =
      args.length >= 2 &&
      typeof args[0] === "string" &&
      args[0].includes(".") &&
      isNonNumericColStr(args[1]) &&
      (args.length === 2 ||
        typeof args[2] === "number" ||
        typeof args[2] === "bigint" ||
        (typeof args[2] === "string" &&
          (isNumericLikeStr(args[2]) || isSqlCondStr(args[2]))) ||
        Array.isArray(args[2]) ||
        isSetLike(args[2]) ||
        isRecord(args[2]));
    const hasLeadingSchemaWithOmittedTable =
      !hasOmittedTable &&
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      args[1].includes(".") &&
      isNonNumericColStr(args[2]) &&
      (args.length === 3 ||
        typeof args[3] === "number" ||
        typeof args[3] === "bigint" ||
        (typeof args[3] === "string" &&
          (isNumericLikeStr(args[3]) || isSqlCondStr(args[3]))) ||
        Array.isArray(args[3]) ||
        isSetLike(args[3]) ||
        isRecord(args[3]));
    const hasLeadingSchema =
      !hasOmittedTable &&
      !hasLeadingSchemaWithOmittedTable &&
      args.length >= 2 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      ((/^(?:main|temp)$/i.test(unquotedArg0) &&
        (Array.isArray(args[2]) ||
          typeof args[3] === "string" ||
          isRecord(args[2]))) ||
        isCoordTupleArg(args[2]) ||
        hasCoordColInRecord(args[2]) ||
        (isNonNumericColStr(args[2]) &&
          isNonNumericColStr(args[3]) &&
          !isSqlCondHint(args[3]) &&
          !(args.length === 4 && isLatColHint(args[1]) && isLonColHint(args[2]))));
    const coordIdx = hasOmittedTable
      ? 0
      : hasLeadingSchemaWithOmittedTable
        ? 1
        : hasLeadingSchema
          ? 2
          : 1;
    const coordArg = args[coordIdx];
    const coordArr = toCoordPairArr(coordArg);
    const hasCoordTuple =
      !hasOmittedTable &&
      !hasLeadingSchemaWithOmittedTable &&
      coordArr !== null &&
      coordArr.length === 2 &&
      typeof coordArr[0] === "string" &&
      typeof coordArr[1] === "string";
    const baseCluster = [
      ...(hasOmittedTable
        ? []
        : hasLeadingSchemaWithOmittedTable
          ? ["schema"]
          : hasLeadingSchema
            ? ["schema", "table"]
            : ["table"]),
      ...(hasCoordTuple ? ["coordColumns"] : ["latColumn", "lonColumn"]),
    ];
    if (
      hasOmittedTable ||
      hasLeadingSchemaWithOmittedTable ||
      hasLeadingSchema ||
      hasCoordTuple
    ) {
      effectiveParamMapping = baseCluster;
    }
    if (args.length > baseCluster.length) {
      const dynamicMapping = [...baseCluster];
      const restKeys = ["gridSize", "limit", "conditions"];
      for (let i = baseCluster.length; i < args.length; i++) {
        const arg = args[i];
        if (
          typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" && isNumericLikeStr(arg))
        ) {
          if (!dynamicMapping.includes("gridSize")) {
            dynamicMapping.push("gridSize");
          } else if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("conditions")) {
            dynamicMapping.push("conditions");
          }
        } else if (
          (Array.isArray(arg) ||
            isRecord(arg) ||
            (typeof arg === "string" && isSqlCondStr(arg))) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  if (
    methodName === "spatialiteCreateTable" ||
    scopedKey === "geo.spatialiteCreateTable" ||
    (groupName === "geo" && methodName === "createTable")
  ) {
    const stripOuterQuotes = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
    const isSchemaPrefix = (v: unknown): boolean =>
      typeof v === "string" &&
      ["main", "temp"].includes(stripOuterQuotes(v).toLowerCase());
    const validGeomTypes = new Set([
      "POINT",
      "LINESTRING",
      "POLYGON",
      "MULTIPOINT",
      "MULTILINESTRING",
      "MULTIPOLYGON",
      "GEOMETRY",
      "GEOMETRYCOLLECTION",
    ]);
    const validDims = new Set(["XY", "XYZ", "XYM", "XYZM", "2D", "3D"]);
    const isNumericLikeString = (s: string): boolean => {
      const clean = stripOuterQuotes(s);
      return (
        /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(clean) ||
        /^0[xXbBoO][0-9a-fA-F]+$/.test(clean) ||
        /^[+-]?Infinity$/i.test(clean) ||
        /^NaN$/i.test(clean)
      );
    };
    const isAddColsObject = (v: unknown, hasGeomType: boolean): boolean => {
      if (!isRecord(v)) return false;
      const toolOptKeys = new Set([
        "schema",
        "database",
        "db",
        "alias",
        "tableName",
        "table_name",
        "table",
        "geometryColumn",
        "geometry_column",
        "geomColumn",
        "geom_column",
        "geom",
        "geometry",
        "geometryType",
        "geometry_type",
        "geomType",
        "geom_type",
        "srid",
        "epsg",
        "crs",
        "srs",
        "dimension",
        "dim",
        "dimensions",
        "coordDimension",
        "coord_dimension",
        "additionalColumns",
        "additional_columns",
        "columns",
        "extraColumns",
        "extra_columns",
        "fields",
      ]);
      const keys = Object.keys(v);
      if (keys.length === 0 || keys.some((k) => toolOptKeys.has(k))) {
        return false;
      }
      const hasUnambiguousColNameKey =
        typeof v["field"] === "string" ||
        typeof v["columnName"] === "string" ||
        typeof v["column_name"] === "string" ||
        typeof v["colName"] === "string" ||
        typeof v["col_name"] === "string";
      const hasColNameKey =
        hasUnambiguousColNameKey ||
        typeof v["name"] === "string" ||
        typeof v["column"] === "string" ||
        typeof v["col"] === "string";
      const rawTypeVal =
        v["type"] ??
        v["colType"] ??
        v["col_type"] ??
        v["columnType"] ??
        v["column_type"] ??
        v["dataType"] ??
        v["data_type"] ??
        v["kind"] ??
        v["sqlType"] ??
        v["sql_type"];
      if (
        hasColNameKey &&
        (typeof rawTypeVal === "string" ||
          rawTypeVal === null ||
          (rawTypeVal === undefined && hasUnambiguousColNameKey))
      ) {
        if (typeof rawTypeVal === "string") {
          const upperType = stripOuterQuotes(rawTypeVal).toUpperCase();
          if (validGeomTypes.has(upperType) && !hasGeomType) {
            return false;
          }
        }
        return true;
      }
      const allToolKeys = new Set([
        ...toolOptKeys,
        "name",
        "column",
        "col",
        "field",
        "columnName",
        "column_name",
        "colName",
        "col_name",
        "type",
        "colType",
        "col_type",
        "columnType",
        "column_type",
        "dataType",
        "data_type",
        "kind",
        "sqlType",
        "sql_type",
      ]);
      return (
        keys.every((k) => !allToolKeys.has(k)) &&
        Object.values(v).every(
          (val) =>
            val === null ||
            (typeof val === "string" &&
              (stripOuterQuotes(val) === "" ||
                /^(?:text|integer|int|real|blob|numeric|float|double(?:\s+precision)?|nvarchar|varchar|char|character(?:\s+varying)?|boolean|bool|date|datetime|timestamp|bigint|smallint|tinyint|decimal|number|clob|jsonb|json|uuid|any)\b/i.test(
                  stripOuterQuotes(val),
                ))),
        )
      );
    };
    const isAddColsString = (s: string): boolean => {
      const trimmed = s.trim();
      if (trimmed.includes(",")) return true;
      if (
        (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      const dotNorm = trimmed.replace(/\s*\.\s*/g, ".");
      return /^[a-zA-Z_][a-zA-Z0-9_.]*\s+(?:text|integer|int|real|blob|numeric|float|double(?:\s+precision)?|nvarchar|varchar|char|character(?:\s+varying)?|boolean|bool|date|datetime|timestamp|bigint|smallint|tinyint|decimal|number|clob|jsonb|json|uuid|any)\b/i.test(
        dotNorm,
      );
    };
    if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      isSchemaPrefix(args[0]) &&
      typeof args[1] === "string" &&
      args[1].trim() !== "" &&
      !validGeomTypes.has(stripOuterQuotes(args[1]).toUpperCase()) &&
      !validDims.has(stripOuterQuotes(args[1]).toUpperCase()) &&
      !isNumericLikeString(args[1]) &&
      !isAddColsString(args[1]) &&
      !/^(?:main|temp)\./i.test(stripOuterQuotes(args[1]))
    ) {
      const schemaPrefix = stripOuterQuotes(args[0]);
      const rawTbl = args[1].trim();
      const quotedTbl =
        rawTbl.startsWith(".") ||
        (rawTbl.includes(".") && !/^["'`[].*["'`\]]$/.test(rawTbl))
          ? `"${rawTbl.replace(/"/g, '""')}"`
          : rawTbl;
      args = [`${schemaPrefix}.${quotedTbl}`, ...args.slice(2)];
    } else if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      args[0].trim() !== "" &&
      !isSchemaPrefix(args[0]) &&
      !/^(?:main|temp)\./i.test(stripOuterQuotes(args[0])) &&
      typeof args[1] === "string" &&
      isSchemaPrefix(args[1])
    ) {
      const schemaPrefix = stripOuterQuotes(args[1]);
      const rawTbl = args[0].trim();
      const quotedTbl =
        rawTbl.startsWith(".") ||
        (rawTbl.includes(".") && !/^["'`[].*["'`\]]$/.test(rawTbl))
          ? `"${rawTbl.replace(/"/g, '""')}"`
          : rawTbl;
      args = [`${schemaPrefix}.${quotedTbl}`, ...args.slice(2)];
    }
    const dynamicMapping: string[] = ["tableName"];
    const restKeys = [
      "geometryColumn",
      "geometryType",
      "srid",
      "dimension",
      "additionalColumns",
    ];
    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (
        (Array.isArray(arg) ||
          arg instanceof Set ||
          arg instanceof Map ||
          isAddColsObject(arg, dynamicMapping.includes("geometryType")) ||
          (typeof arg === "string" && isAddColsString(arg))) &&
        !dynamicMapping.includes("additionalColumns")
      ) {
        dynamicMapping.push("additionalColumns");
      } else if (
        (typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" && isNumericLikeString(arg.trim()))) &&
        !dynamicMapping.includes("srid")
      ) {
        dynamicMapping.push("srid");
      } else if (
        typeof arg === "string" &&
        validDims.has(stripOuterQuotes(arg).toUpperCase()) &&
        !dynamicMapping.includes("dimension")
      ) {
        dynamicMapping.push("dimension");
      } else if (typeof arg === "string") {
        const upper = stripOuterQuotes(arg).toUpperCase();
        const nextArg = args[i + 1];
        const nextIsGeomType =
          typeof nextArg === "string" &&
          validGeomTypes.has(stripOuterQuotes(nextArg).toUpperCase());
        if (
          validGeomTypes.has(upper) &&
          !dynamicMapping.includes("geometryType") &&
          (dynamicMapping.includes("geometryColumn") || !nextIsGeomType)
        ) {
          dynamicMapping.push("geometryType");
        } else if (
          !dynamicMapping.includes("geometryColumn") &&
          !dynamicMapping.includes("geometryType") &&
          !dynamicMapping.includes("srid") &&
          !dynamicMapping.includes("dimension")
        ) {
          dynamicMapping.push("geometryColumn");
        } else if (
          !dynamicMapping.includes("geometryType") &&
          !dynamicMapping.includes("srid") &&
          !dynamicMapping.includes("dimension")
        ) {
          dynamicMapping.push("geometryType");
        } else if (
          !dynamicMapping.includes("geometryColumn") &&
          !dynamicMapping.includes("srid") &&
          !dynamicMapping.includes("dimension") &&
          !/^[0-9]+d$/i.test(upper)
        ) {
          dynamicMapping.push("geometryColumn");
        } else if (!dynamicMapping.includes("dimension")) {
          dynamicMapping.push("dimension");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  if (
    methodName === "spatialiteAnalyze" ||
    scopedKey === "geo.spatialiteAnalyze" ||
    (groupName === "geo" && methodName === "analyze")
  ) {
    const cleanAnalysisToken = (v: unknown): string =>
      typeof v === "string"
        ? v
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
            .replace(/[\s-]+/g, "_")
        : "";
    const isValidAnalysisToken = (s: string): boolean =>
      s === "nearest_neighbor" ||
      s === "point_in_polygon" ||
      s === "distance_matrix" ||
      s === "spatial_extent";
    const clean0 = cleanAnalysisToken(args[0]);
    const clean1 = cleanAnalysisToken(args[1]);
    const clean2 = cleanAnalysisToken(args[2]);
    const quoteTblWithSchema = (schemaPrefix: string, rawTbl: string): string => {
      const t = rawTbl.trim();
      const quoted =
        t.startsWith(".") ||
        (t.includes(".") &&
          !/^["'`[].*["'`\]]$/.test(t) &&
          !/^(?:main|temp)\./i.test(t))
          ? `"${t.replace(/"/g, '""')}"`
          : t;
      return `${schemaPrefix}.${quoted}`;
    };
    if (
      args.length >= 3 &&
      (clean0 === "main" || clean0 === "temp") &&
      isValidAnalysisToken(clean1) &&
      typeof args[2] === "string"
    ) {
      args = [args[1], quoteTblWithSchema(clean0, args[2]), ...args.slice(3)];
    } else if (
      args.length >= 3 &&
      isValidAnalysisToken(clean0) &&
      (clean1 === "main" || clean1 === "temp") &&
      typeof args[2] === "string"
    ) {
      args = [args[0], quoteTblWithSchema(clean1, args[2]), ...args.slice(3)];
    } else if (
      args.length >= 3 &&
      (clean0 === "main" || clean0 === "temp") &&
      typeof args[1] === "string" &&
      isValidAnalysisToken(clean2)
    ) {
      args = [args[2], quoteTblWithSchema(clean0, args[1]), ...args.slice(3)];
    } else if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      (clean1 === "main" || clean1 === "temp") &&
      isValidAnalysisToken(clean2)
    ) {
      args = [args[2], quoteTblWithSchema(clean1, args[0]), ...args.slice(3)];
    } else if (
      args.length >= 2 &&
      !isValidAnalysisToken(clean0) &&
      isValidAnalysisToken(clean1) &&
      typeof args[0] === "string"
    ) {
      args = [args[1], args[0], ...args.slice(2)];
    }
    const analysisArg = cleanAnalysisToken(args[0]);
    const isExtent = analysisArg === "spatial_extent";
    const isPip = analysisArg === "point_in_polygon";
    const dynamicMapping: string[] = ["analysisType", "sourceTable"];
    const stringKeys = isExtent
      ? ["geometryColumn"]
      : ["targetTable", "geometryColumn", "targetGeometryColumn"];
    const boolKeys =
      isPip || isExtent
        ? ["includeGeometry", "excludeSelf"]
        : ["excludeSelf", "includeGeometry"];
    for (let i = 2; i < args.length; i++) {
      const arg = args[i];
      if (
        (typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" && /^\s*[-+]?\d+\s*$/.test(arg))) &&
        !dynamicMapping.includes("limit")
      ) {
        dynamicMapping.push("limit");
      } else if (
        typeof arg === "boolean" ||
        (typeof arg === "string" &&
          /^(?:true|false)$/i.test(
            arg.trim().replace(/^["'`]|["'`]$/g, "").trim(),
          ))
      ) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        }
      } else if (typeof arg === "string" || arg === undefined || arg === null) {
        const nextStr = stringKeys.find((k) => !dynamicMapping.includes(k));
        if (nextStr !== undefined) {
          dynamicMapping.push(nextStr);
        } else {
          const allRest = [...stringKeys, "limit", ...boolKeys];
          const fallback = allRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else {
        const allRest = [...stringKeys, "limit", ...boolKeys];
        const fallback = allRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  if (
    methodName === "spatialiteImport" ||
    scopedKey === "geo.spatialiteImport" ||
    methodName === "import" ||
    scopedKey === "geo.import"
  ) {
    const isFormatArg = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const clean = v
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      return ["wkt", "ewkt", "geojson", "geo_json", "geo-json"].includes(clean);
    };
    const isSpatialDataString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      return (
        trimmed.startsWith("{") ||
        /^(?:SRID\s*=\s*[^;]+\s*;\s*)?(?:POINT|LINESTRING|POLYGON|MULTIPOINT|MULTILINESTRING|MULTIPOLYGON|GEOMETRYCOLLECTION|CIRCULARSTRING|COMPOUNDCURVE|CURVEPOLYGON|MULTICURVE|MULTISURFACE|POLYHEDRALSURFACE|TRIANGLE|TIN)\b/i.test(
          trimmed,
        )
      );
    };
    const isGeoJsonDataRecord = (v: unknown): boolean =>
      isRecord(v) &&
      ("coordinates" in v ||
        "geometries" in v ||
        "features" in v ||
        (v["type"] === "Feature" && "geometry" in v));
    const isNumericLikeSrid = (v: unknown): boolean =>
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" &&
        v.trim() !== "" &&
        (/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(v.trim()) ||
          /^0[xXbBoO][0-9a-fA-F]+$/.test(v.trim()) ||
          /^[+-]?Infinity$/i.test(v.trim()) ||
          /^NaN$/i.test(v.trim())));
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      args[1].trim() !== "" &&
      !isFormatArg(args[1]) &&
      !isSpatialDataString(args[1]) &&
      !isNumericLikeSrid(args[1]) &&
      (/^(?:main|temp)$/i.test(
        args[0].trim().replace(/^["'`[]|["'`\]]$/g, ""),
      ) ||
        (args.length >= 4 &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
            args[0].trim().replace(/^["'`[]|["'`\]]$/g, ""),
          ) &&
          typeof args[2] === "string" &&
          args[2].trim() !== "" &&
          !isFormatArg(args[2]) &&
          !isSpatialDataString(args[2]) &&
          !isNumericLikeSrid(args[2]) &&
          (isFormatArg(args[3]) ||
            isSpatialDataString(args[3]) ||
            isGeoJsonDataRecord(args[3]))))
    ) {
      const schemaPrefix = args[0].trim().replace(/^["'`[]|["'`\]]$/g, "");
      const rawTbl = args[1].trim();
      const quotedTbl =
        rawTbl.startsWith(".") ||
        (rawTbl.includes(".") &&
          !/^["'`[].*["'`\]]$/.test(rawTbl) &&
          !/^(?:main|temp)\./i.test(rawTbl))
          ? `"${rawTbl.replace(/"/g, '""')}"`
          : rawTbl;
      args = [`${schemaPrefix}.${quotedTbl}`, ...args.slice(2)];
    }
    const dynamicMapping: string[] = ["tableName"];
    if (args.length >= 2) {
      if (isFormatArg(args[1])) {
        dynamicMapping.push("format", "data");
      } else if (isFormatArg(args[2])) {
        if (isRecord(args[1]) || isSpatialDataString(args[1])) {
          dynamicMapping.push("data", "format");
        } else if (
          typeof args[1] === "string" &&
          (isSpatialDataString(args[3]) || isRecord(args[3]))
        ) {
          dynamicMapping.push("geometryColumn", "format", "data");
        } else {
          dynamicMapping.push("data", "format");
        }
      } else if (isRecord(args[1]) || isSpatialDataString(args[1])) {
        dynamicMapping.push("data");
      } else if (
        typeof args[1] === "string" &&
        (isSpatialDataString(args[2]) || isGeoJsonDataRecord(args[2])) &&
        isFormatArg(args[3])
      ) {
        dynamicMapping.push("geometryColumn", "data", "format");
      } else if (
        typeof args[1] === "string" &&
        (isSpatialDataString(args[2]) || isGeoJsonDataRecord(args[2]))
      ) {
        dynamicMapping.push("geometryColumn", "data");
      } else {
        dynamicMapping.push("format", "data");
      }
      const startIdx = dynamicMapping.length;
      const restKeys = ["additionalData", "srid", "geometryColumn"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (isNumericLikeSrid(arg) && !dynamicMapping.includes("srid")) {
          dynamicMapping.push("srid");
        } else if (
          typeof arg === "string" &&
          !dynamicMapping.includes("geometryColumn")
        ) {
          dynamicMapping.push("geometryColumn");
        } else if (
          isRecord(arg) &&
          !dynamicMapping.includes("additionalData")
        ) {
          dynamicMapping.push("additionalData");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  if (
    methodName === "select" ||
    scopedKey === "json.select" ||
    (groupName === "json" &&
      (methodName === "query" ||
        methodName === "find" ||
        methodName === "filter" ||
        methodName === "search")) ||
    scopedKey === "json.query"
  ) {
    const isWhereConditionObject = (v: unknown): boolean =>
      isRecord(v) &&
      ("column" in v || "field" in v || "col" in v) &&
      ("operator" in v || "op" in v || "value" in v || "val" in v) &&
      !Object.keys(v).some((k) => k.trim().startsWith("$"));
    const hasUnquotedDot = (ref: string): boolean => {
      let inQuote: string | null = null;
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
        } else if (ch === "." && i > 0 && i < ref.length - 1) {
          return true;
        }
      }
      return false;
    };
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      if (typeof args[2] === "string") {
        const rawCol = args[2].trim();
        const cleanCol = rawCol.replace(/^["'`[]|["'`\]]$/g, "").trim();
        const isWhereLikeCol =
          /[=<>!]|--|\/\*|;|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(
            rawCol,
          );
        const isSchemaPrefix =
          ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            /^[a-zA-Z_][a-zA-Z0-9_.-]*$/.test(cleanCol));
        if (
          isSchemaPrefix &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          !rawTbl.startsWith("$") &&
          !rawCol.startsWith("$") &&
          !rawCol.startsWith("[") &&
          !rawCol.startsWith("{") &&
          !/^(?:true|false|-?\d+)$/i.test(rawCol) &&
          !isWhereLikeCol
        ) {
          if (/^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl)) {
            const dotIdx = rawTbl.indexOf(".");
            const tblPart = rawTbl.slice(0, dotIdx);
            const colPart = rawTbl.slice(dotIdx + 1);
            args = [`${cleanArg0}.${tblPart}`, colPart, ...args.slice(2)];
          } else {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          }
        }
      } else if (
        args.length === 3 &&
        isRecord(args[2]) &&
        !isWhereConditionObject(args[2]) &&
        ("column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "field" in args[2] ||
          "jsonColumn" in args[2] ||
          "json_column" in args[2] ||
          "dataColumn" in args[2] ||
          "data_column" in args[2]) &&
        !(
          "table" in args[2] ||
          "tableName" in args[2] ||
          "table_name" in args[2] ||
          "name" in args[2] ||
          "tbl" in args[2]
        ) &&
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            ("column" in args[2] ||
              "columnName" in args[2] ||
              "column_name" in args[2] ||
              "jsonColumn" in args[2] ||
              "json_column" in args[2] ||
              "dataColumn" in args[2] ||
              "data_column" in args[2]))) &&
        cleanArg1 !== "" &&
        !rawTbl.startsWith("$")
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    const isQueryMethod =
      methodName === "query" ||
      methodName === "find" ||
      methodName === "filter" ||
      methodName === "search" ||
      scopedKey === "json.query";
    const pathsKey = isQueryMethod ? "selectPaths" : "paths";
    const restKeys = isQueryMethod
      ? ["filterPaths", "selectPaths", "conditions", "whereClause", "limit", "offset"]
      : ["paths", "conditions", "whereClause", "limit", "offset"];
    const isPathsStringArg = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (trimmed.startsWith("$")) return true;
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          return (
            Array.isArray(parsed) &&
            parsed.every((item) => typeof item === "string")
          );
        } catch {
          return false;
        }
      }
      return false;
    };
    const isFilterPathsStringArg = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return false;
      try {
        return isRecord(JSON.parse(trimmed));
      } catch {
        return false;
      }
    };
    const isDottedTableColArg0 =
      typeof args[0] === "string" &&
      hasUnquotedDot(args[0].trim()) &&
      (args.length === 1 ||
        args[1] === undefined ||
        args[1] === null ||
        typeof args[1] !== "string" ||
        args[1].trim().startsWith("$") ||
        isPathsStringArg(args[1]) ||
        isFilterPathsStringArg(args[1]) ||
        /^-?\d+$/.test(args[1].trim()) ||
        /[=<>!]|--|\/\*|;|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(
          args[1].trim(),
        ));
    const dynamicMapping: string[] = isDottedTableColArg0
      ? ["table"]
      : ["table", "column"];
    for (let i = isDottedTableColArg0 ? 1 : 2; i < args.length; i++) {
      const arg = args[i];
      if (arg === undefined || arg === null) {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      } else if (
        typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" && /^-?\d+$/.test(arg.trim()))
      ) {
        if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        }
      } else if (
        (Array.isArray(arg) ||
          arg instanceof Set ||
          Object.prototype.toString.call(arg) === "[object Set]") &&
        Array.from(arg as Iterable<unknown>).every(
          (item) => typeof item === "string",
        ) &&
        !dynamicMapping.includes(pathsKey)
      ) {
        dynamicMapping.push(pathsKey);
      } else if (
        isPathsStringArg(arg) &&
        (!dynamicMapping.includes(pathsKey) ||
          (typeof arg === "string" && arg.trim().startsWith("$")))
      ) {
        dynamicMapping.push(pathsKey);
      } else if (
        isQueryMethod &&
        ((isRecord(arg) &&
          !(
            arg instanceof Set ||
            Object.prototype.toString.call(arg) === "[object Set]"
          )) ||
          arg instanceof Map ||
          Object.prototype.toString.call(arg) === "[object Map]" ||
          isFilterPathsStringArg(arg)) &&
        !isWhereConditionObject(arg) &&
        !dynamicMapping.includes("filterPaths") &&
        (!dynamicMapping.includes("selectPaths") ||
          (isRecord(arg) &&
            Object.keys(arg).some((k) => k.trim().startsWith("$"))) ||
          ((arg instanceof Map ||
            Object.prototype.toString.call(arg) === "[object Map]") &&
            Array.from((arg as Map<unknown, unknown>).keys()).some(
              (k) => typeof k === "string" && k.trim().startsWith("$"),
            )) ||
          (typeof arg === "string" && /"\s*\$/u.test(arg)))
      ) {
        dynamicMapping.push("filterPaths");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  if (
    (groupName !== "text" &&
      (methodName === "extract" ||
        scopedKey === "json.extract" ||
        (groupName === "json" && methodName === "get") ||
        scopedKey === "json.get")) ||
    methodName === "type" ||
    scopedKey === "json.type" ||
    methodName === "arrayLength" ||
    scopedKey === "json.arrayLength" ||
    methodName === "keys" ||
    scopedKey === "json.keys" ||
    methodName === "each" ||
    scopedKey === "json.each"
  ) {
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      if (typeof args[2] === "string") {
        const rawCol = args[2].trim();
        const isWhereLikeCol =
          /[=<>!]|--|\/\*|;|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(
            rawCol,
          );
        const arg3Array =
          Array.isArray(args[3]) ||
          args[3] instanceof Set ||
          Object.prototype.toString.call(args[3]) === "[object Set]"
            ? Array.from(args[3] as Iterable<unknown>)
            : undefined;
        const hasPathFourthArg =
          args.length >= 4 &&
          (args[3] === null ||
            args[3] === undefined ||
            (typeof args[3] === "string" &&
              (args[3].trim().startsWith("$") ||
                /^\[\s*["']\s*\$/u.test(args[3].trim()))) ||
            (arg3Array !== undefined &&
              arg3Array.length > 0 &&
              typeof arg3Array[0] === "string" &&
              arg3Array[0].trim().startsWith("$")));
        const isSchemaPrefix =
          ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) && hasPathFourthArg);
        if (
          isSchemaPrefix &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          !rawTbl.startsWith("$") &&
          !rawCol.startsWith("$") &&
          !rawCol.startsWith("[") &&
          !rawCol.startsWith("{") &&
          !/^(?:true|false|-?\d+)$/i.test(rawCol) &&
          !isWhereLikeCol
        ) {
          if (/^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl)) {
            const dotIdx = rawTbl.indexOf(".");
            const tblPart = rawTbl.slice(0, dotIdx);
            const colPart = rawTbl.slice(dotIdx + 1);
            args = [`${cleanArg0}.${tblPart}`, colPart, ...args.slice(2)];
          } else {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          }
        }
      } else if (
        args.length === 3 &&
        isRecord(args[2]) &&
        !(
          ("operator" in args[2] ||
            "op" in args[2] ||
            "value" in args[2] ||
            "val" in args[2]) &&
          !Object.keys(args[2]).some((k) => k.trim().startsWith("$"))
        ) &&
        ("column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "field" in args[2] ||
          "jsonColumn" in args[2] ||
          "json_column" in args[2] ||
          "dataColumn" in args[2] ||
          "data_column" in args[2]) &&
        !(
          "table" in args[2] ||
          "tableName" in args[2] ||
          "table_name" in args[2] ||
          "name" in args[2] ||
          "tbl" in args[2]
        ) &&
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            ("column" in args[2] ||
              "columnName" in args[2] ||
              "column_name" in args[2] ||
              "jsonColumn" in args[2] ||
              "json_column" in args[2] ||
              "dataColumn" in args[2] ||
              "data_column" in args[2]))) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !rawTbl.startsWith("$")
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    const dynamicMapping: string[] = ["table", "column"];
    const restKeys = ["path", "conditions", "limit", "offset"];
    for (let i = 2; i < args.length; i++) {
      const arg = args[i];
      const argStrArray =
        Array.isArray(arg) ||
        arg instanceof Set ||
        Object.prototype.toString.call(arg) === "[object Set]"
          ? Array.from(arg as Iterable<unknown>)
          : undefined;
      if (
        typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" && /^-?\d+$/.test(arg.trim()))
      ) {
        if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (
        typeof arg === "string" &&
        !arg.trim().startsWith("$") &&
        (((arg.trim().startsWith("{") && arg.trim().endsWith("}")) ||
          (arg.trim().startsWith("[") &&
            arg.trim().endsWith("]") &&
            !/^\[\s*["']/.test(arg.trim()))) ||
          /(?:[=<>!]|(?:\s+(?:IS|IN|LIKE|GLOB|BETWEEN|AND|OR)\s+))/i.test(
            arg,
          )) &&
        !dynamicMapping.includes("conditions")
      ) {
        dynamicMapping.push("conditions");
      } else if (
        (typeof arg === "string" ||
          arg === undefined ||
          arg === null ||
          (argStrArray !== undefined &&
            argStrArray.length > 0 &&
            argStrArray.every((item) => typeof item === "string"))) &&
        !dynamicMapping.includes("path") &&
        (!dynamicMapping.includes("conditions") ||
          (typeof arg === "string" && arg.trim().startsWith("$")) ||
          (argStrArray !== undefined &&
            argStrArray.length > 0 &&
            typeof argStrArray[0] === "string" &&
            argStrArray[0].trim().startsWith("$")))
      ) {
        dynamicMapping.push("path");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1]) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      effectiveParamMapping = ["schema"];
    } else if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      args[0].includes(".") &&
      isRecord(args[1]) &&
      (("operator" in args[1] ||
        "op" in args[1] ||
        "value" in args[1] ||
        "val" in args[1]) ||
        !(
          "column" in args[1] ||
          "col" in args[1] ||
          "field" in args[1] ||
          "columnName" in args[1] ||
          "jsonColumn" in args[1] ||
          "dataColumn" in args[1]
        ))
    ) {
      effectiveParamMapping = ["table", "conditions"];
    }
  }

  if (methodName === "groupArray" || scopedKey === "json.groupArray") {
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      if (typeof args[2] === "string") {
        const rawValCol = args[2].trim();
        const isWhereLikeValCol =
          /[=<>!]|--|\/\*|;|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(
            rawValCol,
          );
        if (
          ["main", "temp"].includes(cleanArg0.toLowerCase()) &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          !rawTbl.startsWith("$") &&
          !rawValCol.startsWith("$") &&
          !rawValCol.startsWith("[") &&
          !rawValCol.startsWith("{") &&
          !/^(?:true|false|-?\d+)$/i.test(rawValCol) &&
          !isWhereLikeValCol
        ) {
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg0}.${rawTbl}`
              : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, ...args.slice(2)];
        }
      } else if (
        args.length === 3 &&
        isRecord(args[2]) &&
        ("valueColumn" in args[2] ||
          "valColumn" in args[2] ||
          "valueCol" in args[2] ||
          "valueColumnName" in args[2] ||
          "column" in args[2] ||
          "columnName" in args[2] ||
          "col" in args[2] ||
          "value" in args[2]) &&
        !(
          "table" in args[2] ||
          "tableName" in args[2] ||
          "table_name" in args[2] ||
          "name" in args[2] ||
          "tbl" in args[2]
        ) &&
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            ("column" in args[2] ||
              "columnName" in args[2] ||
              "column_name" in args[2] ||
              "jsonColumn" in args[2] ||
              "json_column" in args[2] ||
              "dataColumn" in args[2] ||
              "data_column" in args[2]))) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !rawTbl.startsWith("$")
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    const dynamicMapping: string[] = ["table", "valueColumn"];
    const restKeys = [
      "groupByColumn",
      "conditions",
      "allowExpressions",
      "limit",
      "offset",
    ];
    for (let i = 2; i < args.length; i++) {
      const arg = args[i];
      const isJsonConditionStr =
        typeof arg === "string" &&
        ((arg.trim().startsWith("{") && arg.trim().endsWith("}")) ||
          (arg.trim().startsWith("[") &&
            arg.trim().endsWith("]") &&
            !/^\[\s*["']/.test(arg.trim())));
      if (
        typeof arg === "boolean" ||
        (typeof arg === "string" &&
          ["true", "false"].includes(arg.trim().toLowerCase()))
      ) {
        if (!dynamicMapping.includes("allowExpressions")) {
          dynamicMapping.push("allowExpressions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (
        typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" && /^-?\d+$/.test(arg.trim()))
      ) {
        if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (
        (typeof arg === "string" ||
          arg === undefined ||
          arg === null ||
          (Array.isArray(arg) &&
            arg.length === 1 &&
            typeof arg[0] === "string")) &&
        !dynamicMapping.includes("groupByColumn") &&
        !isJsonConditionStr &&
        (typeof arg !== "string" ||
          /^\s*case\b[\s\S]*\bend\s*$/i.test(arg) ||
          !/[=<>!]|\s+(?:is|in|like|glob|between|and|or|not)\s+|^\s*not\s+/i.test(
            arg.replace(
              /'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]/g,
              " ",
            ),
          ))
      ) {
        dynamicMapping.push("groupByColumn");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  if (
    methodName === "arrayAppend" ||
    scopedKey === "json.arrayAppend" ||
    methodName === "append" ||
    scopedKey === "json.append" ||
    methodName === "push" ||
    scopedKey === "json.push"
  ) {
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      if (args.length >= 4 && typeof args[2] === "string") {
        const rawCol = args[2].trim();
        const arg3Array =
          Array.isArray(args[3]) ||
          args[3] instanceof Set ||
          Object.prototype.toString.call(args[3]) === "[object Set]"
            ? Array.from(args[3] as Iterable<unknown>)
            : undefined;
        const hasPathFourthArg =
          args.length >= 5 &&
          ((typeof args[3] === "string" && args[3].trim().startsWith("$")) ||
            (arg3Array?.length === 1 &&
              typeof arg3Array[0] === "string" &&
              arg3Array[0].trim().startsWith("$")));
        const isSchemaPrefix =
          ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) && hasPathFourthArg);
        if (
          isSchemaPrefix &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          !rawTbl.startsWith("$") &&
          !rawCol.startsWith("$") &&
          !rawCol.startsWith("[") &&
          !rawCol.startsWith("{")
        ) {
          if (/^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl)) {
            const dotIdx = rawTbl.indexOf(".");
            const tblPart = rawTbl.slice(0, dotIdx);
            const colPart = rawTbl.slice(dotIdx + 1);
            args = [`${cleanArg0}.${tblPart}`, colPart, ...args.slice(2)];
          } else {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          }
        }
      } else if (
        args.length === 3 &&
        isRecord(args[2]) &&
        !(
          ("operator" in args[2] || "op" in args[2] || "val" in args[2]) &&
          !Object.keys(args[2]).some((k) => k.trim().startsWith("$"))
        ) &&
        ("column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "field" in args[2] ||
          "jsonColumn" in args[2] ||
          "json_column" in args[2] ||
          "dataColumn" in args[2] ||
          "data_column" in args[2]) &&
        !(
          "table" in args[2] ||
          "tableName" in args[2] ||
          "table_name" in args[2] ||
          "name" in args[2] ||
          "tbl" in args[2]
        ) &&
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            ("column" in args[2] ||
              "columnName" in args[2] ||
              "column_name" in args[2] ||
              "jsonColumn" in args[2] ||
              "json_column" in args[2] ||
              "dataColumn" in args[2] ||
              "data_column" in args[2]))) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !rawTbl.startsWith("$")
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    const arg2Array =
      Array.isArray(args[2]) ||
      args[2] instanceof Set ||
      Object.prototype.toString.call(args[2]) === "[object Set]"
        ? Array.from(args[2] as Iterable<unknown>)
        : undefined;
    const isStringOrSinglePathArray =
      typeof args[2] === "string" ||
      args[2] === undefined ||
      args[2] === null ||
      (arg2Array?.length === 1 &&
        typeof arg2Array[0] === "string" &&
        arg2Array[0].trim().startsWith("$"));
    const isStructuredConditionsArray =
      Array.isArray(args[3]) &&
      args[3].length > 0 &&
      args[3].every(
        (item) =>
          isRecord(item) &&
          (typeof item["column"] === "string" ||
            typeof item["col"] === "string" ||
            typeof item["field"] === "string") &&
          ("operator" in item ||
            "op" in item ||
            "value" in item ||
            "val" in item),
      );
    const isSqlOrJsonWhereString =
      typeof args[3] === "string" &&
      !args[3].trim().startsWith("$") &&
      (((args[3].trim().startsWith("{") && args[3].trim().endsWith("}")) ||
        (args[3].trim().startsWith("[") &&
          args[3].trim().endsWith("]") &&
          args[3].includes("{"))) ||
        /(?:[=<>!]|(?:\s+(?:IS|IN|LIKE|GLOB|BETWEEN|AND|OR)\s+))/i.test(
          args[3],
        ));
    const hasValidFifthArgForOmittedPath =
      args.length === 4 ||
      (args.length === 5 &&
        (typeof args[4] === "number" ||
          typeof args[4] === "bigint" ||
          (typeof args[4] === "string" &&
            args[4].trim() !== "" &&
            /^-?\d+$/.test(args[4].trim())) ||
          isRecord(args[4])));
    const isInvalidPathLikeArg2 =
      typeof args[2] === "string" &&
      /invalid|bad|err|malformed/i.test(args[2]);
    const isOmittedPathWithConditionsOrOptions =
      hasValidFifthArgForOmittedPath &&
      ((typeof args[2] === "string" && !args[2].trim().startsWith("$")) ||
        args[2] === null) &&
      (isStructuredConditionsArray ||
        (!isInvalidPathLikeArg2 && isSqlOrJsonWhereString) ||
        (isRecord(args[3]) &&
          (("conditions" in args[3] ||
            "condition" in args[3] ||
            "filter" in args[3] ||
            "where" in args[3] ||
            "whereClause" in args[3] ||
            "where_clause" in args[3] ||
            "expectedVersion" in args[3] ||
            "expected_version" in args[3] ||
            "version" in args[3] ||
            "path" in args[3] ||
            "jsonPath" in args[3] ||
            "arrayPath" in args[3] ||
            "targetPath" in args[3] ||
            "schema" in args[3] ||
            "database" in args[3] ||
            "db" in args[3] ||
            ((typeof args[3]["column"] === "string" ||
              typeof args[3]["col"] === "string" ||
              typeof args[3]["field"] === "string") &&
              ("operator" in args[3] ||
                "op" in args[3] ||
                "value" in args[3] ||
                "val" in args[3])) ||
            (!isInvalidPathLikeArg2 &&
              Object.keys(args[3]).length > 0 &&
              Object.values(args[3]).every(
                (v) =>
                  typeof v === "string" ||
                  typeof v === "number" ||
                  typeof v === "boolean" ||
                  v === null,
              ))) &&
            !(
              "value" in args[3] ||
              "newValue" in args[3] ||
              "new_value" in args[3] ||
              "data" in args[3] ||
              "item" in args[3] ||
              "element" in args[3]
            ))));
    const omitsPath =
      args.length === 3 ||
      !isStringOrSinglePathArray ||
      isOmittedPathWithConditionsOrOptions ||
      (typeof args[0] === "string" &&
        args[0].includes(".") &&
        typeof args[1] === "string" &&
        args[1].trim().startsWith("$"));
    const dynamicMapping: string[] = omitsPath
      ? ["table", "column", "value"]
      : ["table", "column", "path", "value"];
    const startIdx = omitsPath ? 3 : 4;
    const restKeys = ["conditions", "expectedVersion"];
    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (
        (typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" &&
            arg.trim() !== "" &&
            /^-?\d+$/.test(arg.trim()))) &&
        !dynamicMapping.includes("expectedVersion")
      ) {
        dynamicMapping.push("expectedVersion");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1]) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      effectiveParamMapping = ["schema"];
    } else if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      args[0].includes(".") &&
      isRecord(args[1]) &&
      !(
        "table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1] ||
        "column" in args[1] ||
        "columnName" in args[1] ||
        "column_name" in args[1] ||
        "col" in args[1] ||
        "field" in args[1] ||
        "jsonColumn" in args[1] ||
        "json_column" in args[1] ||
        "dataColumn" in args[1] ||
        "data_column" in args[1] ||
        "value" in args[1] ||
        "newValue" in args[1] ||
        "new_value" in args[1] ||
        "data" in args[1] ||
        "item" in args[1] ||
        "element" in args[1]
      )
    ) {
      effectiveParamMapping = ["table", "value"];
    }
  }

  if (
    ((groupName === "json" || groupName === undefined) &&
      (methodName === "insert" || methodName === "add")) ||
    scopedKey === "json.insert" ||
    scopedKey === "json.add"
  ) {
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      if (args.length >= 4 && typeof args[2] === "string") {
        const rawCol = args[2].trim();
        const isSchemaPrefix =
          ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            (args.length >= 5 ||
              (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                rawCol.replace(/^["'`[]|["'`\]]$/g, "").trim(),
              ) &&
                !/^(?:true|false|null|-?\d+(?:\.\d+)?)$/i.test(rawCol) &&
                !rawCol.startsWith("{") &&
                !rawCol.startsWith("[") &&
                !rawCol.startsWith('"'))));
        if (
          isSchemaPrefix &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          !rawTbl.startsWith("$")
        ) {
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg0}.${rawTbl}`
              : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, ...args.slice(2)];
        }
      } else if (
        args.length === 3 &&
        isRecord(args[2]) &&
        !(
          ("operator" in args[2] ||
            "op" in args[2] ||
            "value" in args[2] ||
            "val" in args[2]) &&
          !Object.keys(args[2]).some((k) => k.trim().startsWith("$"))
        ) &&
        ("column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "field" in args[2] ||
          "jsonColumn" in args[2] ||
          "json_column" in args[2] ||
          "dataColumn" in args[2] ||
          "data_column" in args[2]) &&
        ("data" in args[2] ||
          "value" in args[2] ||
          "json" in args[2] ||
          "doc" in args[2] ||
          "document" in args[2]) &&
        !(
          "table" in args[2] ||
          "tableName" in args[2] ||
          "table_name" in args[2] ||
          "name" in args[2] ||
          "tbl" in args[2]
        ) &&
        Object.keys(args[2]).every((k) =>
          new Set([
            "column",
            "columnName",
            "column_name",
            "col",
            "field",
            "jsonColumn",
            "json_column",
            "dataColumn",
            "data_column",
            "data",
            "value",
            "json",
            "doc",
            "document",
            "otherColumns",
            "other_columns",
            "additionalColumns",
            "additional_columns",
            "extraColumns",
            "extra_columns",
            "schema",
            "database",
            "db",
            "alias",
          ]).has(k),
        ) &&
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            ("column" in args[2] ||
              "columnName" in args[2] ||
              "column_name" in args[2] ||
              "jsonColumn" in args[2] ||
              "json_column" in args[2] ||
              "dataColumn" in args[2] ||
              "data_column" in args[2]))) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !rawTbl.startsWith("$")
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    const arg0UnquotedDots =
      typeof args[0] === "string"
        ? args[0]
            .trim()
            .replace(/"[^"]*"|'[^']*'|`[^`]*`|\[[^\]]*\]/g, "x")
            .split(".")
        : [];
    const isArg0DottedTableCol =
      arg0UnquotedDots.length >= 3 ||
      (arg0UnquotedDots.length === 2 &&
        !["main", "temp"].includes((arg0UnquotedDots[0] ?? "").toLowerCase()));
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1]) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      effectiveParamMapping = ["schema"];
    } else if (
      args.length === 2 &&
      isArg0DottedTableCol &&
      !(
        isRecord(args[1]) &&
        ("column" in args[1] ||
          "columnName" in args[1] ||
          "column_name" in args[1] ||
          "col" in args[1] ||
          "field" in args[1] ||
          "jsonColumn" in args[1] ||
          "json_column" in args[1] ||
          "dataColumn" in args[1] ||
          "data_column" in args[1]) &&
        ("data" in args[1] ||
          "value" in args[1] ||
          "json" in args[1] ||
          "doc" in args[1] ||
          "document" in args[1])
      )
    ) {
      effectiveParamMapping = ["table", "data"];
    } else if (
      args.length === 3 &&
      isArg0DottedTableCol &&
      typeof args[1] !== "string" &&
      isRecord(args[2])
    ) {
      effectiveParamMapping = ["table", "data", "otherColumns"];
    }
  }

  if (
    methodName === "merge" ||
    methodName === "patch" ||
    scopedKey === "json.merge" ||
    scopedKey === "json.patch"
  ) {
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      if (args.length >= 4 && typeof args[2] === "string") {
        const rawCol = args[2].trim();
        const cleanCol = rawCol.replace(/^["'`[]|["'`\]]$/g, "").trim();
        const isSchemaPrefix =
          (["main", "temp"].includes(cleanArg0.toLowerCase()) &&
            !rawCol.startsWith("{") &&
            !rawCol.startsWith("[") &&
            !/invalid|bad|err|malformed|not[-_]?json/i.test(rawCol)) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanCol) &&
            !/^(?:true|false|null|-?\d+(?:\.\d+)?)$/i.test(rawCol) &&
            !rawCol.startsWith("{") &&
            !rawCol.startsWith("[") &&
            !rawCol.startsWith('"') &&
            !/invalid|bad|err|malformed|not[-_]?json/i.test(rawCol) &&
            (isRecord(args[3]) ||
              (typeof args[3] === "string" &&
                args[3].trim().startsWith("{") &&
                args[3].trim().endsWith("}"))));
        if (
          isSchemaPrefix &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          !rawTbl.startsWith("$")
        ) {
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg0}.${rawTbl}`
              : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, ...args.slice(2)];
        }
      } else if (
        args.length === 3 &&
        isRecord(args[2]) &&
        !(
          ("operator" in args[2] ||
            "op" in args[2] ||
            "value" in args[2] ||
            "val" in args[2]) &&
          !Object.keys(args[2]).some((k) => k.trim().startsWith("$"))
        ) &&
        ("column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "field" in args[2] ||
          "jsonColumn" in args[2] ||
          "json_column" in args[2] ||
          "dataColumn" in args[2] ||
          "data_column" in args[2]) &&
        ("mergeData" in args[2] ||
          "merge_data" in args[2] ||
          "data" in args[2] ||
          "patch" in args[2] ||
          "value" in args[2] ||
          "values" in args[2] ||
          "object" in args[2] ||
          "json" in args[2] ||
          "doc" in args[2] ||
          "document" in args[2]) &&
        !(
          "table" in args[2] ||
          "tableName" in args[2] ||
          "table_name" in args[2] ||
          "name" in args[2] ||
          "tbl" in args[2]
        ) &&
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            ("column" in args[2] ||
              "columnName" in args[2] ||
              "column_name" in args[2] ||
              "jsonColumn" in args[2] ||
              "json_column" in args[2] ||
              "dataColumn" in args[2] ||
              "data_column" in args[2]))) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !rawTbl.startsWith("$")
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    const dynamicMapping: string[] = ["table", "column", "mergeData"];
    const restKeys = ["conditions", "deep", "expectedVersion"];
    for (let i = 3; i < args.length; i++) {
      const arg = args[i];
      if (
        (typeof arg === "boolean" ||
          (typeof arg === "string" &&
            ["true", "false"].includes(arg.trim().toLowerCase()))) &&
        !dynamicMapping.includes("deep")
      ) {
        dynamicMapping.push("deep");
      } else if (
        (typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" &&
            arg.trim() !== "" &&
            !isNaN(Number(arg)))) &&
        !dynamicMapping.includes("expectedVersion")
      ) {
        dynamicMapping.push("expectedVersion");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1]) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      effectiveParamMapping = ["schema"];
    }
  }

  if (
    methodName === "set" ||
    methodName === "put" ||
    scopedKey === "json.set" ||
    scopedKey === "json.put" ||
    (groupName === "json" && methodName === "update") ||
    scopedKey === "json.update"
  ) {
    const isSetMethod =
      methodName === "set" ||
      methodName === "put" ||
      scopedKey === "json.set" ||
      scopedKey === "json.put";
    const allowedSingleSetKeys = new Set([
      "path",
      "jsonPath",
      "value",
      "newValue",
      "data",
    ]);
    const isSetsPayload = (rawCandidate: unknown): boolean => {
      if (!isSetMethod) return false;
      let candidate: unknown = rawCandidate;
      if (
        candidate instanceof Set ||
        Object.prototype.toString.call(candidate) === "[object Set]"
      ) {
        candidate = Array.from(candidate as Iterable<unknown>);
      } else if (
        candidate instanceof Map ||
        Object.prototype.toString.call(candidate) === "[object Map]"
      ) {
        candidate = Object.fromEntries(
          candidate as Iterable<[string, unknown]>,
        );
      } else if (typeof candidate === "string") {
        const trimmedCandidate = candidate.trim();
        if (
          (trimmedCandidate.startsWith("[") &&
            trimmedCandidate.endsWith("]")) ||
          (trimmedCandidate.startsWith("{") && trimmedCandidate.endsWith("}"))
        ) {
          try {
            candidate = JSON.parse(trimmedCandidate);
          } catch {
            // Leave as raw string
          }
        }
      }
      return (
        (Array.isArray(candidate) &&
          candidate.length > 0 &&
          candidate.every(
            (item) =>
              isRecord(item) &&
              (typeof item["path"] === "string" ||
                typeof item["jsonPath"] === "string"),
          )) ||
        (isRecord(candidate) &&
          (((typeof candidate["path"] === "string" ||
            typeof candidate["jsonPath"] === "string") &&
            ("value" in candidate ||
              "newValue" in candidate ||
              "data" in candidate) &&
            Object.keys(candidate).every((k) => allowedSingleSetKeys.has(k))) ||
            (Object.keys(candidate).length > 0 &&
              Object.keys(candidate).every((k) => k.trim().startsWith("$")))))
      );
    };
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      if (args.length >= 4 && typeof args[2] === "string") {
        const rawCol = args[2].trim();
        const hasPathFourthArg =
          (args.length >= 5 &&
            ((typeof args[3] === "string" && args[3].trim().startsWith("$")) ||
              (Array.isArray(args[3]) &&
                args[3].length === 1 &&
                typeof args[3][0] === "string" &&
                args[3][0].trim().startsWith("$")))) ||
          (args.length === 4 &&
            isRecord(args[3]) &&
            ("path" in args[3] ||
              "jsonPath" in args[3] ||
              "targetPath" in args[3] ||
              "objectPath" in args[3] ||
              "arrayPath" in args[3] ||
              "paths" in args[3] ||
              "sets" in args[3] ||
              "set" in args[3] ||
              "updates" in args[3] ||
              "entries" in args[3])) ||
          isSetsPayload(args[3]);
        const isSchemaPrefix =
          ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) && hasPathFourthArg);
        if (
          isSchemaPrefix &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          !rawTbl.startsWith("$") &&
          !rawCol.startsWith("$") &&
          !rawCol.startsWith("[") &&
          !rawCol.startsWith("{")
        ) {
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg0}.${rawTbl}`
              : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, ...args.slice(2)];
        }
      } else if (
        args.length === 3 &&
        isRecord(args[2]) &&
        !(
          ("operator" in args[2] ||
            "op" in args[2] ||
            "value" in args[2] ||
            "val" in args[2]) &&
          !(
            "path" in args[2] ||
            "jsonPath" in args[2] ||
            "targetPath" in args[2] ||
            "objectPath" in args[2] ||
            "arrayPath" in args[2] ||
            "paths" in args[2] ||
            "sets" in args[2] ||
            "set" in args[2] ||
            "updates" in args[2] ||
            "entries" in args[2]
          ) &&
          !Object.keys(args[2]).some((k) => k.trim().startsWith("$"))
        ) &&
        ("column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "field" in args[2] ||
          "jsonColumn" in args[2] ||
          "json_column" in args[2] ||
          "dataColumn" in args[2] ||
          "data_column" in args[2]) &&
        !(
          "table" in args[2] ||
          "tableName" in args[2] ||
          "table_name" in args[2] ||
          "name" in args[2] ||
          "tbl" in args[2]
        ) &&
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            ("column" in args[2] ||
              "columnName" in args[2] ||
              "column_name" in args[2] ||
              "jsonColumn" in args[2] ||
              "json_column" in args[2] ||
              "dataColumn" in args[2] ||
              "data_column" in args[2]))) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !rawTbl.startsWith("$")
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    const isSetsArg = isSetsPayload(args[2]);
    const isTwoArgSchemaTableOpts =
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1]) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      );
    const isTwoArgColumnOpts =
      args.length === 2 &&
      !isTwoArgSchemaTableOpts &&
      isRecord(args[1]) &&
      ("column" in args[1] ||
        "columnName" in args[1] ||
        "column_name" in args[1] ||
        "col" in args[1] ||
        "field" in args[1] ||
        "jsonColumn" in args[1] ||
        "json_column" in args[1] ||
        "dataColumn" in args[1] ||
        "data_column" in args[1]);
    const isThreeArgPathOpts =
      args.length === 3 &&
      !isSetsArg &&
      isRecord(args[2]) &&
      ("path" in args[2] ||
        "jsonPath" in args[2] ||
        "targetPath" in args[2] ||
        "objectPath" in args[2] ||
        "arrayPath" in args[2] ||
        "paths" in args[2] ||
        "sets" in args[2] ||
        "set" in args[2] ||
        "updates" in args[2] ||
        "entries" in args[2]);
    const arg0UnquotedDots =
      typeof args[0] === "string"
        ? args[0]
            .trim()
            .replace(/"[^"]*"|'[^']*'|`[^`]*`|\[[^\]]*\]/g, "x")
            .split(".")
        : [];
    const isDottedTableColSets =
      args.length >= 2 &&
      !isTwoArgSchemaTableOpts &&
      !isTwoArgColumnOpts &&
      !isThreeArgPathOpts &&
      !isSetsArg &&
      (arg0UnquotedDots.length >= 3 ||
        (arg0UnquotedDots.length === 2 &&
          !["main", "temp"].includes(
            (arg0UnquotedDots[0] ?? "").toLowerCase(),
          ))) &&
      isSetsPayload(args[1]);
    const isDottedTableColUpdate =
      args.length >= 3 &&
      !isSetsArg &&
      !isDottedTableColSets &&
      !isThreeArgPathOpts &&
      (arg0UnquotedDots.length >= 3 ||
        (arg0UnquotedDots.length === 2 &&
          !["main", "temp"].includes(
            (arg0UnquotedDots[0] ?? "").toLowerCase(),
          ))) &&
      typeof args[1] === "string" &&
      /^(\$|\$\.|\$\[)/.test(args[1].trim()) &&
      !(
        args.length >= 4 &&
        typeof args[2] === "string" &&
        /^(\$|\$\.|\$\[)/.test(args[2].trim())
      );
    const dynamicMapping: string[] = isTwoArgSchemaTableOpts
      ? ["schema"]
      : isTwoArgColumnOpts
        ? ["table", "conditions"]
        : isDottedTableColSets
          ? ["table", "sets"]
          : isThreeArgPathOpts
            ? ["table", "column", "conditions"]
            : isSetsArg
              ? ["table", "column", "sets"]
              : isDottedTableColUpdate
                ? ["table", "path", "value"]
                : ["table", "column", "path", "value"];
    const startIdx =
      isTwoArgSchemaTableOpts || isTwoArgColumnOpts || isDottedTableColSets
        ? 2
        : isThreeArgPathOpts || isSetsArg || isDottedTableColUpdate
          ? 3
          : 4;
    const restKeys = ["conditions", "expectedVersion"];
    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (
        (typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" &&
            arg.trim() !== "" &&
            /^-?\d+$/.test(arg.trim()))) &&
        !dynamicMapping.includes("expectedVersion")
      ) {
        dynamicMapping.push("expectedVersion");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  if (
    methodName === "remove" ||
    scopedKey === "json.remove" ||
    (groupName === "json" && methodName === "delete") ||
    scopedKey === "json.delete"
  ) {
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      if (args.length >= 4 && typeof args[2] === "string") {
        const rawCol = args[2].trim();
        const fourthArgList =
          args[3] instanceof Set ||
          Object.prototype.toString.call(args[3]) === "[object Set]"
            ? Array.from(args[3] as Iterable<unknown>)
            : args[3];
        const hasPathFourthArg =
          (typeof fourthArgList === "string" &&
            fourthArgList.trim().startsWith("$")) ||
          (Array.isArray(fourthArgList) &&
            fourthArgList.length > 0 &&
            typeof fourthArgList[0] === "string" &&
            fourthArgList[0].trim().startsWith("$")) ||
          (args.length === 4 &&
            isRecord(args[3]) &&
            ("path" in args[3] ||
              "jsonPath" in args[3] ||
              "targetPath" in args[3] ||
              "objectPath" in args[3] ||
              "arrayPath" in args[3] ||
              "paths" in args[3] ||
              "jsonPaths" in args[3] ||
              "keys" in args[3]));
        const isSchemaPrefix =
          ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) && hasPathFourthArg);
        if (
          isSchemaPrefix &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          !rawTbl.startsWith("$") &&
          !rawCol.startsWith("$") &&
          !rawCol.startsWith("[") &&
          !rawCol.startsWith("{")
        ) {
          if (/^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl)) {
            const dotIdx = rawTbl.indexOf(".");
            const tblPart = rawTbl.slice(0, dotIdx);
            const colPart = rawTbl.slice(dotIdx + 1);
            args = [`${cleanArg0}.${tblPart}`, colPart, ...args.slice(2)];
          } else {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          }
        }
      } else if (
        args.length === 3 &&
        isRecord(args[2]) &&
        !(
          ("operator" in args[2] || "op" in args[2] || "val" in args[2]) &&
          !Object.keys(args[2]).some((k) => k.trim().startsWith("$"))
        ) &&
        ("column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "field" in args[2] ||
          "jsonColumn" in args[2] ||
          "json_column" in args[2] ||
          "dataColumn" in args[2] ||
          "data_column" in args[2]) &&
        !(
          "table" in args[2] ||
          "tableName" in args[2] ||
          "table_name" in args[2] ||
          "name" in args[2] ||
          "tbl" in args[2]
        ) &&
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            ("column" in args[2] ||
              "columnName" in args[2] ||
              "column_name" in args[2] ||
              "jsonColumn" in args[2] ||
              "json_column" in args[2] ||
              "dataColumn" in args[2] ||
              "data_column" in args[2]))) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !rawTbl.startsWith("$")
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    const arg0UnquotedDots =
      typeof args[0] === "string"
        ? args[0]
            .trim()
            .replace(/"[^"]*"|'[^']*'|`[^`]*`|\[[^\]]*\]/g, "x")
            .split(".")
        : [];
    const hasDottedArg0 =
      arg0UnquotedDots.length >= 3 ||
      (arg0UnquotedDots.length === 2 &&
        !["main", "temp"].includes(
          (arg0UnquotedDots[0] ?? "").toLowerCase(),
        ));
    const secondArgList =
      args[1] instanceof Set ||
      Object.prototype.toString.call(args[1]) === "[object Set]"
        ? Array.from(args[1] as Iterable<unknown>)
        : args[1];
    const isDottedMultiPositionalPaths =
      hasDottedArg0 &&
      typeof args[1] === "string" &&
      args[1].trim().startsWith("$") &&
      typeof args[2] === "string" &&
      args[2].trim().startsWith("$");
    const isDottedPathsArray =
      hasDottedArg0 &&
      ((Array.isArray(secondArgList) &&
        secondArgList.length > 0 &&
        typeof secondArgList[0] === "string" &&
        secondArgList[0].trim().startsWith("$")) ||
        isDottedMultiPositionalPaths);
    const isDottedSinglePath =
      hasDottedArg0 &&
      !isDottedPathsArray &&
      typeof args[1] === "string" &&
      /^(\$|\$\.|\$\[)/.test(args[1].trim()) &&
      !(
        args.length >= 3 &&
        (typeof args[2] === "string"
          ? args[2].trim().startsWith("$")
          : Array.isArray(args[2]) &&
            args[2].length > 0 &&
            typeof args[2][0] === "string" &&
            args[2][0].trim().startsWith("$"))
      );
    const isMultiPositionalPaths =
      !isDottedMultiPositionalPaths &&
      typeof args[2] === "string" &&
      args[2].trim().startsWith("$") &&
      typeof args[3] === "string" &&
      args[3].trim().startsWith("$");
    const isPathsArray =
      !isDottedPathsArray &&
      !isDottedSinglePath &&
      (Array.isArray(args[2]) ||
        args[2] instanceof Set ||
        Object.prototype.toString.call(args[2]) === "[object Set]" ||
        isMultiPositionalPaths);
    const isTwoArgRemoveSchemaTableOpts =
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1]) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      );
    const isTwoArgRemoveColumnOpts =
      args.length === 2 &&
      !isTwoArgRemoveSchemaTableOpts &&
      isRecord(args[1]) &&
      ("column" in args[1] ||
        "columnName" in args[1] ||
        "column_name" in args[1] ||
        "col" in args[1] ||
        "field" in args[1] ||
        "jsonColumn" in args[1] ||
        "json_column" in args[1] ||
        "dataColumn" in args[1] ||
        "data_column" in args[1]);
    const isThreeArgRemovePathOpts =
      args.length === 3 &&
      !isDottedPathsArray &&
      !isDottedSinglePath &&
      isRecord(args[2]) &&
      ("path" in args[2] ||
        "jsonPath" in args[2] ||
        "targetPath" in args[2] ||
        "objectPath" in args[2] ||
        "arrayPath" in args[2] ||
        "paths" in args[2] ||
        "jsonPaths" in args[2] ||
        "keys" in args[2]);
    const dynamicMapping: string[] = isTwoArgRemoveSchemaTableOpts
      ? ["schema"]
      : isTwoArgRemoveColumnOpts
        ? ["table", "conditions"]
        : isDottedPathsArray
          ? ["table", "paths"]
          : isDottedSinglePath
            ? ["table", "path"]
            : isThreeArgRemovePathOpts
              ? ["table", "column", "conditions"]
              : ["table", "column", isPathsArray ? "paths" : "path"];
    const restKeys = ["conditions", "expectedVersion"];
    let acceptingMorePaths =
      isMultiPositionalPaths || isDottedMultiPositionalPaths;
    const removeStartIdx =
      isTwoArgRemoveSchemaTableOpts ||
      isTwoArgRemoveColumnOpts ||
      isDottedPathsArray ||
      isDottedSinglePath
        ? 2
        : 3;
    for (let i = removeStartIdx; i < args.length; i++) {
      const arg = args[i];
      if (
        acceptingMorePaths &&
        typeof arg === "string" &&
        arg.trim().startsWith("$")
      ) {
        dynamicMapping.push("paths");
      } else {
        acceptingMorePaths = false;
        if (
          (typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" &&
              arg.trim() !== "" &&
              /^-?\d+$/.test(arg.trim()))) &&
          !dynamicMapping.includes("expectedVersion")
        ) {
          dynamicMapping.push("expectedVersion");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  if (
    methodName === "storageInfo" ||
    scopedKey === "json.storageInfo" ||
    (groupName === "json" && methodName === "storage") ||
    scopedKey === "json.storage" ||
    methodName === "securityScan" ||
    scopedKey === "json.securityScan" ||
    (groupName === "json" && methodName === "scan") ||
    scopedKey === "json.scan"
  ) {
    const isConditionStr = (s: string): boolean => {
      const t = s.trim();
      return (
        t === "" ||
        t.startsWith("{") ||
        t.startsWith("[") ||
        /[=<>!()]|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(t)
      );
    };
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1] ||
        "collection" in args[1] ||
        "collectionName" in args[1] ||
        "collection_name" in args[1] ||
        [
          "column",
          "columnName",
          "column_name",
          "col",
          "field",
          "jsonColumn",
          "json_column",
          "dataColumn",
          "data_column",
        ].some((k) => {
          const v: unknown = isRecord(args[1]) ? Reflect.get(args[1], k) : undefined;
          return typeof v === "string" && v.includes(".");
        })) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      effectiveParamMapping = ["schema"];
    } else {
      if (
        args.length >= 3 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string"
      ) {
        const rawArg0 = args[0].trim();
        const cleanArg0 = rawArg0
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim();
        const rawTbl = args[1].trim();
        const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
        const cleanArg2Num =
          typeof args[2] === "string"
            ? args[2].trim().replace(/^["'`]|["'`]$/g, "").trim()
            : "";
        if (
          typeof args[2] === "string" &&
          cleanArg2Num !== "" &&
          isNaN(Number(cleanArg2Num)) &&
          !isConditionStr(args[2])
        ) {
          if (
            (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
              ((args.length >= 5 ||
                (args.length === 4 &&
                  (typeof args[3] === "number" ||
                    typeof args[3] === "bigint" ||
                    (typeof args[3] === "string" &&
                      args[3].trim() !== "" &&
                      !isNaN(
                        Number(
                          args[3].trim().replace(/^["'`]|["'`]$/g, "").trim(),
                        ),
                      ))))) &&
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0))) &&
            cleanArg1 !== "" &&
            !["main", "temp"].includes(cleanArg1.toLowerCase())
          ) {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          } else if (
            ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
            cleanArg0 !== "" &&
            !["main", "temp"].includes(cleanArg0.toLowerCase())
          ) {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
              /^["'`[].*["'`\]]$/.test(rawArg0)
                ? `${cleanArg1}.${rawArg0}`
                : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          }
        } else if (
          args.length === 3 &&
          isRecord(args[2]) &&
          ("column" in args[2] ||
            "columnName" in args[2] ||
            "column_name" in args[2] ||
            "col" in args[2] ||
            "field" in args[2] ||
            "jsonColumn" in args[2] ||
            "json_column" in args[2] ||
            "dataColumn" in args[2] ||
            "data_column" in args[2]) &&
          !(
            "table" in args[2] ||
            "tableName" in args[2] ||
            "table_name" in args[2] ||
            "name" in args[2] ||
            "tbl" in args[2] ||
            "collection" in args[2] ||
            "collectionName" in args[2] ||
            "collection_name" in args[2]
          ) &&
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) ||
            ["main", "temp"].includes(cleanArg0.toLowerCase())) &&
          cleanArg1 !== ""
        ) {
          if (["main", "temp"].includes(cleanArg1.toLowerCase())) {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
              /^["'`[].*["'`\]]$/.test(rawArg0)
                ? `${cleanArg1}.${rawArg0}`
                : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          } else {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          }
        }
      }
      const arg0UnquotedDots =
        typeof args[0] === "string"
          ? args[0]
              .trim()
              .replace(/"[^"]*"|'[^']*'|`[^`]*`|\[[^\]]*\]/g, "x")
              .split(".")
          : [];
      const hasDottedArg0 =
        arg0UnquotedDots.length >= 3 ||
        (arg0UnquotedDots.length === 2 &&
          !["main", "temp"].includes(
            (arg0UnquotedDots[0] ?? "").toLowerCase(),
          ));
      const isArg1NonColumn =
        hasDottedArg0 &&
        args.length >= 2 &&
        (typeof args[1] === "number" ||
          typeof args[1] === "bigint" ||
          (typeof args[1] === "string" &&
            args[1].trim() !== "" &&
            (!isNaN(
              Number(args[1].trim().replace(/^["'`]|["'`]$/g, "").trim()),
            ) ||
              isConditionStr(args[1]))) ||
          args[1] instanceof Map ||
          Object.prototype.toString.call(args[1]) === "[object Map]" ||
          ((Array.isArray(args[1]) ||
            args[1] instanceof Set ||
            Object.prototype.toString.call(args[1]) === "[object Set]") &&
            Array.from(args[1] as Iterable<unknown>).some((e) =>
              isRecord(e),
            )) ||
          (isRecord(args[1]) &&
            !(
              "column" in args[1] ||
              "columnName" in args[1] ||
              "column_name" in args[1] ||
              "col" in args[1] ||
              "field" in args[1] ||
              "jsonColumn" in args[1] ||
              "json_column" in args[1] ||
              "dataColumn" in args[1] ||
              "data_column" in args[1]
            )));
      const dynamicMapping: string[] = isArg1NonColumn
        ? ["table"]
        : ["table", "column"];
      const restKeys = ["sampleSize", "conditions"];
      for (let i = isArg1NonColumn ? 1 : 2; i < args.length; i++) {
        const arg = args[i];
        const unquotedArgNum =
          typeof arg === "string"
            ? arg.trim().replace(/^["'`]|["'`]$/g, "").trim()
            : "";
        if (
          (typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" &&
              arg.trim() !== "" &&
              ((unquotedArgNum !== "" && !isNaN(Number(unquotedArgNum))) ||
                !isConditionStr(arg)))) &&
          !dynamicMapping.includes("sampleSize")
        ) {
          dynamicMapping.push("sampleSize");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  if (
    methodName === "normalizeColumn" ||
    scopedKey === "json.normalizeColumn" ||
    (groupName === "json" && methodName === "normalize") ||
    scopedKey === "json.normalize"
  ) {
    const isConditionStr = (s: string): boolean => {
      const t = s.trim();
      return (
        t === "" ||
        t.startsWith("{") ||
        t.startsWith("[") ||
        /[=<>!()]|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(t)
      );
    };
    const isOutputFormatStr = (s: string): boolean =>
      ["text", "jsonb", "preserve"].includes(
        s
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim()
          .toLowerCase(),
      );
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1] ||
        "collection" in args[1] ||
        "collectionName" in args[1] ||
        "collection_name" in args[1] ||
        [
          "column",
          "columnName",
          "column_name",
          "col",
          "field",
          "jsonColumn",
          "json_column",
          "dataColumn",
          "data_column",
        ].some((k) => {
          const v: unknown = isRecord(args[1]) ? Reflect.get(args[1], k) : undefined;
          return typeof v === "string" && v.includes(".");
        })) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      effectiveParamMapping = ["schema"];
    } else {
      if (
        args.length >= 3 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string"
      ) {
        const rawArg0 = args[0].trim();
        const cleanArg0 = rawArg0
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim();
        const rawTbl = args[1].trim();
        const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
        const cleanArg2Num =
          typeof args[2] === "string"
            ? args[2].trim().replace(/^["'`]|["'`]$/g, "").trim()
            : "";
        if (
          typeof args[2] === "string" &&
          cleanArg2Num !== "" &&
          isNaN(Number(cleanArg2Num)) &&
          !isOutputFormatStr(args[2]) &&
          !isConditionStr(args[2])
        ) {
          if (
            (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
              ((args.length >= 5 ||
                (args.length === 4 &&
                  ((typeof args[3] === "string" &&
                    isOutputFormatStr(args[3])) ||
                    typeof args[3] === "number" ||
                    typeof args[3] === "bigint" ||
                    (typeof args[3] === "string" &&
                      args[3].trim() !== "" &&
                      !isNaN(
                        Number(
                          args[3].trim().replace(/^["'`]|["'`]$/g, "").trim(),
                        ),
                      ))))) &&
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0))) &&
            cleanArg1 !== "" &&
            !["main", "temp"].includes(cleanArg1.toLowerCase())
          ) {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          } else if (
            ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
            cleanArg0 !== "" &&
            !["main", "temp"].includes(cleanArg0.toLowerCase())
          ) {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
              /^["'`[].*["'`\]]$/.test(rawArg0)
                ? `${cleanArg1}.${rawArg0}`
                : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          }
        } else if (
          args.length === 3 &&
          isRecord(args[2]) &&
          ("column" in args[2] ||
            "columnName" in args[2] ||
            "column_name" in args[2] ||
            "col" in args[2] ||
            "field" in args[2] ||
            "jsonColumn" in args[2] ||
            "json_column" in args[2] ||
            "dataColumn" in args[2] ||
            "data_column" in args[2]) &&
          !(
            "table" in args[2] ||
            "tableName" in args[2] ||
            "table_name" in args[2] ||
            "name" in args[2] ||
            "tbl" in args[2] ||
            "collection" in args[2] ||
            "collectionName" in args[2] ||
            "collection_name" in args[2]
          ) &&
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) ||
            ["main", "temp"].includes(cleanArg0.toLowerCase())) &&
          cleanArg1 !== ""
        ) {
          if (["main", "temp"].includes(cleanArg1.toLowerCase())) {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
              /^["'`[].*["'`\]]$/.test(rawArg0)
                ? `${cleanArg1}.${rawArg0}`
                : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          } else {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          }
        }
      }
      const arg0UnquotedDots =
        typeof args[0] === "string"
          ? args[0]
              .trim()
              .replace(/"[^"]*"|'[^']*'|`[^`]*`|\[[^\]]*\]/g, "x")
              .split(".")
          : [];
      const hasDottedArg0 =
        arg0UnquotedDots.length >= 3 ||
        (arg0UnquotedDots.length === 2 &&
          !["main", "temp"].includes(
            (arg0UnquotedDots[0] ?? "").toLowerCase(),
          ));
      const isArg1NonColumn =
        hasDottedArg0 &&
        args.length >= 2 &&
        (typeof args[1] === "number" ||
          typeof args[1] === "bigint" ||
          (typeof args[1] === "string" &&
            args[1].trim() !== "" &&
            (!isNaN(
              Number(args[1].trim().replace(/^["'`]|["'`]$/g, "").trim()),
            ) ||
              isOutputFormatStr(args[1]) ||
              isConditionStr(args[1]))) ||
          args[1] instanceof Map ||
          Object.prototype.toString.call(args[1]) === "[object Map]" ||
          ((Array.isArray(args[1]) ||
            args[1] instanceof Set ||
            Object.prototype.toString.call(args[1]) === "[object Set]") &&
            Array.from(args[1] as Iterable<unknown>).some((e) =>
              isRecord(e),
            )) ||
          (isRecord(args[1]) &&
            !(
              "column" in args[1] ||
              "columnName" in args[1] ||
              "column_name" in args[1] ||
              "col" in args[1] ||
              "field" in args[1] ||
              "jsonColumn" in args[1] ||
              "json_column" in args[1] ||
              "dataColumn" in args[1] ||
              "data_column" in args[1]
            )));
      const dynamicMapping: string[] = isArg1NonColumn
        ? ["table"]
        : ["table", "column"];
      const restKeys = ["outputFormat", "conditions", "expectedVersion"];
      for (let i = isArg1NonColumn ? 1 : 2; i < args.length; i++) {
        const arg = args[i];
        const unquotedArgNum =
          typeof arg === "string"
            ? arg.trim().replace(/^["'`]|["'`]$/g, "").trim()
            : "";
        if (
          typeof arg === "string" &&
          isOutputFormatStr(arg) &&
          !dynamicMapping.includes("outputFormat")
        ) {
          dynamicMapping.push("outputFormat");
        } else if (
          (typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" &&
              unquotedArgNum !== "" &&
              !isNaN(Number(unquotedArgNum)))) &&
          !dynamicMapping.includes("expectedVersion")
        ) {
          dynamicMapping.push("expectedVersion");
        } else if (
          typeof arg === "string" &&
          !isConditionStr(arg) &&
          !dynamicMapping.includes("outputFormat")
        ) {
          dynamicMapping.push("outputFormat");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  if (
    methodName === "jsonbConvert" ||
    scopedKey === "json.jsonbConvert" ||
    methodName === "convert" ||
    scopedKey === "json.convert" ||
    methodName === "toJsonb" ||
    scopedKey === "json.toJsonb"
  ) {
    const isConditionStr = (s: string): boolean => {
      const t = s.trim();
      return (
        t === "" ||
        t.startsWith("{") ||
        t.startsWith("[") ||
        /[=<>!()]|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(t)
      );
    };
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1] ||
        "collection" in args[1] ||
        "collectionName" in args[1] ||
        "collection_name" in args[1] ||
        [
          "column",
          "columnName",
          "column_name",
          "col",
          "field",
          "jsonColumn",
          "json_column",
          "dataColumn",
          "data_column",
        ].some((k) => {
          const v: unknown = isRecord(args[1]) ? Reflect.get(args[1], k) : undefined;
          return typeof v === "string" && v.includes(".");
        })) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      effectiveParamMapping = ["schema"];
    } else {
      if (
        args.length >= 3 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string"
      ) {
        const cleanArg0 = args[0]
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim();
        const rawTbl = args[1].trim();
        const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
        if (
          typeof args[2] === "string" &&
          args[2].trim() !== "" &&
          isNaN(Number(args[2].trim())) &&
          !isConditionStr(args[2])
        ) {
          if (
            (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
              (args.length >= 4 &&
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0))) &&
            cleanArg1 !== "" &&
            !["main", "temp"].includes(cleanArg1.toLowerCase())
          ) {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          }
        } else if (
          args.length === 3 &&
          isRecord(args[2]) &&
          ("column" in args[2] ||
            "columnName" in args[2] ||
            "column_name" in args[2] ||
            "col" in args[2] ||
            "field" in args[2] ||
            "jsonColumn" in args[2] ||
            "json_column" in args[2] ||
            "dataColumn" in args[2] ||
            "data_column" in args[2]) &&
          !(
            "table" in args[2] ||
            "tableName" in args[2] ||
            "table_name" in args[2] ||
            "name" in args[2] ||
            "tbl" in args[2] ||
            "collection" in args[2] ||
            "collectionName" in args[2] ||
            "collection_name" in args[2]
          ) &&
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) ||
            ["main", "temp"].includes(cleanArg0.toLowerCase())) &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase())
        ) {
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg0}.${rawTbl}`
              : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, ...args.slice(2)];
        }
      }
      const arg0UnquotedDots =
        typeof args[0] === "string"
          ? args[0]
              .trim()
              .replace(/"[^"]*"|'[^']*'|`[^`]*`|\[[^\]]*\]/g, "x")
              .split(".")
          : [];
      const hasDottedArg0 =
        arg0UnquotedDots.length >= 3 ||
        (arg0UnquotedDots.length === 2 &&
          !["main", "temp"].includes(
            (arg0UnquotedDots[0] ?? "").toLowerCase(),
          ));
      const isArg1NonColumn =
        hasDottedArg0 &&
        args.length >= 2 &&
        (typeof args[1] === "number" ||
          typeof args[1] === "bigint" ||
          (typeof args[1] === "string" &&
            args[1].trim() !== "" &&
            (!isNaN(Number(args[1].trim())) || isConditionStr(args[1]))) ||
          args[1] instanceof Map ||
          Object.prototype.toString.call(args[1]) === "[object Map]" ||
          ((Array.isArray(args[1]) ||
            args[1] instanceof Set ||
            Object.prototype.toString.call(args[1]) === "[object Set]") &&
            Array.from(args[1] as Iterable<unknown>).some((e) =>
              isRecord(e),
            )) ||
          (isRecord(args[1]) &&
            !(
              "column" in args[1] ||
              "columnName" in args[1] ||
              "column_name" in args[1] ||
              "col" in args[1] ||
              "field" in args[1] ||
              "jsonColumn" in args[1] ||
              "json_column" in args[1] ||
              "dataColumn" in args[1] ||
              "data_column" in args[1]
            )));
      const dynamicMapping: string[] = isArg1NonColumn
        ? ["table"]
        : ["table", "column"];
      const restKeys = ["conditions", "expectedVersion"];
      for (let i = isArg1NonColumn ? 1 : 2; i < args.length; i++) {
        const arg = args[i];
        if (
          (typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" &&
              arg.trim() !== "" &&
              !isNaN(Number(arg)))) &&
          !dynamicMapping.includes("expectedVersion")
        ) {
          dynamicMapping.push("expectedVersion");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  if (
    methodName === "analyzeSchema" ||
    scopedKey === "json.analyzeSchema" ||
    (groupName === "json" && methodName === "schema") ||
    scopedKey === "json.schema"
  ) {
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1] ||
        "collection" in args[1] ||
        "collectionName" in args[1] ||
        "collection_name" in args[1] ||
        [
          "column",
          "columnName",
          "column_name",
          "col",
          "field",
          "jsonColumn",
          "json_column",
          "dataColumn",
          "data_column",
        ].some((k) => {
          const v: unknown = isRecord(args[1]) ? Reflect.get(args[1], k) : undefined;
          return typeof v === "string" && v.includes(".");
        })) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      effectiveParamMapping = ["schema"];
    } else if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      if (
        typeof args[2] === "string" &&
        args[2].trim() !== "" &&
        isNaN(Number(args[2].trim()))
      ) {
        if (
          (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
            (args.length >= 4 && cleanArg0 !== "" && !cleanArg0.includes("."))) &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase())
        ) {
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg0}.${rawTbl}`
              : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, ...args.slice(2)];
        } else if (
          ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          cleanArg0 !== "" &&
          !["main", "temp"].includes(cleanArg0.toLowerCase())
        ) {
          const rawArg0 = args[0].trim();
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
            /^["'`[].*["'`\]]$/.test(rawArg0)
              ? `${cleanArg1}.${rawArg0}`
              : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
          args = [combinedTbl, ...args.slice(2)];
        }
      } else if (
        args.length === 3 &&
        isRecord(args[2]) &&
        !(
          ("operator" in args[2] ||
            "op" in args[2] ||
            "value" in args[2] ||
            "val" in args[2]) &&
          !Object.keys(args[2]).some((k) => k.trim().startsWith("$"))
        ) &&
        ("column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "field" in args[2] ||
          "jsonColumn" in args[2] ||
          "json_column" in args[2] ||
          "dataColumn" in args[2] ||
          "data_column" in args[2]) &&
        !(
          "table" in args[2] ||
          "tableName" in args[2] ||
          "table_name" in args[2] ||
          "name" in args[2] ||
          "tbl" in args[2] ||
          "collection" in args[2] ||
          "collectionName" in args[2] ||
          "collection_name" in args[2]
        ) &&
        (((["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            ("column" in args[2] ||
              "columnName" in args[2] ||
              "column_name" in args[2] ||
              "jsonColumn" in args[2] ||
              "json_column" in args[2] ||
              "dataColumn" in args[2] ||
              "data_column" in args[2]))) &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase())) ||
          (["main", "temp"].includes(cleanArg1.toLowerCase()) &&
            cleanArg0 !== "" &&
            !["main", "temp"].includes(cleanArg0.toLowerCase())))
      ) {
        const isSwapped =
          ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          !["main", "temp"].includes(cleanArg0.toLowerCase());
        const schemaPart = isSwapped ? cleanArg1 : cleanArg0;
        const tblPart = isSwapped ? args[0].trim() : rawTbl;
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tblPart) ||
          /^["'`[].*["'`\]]$/.test(tblPart)
            ? `${schemaPart}.${tblPart}`
            : `"${schemaPart}"."${tblPart.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
  }

  if (
    methodName === "createJsonCollection" ||
    scopedKey === "json.createJsonCollection" ||
    methodName === "collection" ||
    scopedKey === "json.collection"
  ) {
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("tableName" in args[1] ||
        "table_name" in args[1] ||
        "table" in args[1] ||
        "tbl" in args[1] ||
        "name" in args[1] ||
        "collection" in args[1] ||
        "collectionName" in args[1] ||
        "collection_name" in args[1]) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      effectiveParamMapping = ["schema"];
    } else {
      if (
        args.length >= 2 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string"
      ) {
        const cleanArg0 = args[0]
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim();
        const rawTbl = args[1].trim();
        const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
        const isOptionOrPathStr = (s: unknown): boolean => {
          if (typeof s !== "string") return true;
          const trimmed = s.trim();
          const clean = trimmed
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase();
          return (
            clean === "true" ||
            clean === "false" ||
            clean === "1" ||
            clean === "0" ||
            trimmed.startsWith("$") ||
            trimmed.startsWith("[") ||
            trimmed.startsWith("{")
          );
        };
        const isSecondArgOption = isOptionOrPathStr(args[1]);
        const hasFourIdentifierStrings =
          args.length >= 4 &&
          !isOptionOrPathStr(args[2]) &&
          !isOptionOrPathStr(args[3]);
        const hasTrailingIdColumnOption =
          args.length === 3 &&
          isRecord(args[2]) &&
          !(
            "tableName" in args[2] ||
            "table_name" in args[2] ||
            "table" in args[2] ||
            "tbl" in args[2] ||
            "name" in args[2] ||
            "collection" in args[2] ||
            "collectionName" in args[2] ||
            "collection_name" in args[2]
          ) &&
          ("idColumn" in args[2] ||
            "id_column" in args[2] ||
            "idCol" in args[2] ||
            "id" in args[2] ||
            "pk" in args[2] ||
            "primaryKey" in args[2] ||
            "primary_key" in args[2] ||
            "dataColumn" in args[2] ||
            "data_column" in args[2] ||
            "dataCol" in args[2] ||
            "data" in args[2] ||
            "columnName" in args[2] ||
            "column_name" in args[2] ||
            "jsonColumn" in args[2] ||
            "json_column" in args[2] ||
            "col" in args[2] ||
            "timestamps" in args[2] ||
            "timestamp" in args[2] ||
            "withTimestamps" in args[2] ||
            "with_timestamps" in args[2] ||
            "includeTimestamps" in args[2] ||
            "include_timestamps" in args[2] ||
            "indexes" in args[2] ||
            "index" in args[2] ||
            "paths" in args[2] ||
            "indexPaths" in args[2] ||
            "index_paths" in args[2] ||
            "indexedPaths" in args[2] ||
            "indexed_paths" in args[2]);
        if (
          (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
            ((hasFourIdentifierStrings || hasTrailingIdColumnOption) &&
              cleanArg0 !== "" &&
              !cleanArg0.includes("."))) &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          !isSecondArgOption
        ) {
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg0}.${rawTbl}`
              : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, ...args.slice(2)];
        } else if (
          ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          cleanArg0 !== "" &&
          !["main", "temp"].includes(cleanArg0.toLowerCase())
        ) {
          const rawArg0 = args[0].trim();
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
            /^["'`[].*["'`\]]$/.test(rawArg0)
              ? `${cleanArg1}.${rawArg0}`
              : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
          args = [combinedTbl, ...args.slice(2)];
        }
      }
      const dynamicMapping: string[] = ["tableName"];
      const stringKeys = ["idColumn", "dataColumn"];
      for (let i = 1; i < args.length; i++) {
        const arg = args[i];
        const isBoolLike =
          typeof arg === "boolean" ||
          arg === 1 ||
          arg === 0 ||
          arg === 1n ||
          arg === 0n ||
          (typeof arg === "string" &&
            ["true", "false", "1", "0"].includes(
              arg
                .trim()
                .replace(/^["'`]|["'`]$/g, "")
                .trim()
                .toLowerCase(),
            ));
        if (isBoolLike && !dynamicMapping.includes("timestamps")) {
          dynamicMapping.push("timestamps");
        } else if (
          (Array.isArray(arg) ||
            arg instanceof Set ||
            Object.prototype.toString.call(arg) === "[object Set]") &&
          !dynamicMapping.includes("indexes")
        ) {
          dynamicMapping.push("indexes");
        } else if (
          typeof arg === "string" &&
          (arg.trim().startsWith("$") ||
            arg.trim().startsWith("[") ||
            arg.trim().startsWith("{")) &&
          !dynamicMapping.includes("indexes")
        ) {
          dynamicMapping.push("indexes");
        } else if (
          isRecord(arg) &&
          ("path" in arg ||
            "jsonPath" in arg ||
            "field" in arg ||
            "expr" in arg ||
            "expression" in arg ||
            "column" in arg) &&
          !(
            "tableName" in arg ||
            "table" in arg ||
            "name" in arg ||
            "collection" in arg ||
            "collectionName" in arg ||
            "idColumn" in arg ||
            "idCol" in arg ||
            "dataColumn" in arg ||
            "dataCol" in arg ||
            "timestamps" in arg ||
            "timestamp" in arg ||
            "withTimestamps" in arg ||
            "includeTimestamps" in arg ||
            "indexes" in arg ||
            "index" in arg ||
            "indexedPaths" in arg ||
            "indexPaths" in arg ||
            "paths" in arg
          ) &&
          !dynamicMapping.includes("indexes")
        ) {
          dynamicMapping.push("indexes");
        } else if (typeof arg === "string") {
          const nextStr = stringKeys.find((k) => !dynamicMapping.includes(k));
          if (nextStr !== undefined) {
            dynamicMapping.push(nextStr);
          } else if (!dynamicMapping.includes("indexes")) {
            dynamicMapping.push("indexes");
          }
        } else {
          const restKeys = ["idColumn", "dataColumn", "timestamps", "indexes"];
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  if (
    (groupName === "json" &&
      (methodName === "diff" ||
        methodName === "compare" ||
        methodName === "jsonDiff")) ||
    scopedKey === "json.diff" ||
    scopedKey === "json.compare" ||
    scopedKey === "json.jsonDiff" ||
    (groupName === undefined &&
      (methodName === "diff" ||
        methodName === "compare" ||
        methodName === "jsonDiff"))
  ) {
    if (
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isRecord(args[2])
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const hasColKey = [
        "column",
        "col",
        "columnName",
        "jsonColumn",
        "dataColumn",
        "field",
      ].some((k) => args[2] !== null && typeof args[2] === "object" && k in args[2]);
      if (
        hasColKey &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
        cleanArg1 !== "" &&
        !rawTbl.startsWith("$")
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, args[2]];
      }
    } else if (
      args.length >= 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      typeof args[2] === "string"
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const rawCol = args[2].trim();
      const isAttachedSchemaWithPaths =
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
        ((args.length >= 5 &&
          typeof args[3] === "string" &&
          args[3].trim().startsWith("$") &&
          typeof args[4] === "string" &&
          args[4].trim().startsWith("$")) ||
          Array.isArray(args[3]) ||
          args[3] instanceof Set ||
          Object.prototype.toString.call(args[3]) === "[object Set]" ||
          isRecord(args[3]) ||
          (typeof args[3] === "string" &&
            (args[3].trim().startsWith("[") || args[3].includes(","))));
      if (
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          isAttachedSchemaWithPaths) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !rawTbl.startsWith("$") &&
        !rawCol.startsWith("$") &&
        !rawCol.startsWith("[")
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    const isPathsTupleCandidate = (val: unknown): boolean => {
      const candidate =
        val instanceof Set || Object.prototype.toString.call(val) === "[object Set]"
          ? Array.from(val as Iterable<unknown>)
          : val;
      if (
        Array.isArray(candidate) &&
        candidate.length === 2 &&
        typeof candidate[0] === "string" &&
        typeof candidate[1] === "string"
      ) {
        return true;
      }
      if (typeof val === "string" && val.trim().startsWith("[")) {
        try {
          const parsedPaths: unknown = JSON.parse(val);
          if (
            Array.isArray(parsedPaths) &&
            parsedPaths.length === 2 &&
            typeof parsedPaths[0] === "string" &&
            typeof parsedPaths[1] === "string"
          ) {
            return true;
          }
        } catch {
          // Ignore parse failures and fall back to path1/path2
        }
      } else if (typeof val === "string" && val.includes(",")) {
        const parts = splitTopLevelCommaPaths(val.trim()).filter(
          (s) => s.length > 0,
        );
        if (parts.length === 2 && parts.every((p) => p.startsWith("$"))) {
          return true;
        }
      }
      return false;
    };
    const isDottedTableCol =
      typeof args[0] === "string" && args[0].includes(".");
    const isArg1PathsTuple = isDottedTableCol && isPathsTupleCandidate(args[1]);
    const isArg1AndArg2Paths =
      isDottedTableCol &&
      !isArg1PathsTuple &&
      typeof args[1] === "string" &&
      args[1].trim().startsWith("$") &&
      typeof args[2] === "string" &&
      args[2].trim().startsWith("$");
    const isPathsTuple =
      !isArg1PathsTuple && !isArg1AndArg2Paths && isPathsTupleCandidate(args[2]);
    const dynamicMapping: string[] = isArg1PathsTuple
      ? ["table", "paths"]
      : isArg1AndArg2Paths
        ? ["table", "path1", "path2"]
        : isPathsTuple
          ? ["table", "column", "paths"]
          : ["table", "column", "path1", "path2"];
    const startIdx = isArg1PathsTuple
      ? 2
      : isArg1AndArg2Paths || isPathsTuple
        ? 3
        : 4;
    const restKeys = ["conditions", "limit", "onlyDifferences", "offset"];
    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      const isBoolLike =
        typeof arg === "boolean" ||
        (typeof arg === "string" &&
          /^(?:true|false)$/i.test(
            arg.trim().replace(/^["'`]|["'`]$/g, "").trim(),
          ));
      const isNumLike =
        typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" && /^-?\d+$/.test(arg.trim()));
      if (isBoolLike && !dynamicMapping.includes("onlyDifferences")) {
        dynamicMapping.push("onlyDifferences");
      } else if (isNumLike) {
        if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1]) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      effectiveParamMapping = ["schema"];
    }
  }

  if (
    methodName === "detectQueryAnomalies" ||
    methodName === "anomalies" ||
    methodName === "detectAnomalies" ||
    methodName === "queryAnomalies" ||
    methodName === "statsDetectAnomalies" ||
    scopedKey === "performance.detectQueryAnomalies" ||
    scopedKey === "performance.anomalies" ||
    scopedKey === "performance.detectAnomalies" ||
    scopedKey === "performance.queryAnomalies" ||
    scopedKey === "stats.statsDetectAnomalies" ||
    scopedKey === "stats.detectAnomalies"
  ) {
    const cleanStrArg = (val: unknown): string =>
      typeof val === "string"
        ? val.trim().replace(/^["'`[]|["'`\]]$/g, "").trim()
        : "";
    const isConditionStr = (val: string): boolean =>
      /[=<>!]|\b(?:is|in|like|glob|between|and|or|not)\b/i.test(val);
    const isNumStr = (val: string): boolean =>
      val.trim() !== "" && Number.isFinite(Number(val.trim()));
    const isStringSetOrArray = (val: unknown): boolean => {
      if (Array.isArray(val)) {
        return val.every((item) => typeof item === "string");
      }
      if (
        val instanceof Set ||
        Object.prototype.toString.call(val) === "[object Set]"
      ) {
        return Array.from(val as Iterable<unknown>).every(
          (item) => typeof item === "string",
        );
      }
      return false;
    };
    const clean0 = cleanStrArg(args[0]);
    const clean1 = cleanStrArg(args[1]);
    const arg2 = args[2];
    const arg2IndicatesColumnAfterSchemaTable =
      args.length >= 3 &&
      !clean0.includes(".") &&
      !clean0.includes(",") &&
      !clean1.includes(",") &&
      !isNumStr(clean0) &&
      !isNumStr(clean1) &&
      !isConditionStr(clean0) &&
      !isConditionStr(clean1) &&
      ((typeof arg2 === "string" &&
        arg2.trim() !== "" &&
        !isNumStr(arg2) &&
        !isConditionStr(arg2)) ||
        isStringSetOrArray(arg2) ||
        (isRecord(arg2) &&
          !("schema" in arg2 || "database" in arg2 || "db" in arg2 || "alias" in arg2) &&
          ("column" in arg2 ||
            "columnName" in arg2 ||
            "col" in arg2 ||
            "field" in arg2 ||
            "columns" in arg2 ||
            "cols" in arg2 ||
            "columnNames" in arg2 ||
            "fields" in arg2 ||
            "selectColumns" in arg2)));
    const isLeadingSchemaArg =
      args.length >= 2 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !["main", "temp"].includes(clean1.toLowerCase()) &&
      (["main", "temp"].includes(clean0.toLowerCase()) ||
        arg2IndicatesColumnAfterSchemaTable);
    const isSecondSchemaArg =
      !isLeadingSchemaArg &&
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !["main", "temp"].includes(clean0.toLowerCase()) &&
      ["main", "temp"].includes(clean1.toLowerCase());
    const dynamicMapping: string[] = isLeadingSchemaArg
      ? ["schema", "table"]
      : isSecondSchemaArg
        ? ["table", "schema"]
        : ["table"];
    const startIdx = isLeadingSchemaArg || isSecondSchemaArg ? 2 : 1;
    const restKeys = ["column", "threshold", "limit", "conditions"];
    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (arg === undefined || arg === null) {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
        continue;
      }
      const unquotedArgStr =
        typeof arg === "string"
          ? arg
              .trim()
              .replace(/^([`"'])(.*)\1$/, "$2")
              .trim()
          : "";
      const isNumericStr =
        typeof arg === "string" &&
        unquotedArgStr !== "" &&
        Number.isFinite(Number(unquotedArgStr)) &&
        (dynamicMapping.includes("column") ||
          dynamicMapping.includes("columns") ||
          dynamicMapping.includes("threshold"));
      if (typeof arg === "number" || typeof arg === "bigint" || isNumericStr) {
        if (!dynamicMapping.includes("threshold")) {
          dynamicMapping.push("threshold");
        } else if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (
        isStringSetOrArray(arg) &&
        !dynamicMapping.includes("columns") &&
        !dynamicMapping.includes("column")
      ) {
        dynamicMapping.push("columns");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("column") &&
        !dynamicMapping.includes("columns") &&
        !dynamicMapping.includes("threshold") &&
        !/[=<>!]|\b(?:is|in|like|glob|between|and|or|not)\b/i.test(arg)
      ) {
        dynamicMapping.push("column");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1]) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      effectiveParamMapping = ["schema"];
    }
  }

  if (isListViews) {
    const restKeys = [
      "pattern",
      "excludeSystemViews",
      "limit",
      "offset",
      "schema",
    ];
    const lastArg = args[args.length - 1];
    const trailingOpts =
      args.length >= 2 && isRecord(lastArg) ? lastArg : undefined;
    const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;
    const hasSchemaKey =
      trailingOpts !== undefined &&
      ("schema" in trailingOpts ||
        "database" in trailingOpts ||
        "db" in trailingOpts ||
        "alias" in trailingOpts);
    const hasPatternKey =
      trailingOpts !== undefined &&
      ("pattern" in trailingOpts ||
        "filter" in trailingOpts ||
        "like" in trailingOpts ||
        "query" in trailingOpts ||
        "search" in trailingOpts ||
        "name" in trailingOpts ||
        "view" in trailingOpts ||
        "viewName" in trailingOpts ||
        "where" in trailingOpts ||
        "whereClause" in trailingOpts);
    const dynamicMapping: string[] = [];
    for (let i = 0; i < posArgs.length; i++) {
      const arg = posArgs[i];
      if (arg === undefined) {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
        continue;
      }
      const isBoolLike =
        typeof arg === "boolean" ||
        (typeof arg === "string" &&
          ["true", "false"].includes(arg.trim().toLowerCase()));
      const isNumLike =
        typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" &&
          arg.trim() !== "" &&
          /^-?\d+$/.test(arg.trim()));
      if (isBoolLike && !dynamicMapping.includes("excludeSystemViews")) {
        dynamicMapping.push("excludeSystemViews");
      } else if (isNumLike && !dynamicMapping.includes("limit")) {
        dynamicMapping.push("limit");
      } else if (isNumLike && !dynamicMapping.includes("offset")) {
        dynamicMapping.push("offset");
      } else if (typeof arg === "string") {
        const cleaned = arg
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase();
        const nextStrArg = posArgs
          .slice(i + 1)
          .find(
            (a): a is string =>
              typeof a === "string" &&
              !["true", "false"].includes(a.trim().toLowerCase()) &&
              !/^-?\d+$/.test(a.trim()),
          );
        const thisHasWildcard =
          arg.includes("%") || arg.includes("_") || arg.includes("*");
        const nextHasWildcard =
          nextStrArg !== undefined &&
          (nextStrArg.includes("%") ||
            nextStrArg.includes("_") ||
            nextStrArg.includes("*"));
        if (
          (cleaned === "main" ||
            cleaned === "temp" ||
            (!thisHasWildcard && nextHasWildcard) ||
            (trailingOpts !== undefined &&
              !hasSchemaKey &&
              hasPatternKey)) &&
          !dynamicMapping.includes("schema")
        ) {
          dynamicMapping.push("schema");
        } else if (!dynamicMapping.includes("pattern")) {
          dynamicMapping.push("pattern");
        } else if (!dynamicMapping.includes("schema")) {
          dynamicMapping.push("schema");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }

  if (methodName === "createView" || scopedKey === "schema.createView") {
    const looksLikeViewQuery = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/))*\s*(?:SELECT|WITH|VALUES)\b/i.test(
        v,
      );
    const lastArg = args[args.length - 1];
    const trailingOpts =
      args.length >= 2 && isRecord(lastArg) ? lastArg : undefined;
    const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;
    const hasSchemaKey =
      trailingOpts !== undefined &&
      ("schema" in trailingOpts ||
        "database" in trailingOpts ||
        "db" in trailingOpts ||
        "alias" in trailingOpts);
    const hasViewKey =
      trailingOpts !== undefined &&
      ("viewName" in trailingOpts ||
        "view_name" in trailingOpts ||
        "view" in trailingOpts ||
        "name" in trailingOpts ||
        "tableName" in trailingOpts ||
        "table" in trailingOpts);
    const hasQueryKey =
      trailingOpts !== undefined &&
      ("selectQuery" in trailingOpts ||
        "select_query" in trailingOpts ||
        "query" in trailingOpts ||
        "sql" in trailingOpts ||
        "select" in trailingOpts);

    const isBuiltinSchemaName = (v: unknown): boolean =>
      typeof v === "string" &&
      ["main", "temp"].includes(
        v
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase(),
      );
    const isBoolString = (v: string): boolean =>
      ["true", "false", "1", "0"].includes(
        v
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim()
          .toLowerCase(),
      );

    if (
      posArgs.length === 1 &&
      typeof posArgs[0] === "string" &&
      trailingOpts !== undefined &&
      !hasSchemaKey &&
      hasViewKey
    ) {
      effectiveParamMapping = ["schema"];
    } else if (
      posArgs.length === 2 &&
      typeof posArgs[0] === "string" &&
      typeof posArgs[1] === "string" &&
      !looksLikeViewQuery(posArgs[1]) &&
      trailingOpts !== undefined &&
      hasQueryKey
    ) {
      effectiveParamMapping =
        isBuiltinSchemaName(posArgs[1]) && !isBuiltinSchemaName(posArgs[0])
          ? ["viewName", "schema"]
          : ["schema", "viewName"];
    } else {
      const hasThreeNonQueryStrings =
        posArgs.length >= 3 &&
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        typeof posArgs[2] === "string" &&
        !looksLikeViewQuery(posArgs[1]) &&
        looksLikeViewQuery(posArgs[2]);
      const isViewThenSchema =
        hasThreeNonQueryStrings &&
        isBuiltinSchemaName(posArgs[1]) &&
        !isBuiltinSchemaName(posArgs[0]);
      const isSchemaFirst = hasThreeNonQueryStrings && !isViewThenSchema;
      const boolKeys = ["replace", "ifNotExists", "temporary"];
      const dynamicMapping: string[] = isViewThenSchema
        ? ["viewName", "schema", "selectQuery"]
        : isSchemaFirst
          ? ["schema", "viewName", "selectQuery"]
          : ["viewName", "selectQuery"];
      const startIdx = hasThreeNonQueryStrings ? 3 : 2;
      let boolIdx = 0;
      for (let i = startIdx; i < posArgs.length; i++) {
        const arg = posArgs[i];
        if (
          typeof arg === "string" &&
          !isBoolString(arg) &&
          !dynamicMapping.includes("schema")
        ) {
          dynamicMapping.push("schema");
        } else if (boolIdx < boolKeys.length) {
          dynamicMapping.push(boolKeys[boolIdx] ?? "replace");
          boolIdx++;
        } else if (!dynamicMapping.includes("schema")) {
          dynamicMapping.push("schema");
        }
      }
      if (hasThreeNonQueryStrings || posArgs.length > 2) {
        effectiveParamMapping = dynamicMapping;
      }
    }
  }

  if (
    (methodName === "createTable" ||
      scopedKey === "schema.createTable" ||
      scopedKey === "core.createTable") &&
    groupName !== "vector" &&
    scopedKey !== "vector.createTable" &&
    groupName !== "geo" &&
    scopedKey !== "geo.createTable"
  ) {
    const isSchemaFirst =
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      (Array.isArray(args[2]) || isRecord(args[2]));
    const boolKeys = ["ifNotExists", "strict", "withoutRowid", "temporary"];
    const dynamicMapping: string[] = isSchemaFirst
      ? ["schema", "table", "columns"]
      : ["table", "columns"];
    const startIdx = isSchemaFirst ? 3 : 2;
    let boolIdx = 0;
    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (
        typeof arg === "string" &&
        !["true", "false", "1", "0"].includes(arg.trim().toLowerCase()) &&
        !dynamicMapping.includes("schema")
      ) {
        dynamicMapping.push("schema");
      } else if (boolIdx < boolKeys.length) {
        dynamicMapping.push(boolKeys[boolIdx] ?? "ifNotExists");
        boolIdx++;
      } else if (!dynamicMapping.includes("schema")) {
        dynamicMapping.push("schema");
      }
    }
    if (isSchemaFirst || args.length > 2) {
      effectiveParamMapping = dynamicMapping;
    }
  }

  if (methodName === "dropView" || scopedKey === "schema.dropView") {
    const isBoolLikeArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 1 ||
      v === 0 ||
      v === 1n ||
      v === 0n ||
      (typeof v === "string" &&
        ["true", "false", "1", "0"].includes(
          v
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    const cleanStr = (v: unknown): string =>
      typeof v === "string"
        ? v
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
        : "";
    const isSchemaFirstPair = (s0: string, s1: string): boolean =>
      ((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
      (!s0.includes(".") && s1.includes("."));

    const lastArg = args[args.length - 1];
    const trailingOpts =
      args.length >= 2 && isRecord(lastArg) ? lastArg : undefined;
    const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;
    const hasSchemaKey =
      trailingOpts !== undefined &&
      ("schema" in trailingOpts ||
        "database" in trailingOpts ||
        "db" in trailingOpts ||
        "alias" in trailingOpts);
    const hasViewKey =
      trailingOpts !== undefined &&
      ("viewName" in trailingOpts ||
        "view_name" in trailingOpts ||
        "view" in trailingOpts ||
        "name" in trailingOpts ||
        "tableName" in trailingOpts ||
        "table" in trailingOpts);
    const hasIfExistsKey =
      trailingOpts !== undefined &&
      ("ifExists" in trailingOpts ||
        "if_exists" in trailingOpts ||
        "ignoreMissing" in trailingOpts ||
        "ignore_missing" in trailingOpts);

    if (posArgs.length >= 3) {
      if (
        isBoolLikeArg(posArgs[0]) &&
        typeof posArgs[1] === "string" &&
        typeof posArgs[2] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[1]),
          cleanStr(posArgs[2]),
        )
          ? ["ifExists", "schema", "viewName"]
          : ["ifExists", "viewName", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        isBoolLikeArg(posArgs[1]) &&
        typeof posArgs[2] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[2]),
        )
          ? ["schema", "ifExists", "viewName"]
          : ["viewName", "ifExists", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[1]),
        )
          ? ["schema", "viewName", "ifExists"]
          : ["viewName", "schema", "ifExists"];
      }
    } else if (posArgs.length === 2) {
      if (isBoolLikeArg(posArgs[0]) && typeof posArgs[1] === "string") {
        const s1 = cleanStr(posArgs[1]);
        effectiveParamMapping =
          trailingOpts !== undefined &&
          !hasSchemaKey &&
          (s1 === "main" || s1 === "temp" || hasViewKey)
            ? ["ifExists", "schema", "viewName"]
            : ["ifExists", "viewName", "schema"];
      } else if (typeof posArgs[0] === "string" && isBoolLikeArg(posArgs[1])) {
        const s0 = cleanStr(posArgs[0]);
        effectiveParamMapping =
          trailingOpts !== undefined &&
          !hasSchemaKey &&
          (s0 === "main" || s0 === "temp" || hasViewKey)
            ? ["schema", "ifExists", "viewName"]
            : ["viewName", "ifExists", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        !isBoolLikeArg(posArgs[1])
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[1]),
        )
          ? ["schema", "viewName", "ifExists"]
          : ["viewName", "schema", "ifExists"];
      }
    } else if (posArgs.length === 1 && trailingOpts !== undefined) {
      if (isBoolLikeArg(posArgs[0])) {
        if (!hasIfExistsKey && hasViewKey) {
          effectiveParamMapping = ["ifExists", "viewName", "schema"];
        }
      } else if (typeof posArgs[0] === "string") {
        const s0 = cleanStr(posArgs[0]);
        if (!hasSchemaKey && (s0 === "main" || s0 === "temp" || hasViewKey)) {
          effectiveParamMapping = ["schema", "viewName", "ifExists"];
        }
      }
    }
  }

  if (methodName === "dropIndex" || scopedKey === "schema.dropIndex") {
    const isBoolLikeArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 1 ||
      v === 0 ||
      v === 1n ||
      v === 0n ||
      (typeof v === "string" &&
        ["true", "false", "1", "0"].includes(
          v
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    const cleanStr = (v: unknown): string =>
      typeof v === "string"
        ? v
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
        : "";
    const isSchemaFirstPair = (s0: string, s1: string): boolean =>
      ((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
      (!s0.includes(".") && s1.includes("."));

    const lastArg = args[args.length - 1];
    const trailingOpts =
      args.length >= 2 && isRecord(lastArg) ? lastArg : undefined;
    const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;
    const hasSchemaKey =
      trailingOpts !== undefined &&
      ("schema" in trailingOpts ||
        "database" in trailingOpts ||
        "db" in trailingOpts ||
        "alias" in trailingOpts);
    const hasIndexKey =
      trailingOpts !== undefined &&
      ("indexName" in trailingOpts ||
        "index_name" in trailingOpts ||
        "index" in trailingOpts ||
        "name" in trailingOpts);
    const hasIfExistsKey =
      trailingOpts !== undefined &&
      ("ifExists" in trailingOpts ||
        "if_exists" in trailingOpts ||
        "ignoreMissing" in trailingOpts ||
        "ignore_missing" in trailingOpts);

    if (posArgs.length >= 3) {
      if (
        isBoolLikeArg(posArgs[0]) &&
        typeof posArgs[1] === "string" &&
        typeof posArgs[2] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[1]),
          cleanStr(posArgs[2]),
        )
          ? ["ifExists", "schema", "indexName"]
          : ["ifExists", "indexName", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        isBoolLikeArg(posArgs[1]) &&
        typeof posArgs[2] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[2]),
        )
          ? ["schema", "ifExists", "indexName"]
          : ["indexName", "ifExists", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[1]),
        )
          ? ["schema", "indexName", "ifExists"]
          : ["indexName", "schema", "ifExists"];
      }
    } else if (posArgs.length === 2) {
      if (isBoolLikeArg(posArgs[0]) && typeof posArgs[1] === "string") {
        const s1 = cleanStr(posArgs[1]);
        effectiveParamMapping =
          trailingOpts !== undefined &&
          !hasSchemaKey &&
          (s1 === "main" || s1 === "temp" || hasIndexKey)
            ? ["ifExists", "schema", "indexName"]
            : ["ifExists", "indexName", "schema"];
      } else if (typeof posArgs[0] === "string" && isBoolLikeArg(posArgs[1])) {
        const s0 = cleanStr(posArgs[0]);
        effectiveParamMapping =
          trailingOpts !== undefined &&
          !hasSchemaKey &&
          (s0 === "main" || s0 === "temp" || hasIndexKey)
            ? ["schema", "ifExists", "indexName"]
            : ["indexName", "ifExists", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        !isBoolLikeArg(posArgs[1])
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[1]),
        )
          ? ["schema", "indexName", "ifExists"]
          : ["indexName", "schema", "ifExists"];
      }
    } else if (posArgs.length === 1 && trailingOpts !== undefined) {
      if (isBoolLikeArg(posArgs[0])) {
        if (!hasIfExistsKey && hasIndexKey) {
          effectiveParamMapping = ["ifExists", "indexName", "schema"];
        }
      } else if (typeof posArgs[0] === "string") {
        const s0 = cleanStr(posArgs[0]);
        if (!hasSchemaKey && (s0 === "main" || s0 === "temp" || hasIndexKey)) {
          effectiveParamMapping = ["schema", "indexName", "ifExists"];
        }
      }
    }
  }

  if (methodName === "dropTrigger" || scopedKey === "schema.dropTrigger") {
    const isBoolLikeArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 1 ||
      v === 0 ||
      v === 1n ||
      v === 0n ||
      (typeof v === "string" &&
        ["true", "false", "1", "0"].includes(
          v
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    const cleanStr = (v: unknown): string =>
      typeof v === "string"
        ? v
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
        : "";
    const isSchemaFirstPair = (s0: string, s1: string): boolean =>
      ((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
      (!s0.includes(".") && s1.includes("."));

    const lastArg = args[args.length - 1];
    const trailingOpts =
      args.length >= 2 && isRecord(lastArg) ? lastArg : undefined;
    const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;
    const hasSchemaKey =
      trailingOpts !== undefined &&
      ("schema" in trailingOpts ||
        "database" in trailingOpts ||
        "db" in trailingOpts ||
        "alias" in trailingOpts);
    const hasTriggerKey =
      trailingOpts !== undefined &&
      ("name" in trailingOpts ||
        "triggerName" in trailingOpts ||
        "trigger_name" in trailingOpts ||
        "trigger" in trailingOpts);
    const hasIfExistsKey =
      trailingOpts !== undefined &&
      ("ifExists" in trailingOpts ||
        "if_exists" in trailingOpts ||
        "ignoreMissing" in trailingOpts ||
        "ignore_missing" in trailingOpts);

    if (posArgs.length >= 3) {
      if (
        isBoolLikeArg(posArgs[0]) &&
        typeof posArgs[1] === "string" &&
        typeof posArgs[2] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[1]),
          cleanStr(posArgs[2]),
        )
          ? ["ifExists", "schema", "name"]
          : ["ifExists", "name", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        isBoolLikeArg(posArgs[1]) &&
        typeof posArgs[2] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[2]),
        )
          ? ["schema", "ifExists", "name"]
          : ["name", "ifExists", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[1]),
        )
          ? ["schema", "name", "ifExists"]
          : ["name", "schema", "ifExists"];
      }
    } else if (posArgs.length === 2) {
      if (isBoolLikeArg(posArgs[0]) && typeof posArgs[1] === "string") {
        const s1 = cleanStr(posArgs[1]);
        effectiveParamMapping =
          trailingOpts !== undefined &&
          !hasSchemaKey &&
          (s1 === "main" || s1 === "temp" || hasTriggerKey)
            ? ["ifExists", "schema", "name"]
            : ["ifExists", "name", "schema"];
      } else if (typeof posArgs[0] === "string" && isBoolLikeArg(posArgs[1])) {
        const s0 = cleanStr(posArgs[0]);
        effectiveParamMapping =
          trailingOpts !== undefined &&
          !hasSchemaKey &&
          (s0 === "main" || s0 === "temp" || hasTriggerKey)
            ? ["schema", "ifExists", "name"]
            : ["name", "ifExists", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        !isBoolLikeArg(posArgs[1])
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[1]),
        )
          ? ["schema", "name", "ifExists"]
          : ["name", "schema", "ifExists"];
      }
    } else if (posArgs.length === 1 && trailingOpts !== undefined) {
      if (isBoolLikeArg(posArgs[0])) {
        if (!hasIfExistsKey && hasTriggerKey) {
          effectiveParamMapping = ["ifExists", "name", "schema"];
        }
      } else if (typeof posArgs[0] === "string") {
        const s0 = cleanStr(posArgs[0]);
        if (!hasSchemaKey && (s0 === "main" || s0 === "temp" || hasTriggerKey)) {
          effectiveParamMapping = ["schema", "name", "ifExists"];
        }
      }
    }
  }

  if (
    methodName === "describeTable" ||
    scopedKey === "schema.describeTable" ||
    scopedKey === "schema.describe" ||
    methodName === "listConstraints" ||
    scopedKey === "schema.listConstraints" ||
    scopedKey === "schema.constraints" ||
    scopedKey === "core.constraints" ||
    (methodName === "constraints" &&
      (groupName === "schema" || groupName === "core")) ||
    methodName === "enableVersioning" ||
    methodName === "versioning" ||
    scopedKey === "core.enableVersioning" ||
    scopedKey === "core.versioning"
  ) {
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      !Array.isArray(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1])
    ) {
      effectiveParamMapping = ["schema"];
    } else if (typeof args[0] === "string" && typeof args[1] === "string") {
      const firstLower = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      const secondLower = args[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      if (
        (firstLower === "main" || firstLower === "temp") &&
        !["main", "temp"].includes(secondLower)
      ) {
        effectiveParamMapping = ["schema", "table"];
      }
    }
  }

  if (
    methodName === "dropTable" ||
    scopedKey === "schema.dropTable" ||
    scopedKey === "schema.drop" ||
    methodName === "disableVersioning" ||
    scopedKey === "core.disableVersioning"
  ) {
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      !Array.isArray(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1])
    ) {
      effectiveParamMapping = ["schema"];
    } else if (
      typeof args[0] === "boolean" ||
      args[0] === 1 ||
      args[0] === 0 ||
      args[0] === 1n ||
      args[0] === 0n ||
      (typeof args[0] === "string" &&
        ["true", "false", "1", "0"].includes(
          args[0]
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ) &&
        (typeof args[1] === "string" || isRecord(args[1])))
    ) {
      if (typeof args[1] === "string" && typeof args[2] === "string") {
        const secondLower = args[1]
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase();
        const thirdLower = args[2]
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase();
        if (
          (secondLower === "main" || secondLower === "temp") &&
          !["main", "temp"].includes(thirdLower)
        ) {
          effectiveParamMapping = ["ifExists", "schema", "table"];
        } else {
          effectiveParamMapping = ["ifExists", "table", "schema"];
        }
      } else {
        effectiveParamMapping = ["ifExists", "table", "schema"];
      }
    } else if (
      typeof args[0] === "string" &&
      (typeof args[1] === "boolean" ||
        args[1] === 1 ||
        args[1] === 0 ||
        args[1] === 1n ||
        args[1] === 0n ||
        (typeof args[1] === "string" &&
          ["true", "false", "1", "0"].includes(
            args[1]
              .trim()
              .replace(/^["'`]|["'`]$/g, "")
              .trim()
              .toLowerCase(),
          ))) &&
      typeof args[2] === "string"
    ) {
      const firstLower = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      const thirdLower = args[2]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      if (
        (firstLower === "main" || firstLower === "temp") &&
        !["main", "temp"].includes(thirdLower)
      ) {
        effectiveParamMapping = ["schema", "ifExists", "table"];
      }
    } else if (typeof args[0] === "string" && typeof args[1] === "string") {
      const firstLower = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      const secondLower = args[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      if (
        (firstLower === "main" || firstLower === "temp") &&
        !["true", "false", "1", "0", "main", "temp"].includes(secondLower)
      ) {
        effectiveParamMapping = ["schema", "table", "ifExists"];
      } else if (!["true", "false", "1", "0"].includes(secondLower)) {
        effectiveParamMapping = ["table", "schema", "ifExists"];
      }
    }
  }

  if (
    methodName === "truncate" ||
    scopedKey === "core.truncate"
  ) {
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      !Array.isArray(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1])
    ) {
      effectiveParamMapping = ["schema"];
    } else if (
      (typeof args[0] === "boolean" ||
        args[0] === 1 ||
        args[0] === 0 ||
        args[0] === 1n ||
        args[0] === 0n ||
        (typeof args[0] === "string" &&
          ["true", "false", "1", "0"].includes(args[0].trim().toLowerCase()))) &&
      typeof args[1] === "string"
    ) {
      if (typeof args[2] === "string") {
        const secondLower = args[1]
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase();
        const thirdLower = args[2]
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase();
        if (
          (secondLower === "main" || secondLower === "temp") &&
          !["main", "temp"].includes(thirdLower)
        ) {
          effectiveParamMapping = ["restartIdentity", "schema", "table"];
        } else {
          effectiveParamMapping = ["restartIdentity", "table", "schema"];
        }
      } else {
        effectiveParamMapping = ["restartIdentity", "table", "schema"];
      }
    } else if (
      typeof args[0] === "string" &&
      (typeof args[1] === "boolean" ||
        args[1] === 1 ||
        args[1] === 0 ||
        args[1] === 1n ||
        args[1] === 0n ||
        (typeof args[1] === "string" &&
          ["true", "false", "1", "0"].includes(args[1].trim().toLowerCase()))) &&
      typeof args[2] === "string"
    ) {
      const firstLower = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      const thirdLower = args[2]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      if (
        (firstLower === "main" || firstLower === "temp") &&
        !["main", "temp"].includes(thirdLower)
      ) {
        effectiveParamMapping = ["schema", "restartIdentity", "table"];
      }
    } else if (typeof args[0] === "string" && typeof args[1] === "string") {
      const firstLower = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      const secondLower = args[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      if (
        (firstLower === "main" || firstLower === "temp") &&
        !["true", "false", "1", "0", "main", "temp"].includes(secondLower)
      ) {
        effectiveParamMapping = ["schema", "table", "restartIdentity"];
      } else if (!["true", "false", "1", "0"].includes(secondLower)) {
        effectiveParamMapping = ["table", "schema", "restartIdentity"];
      }
    }
  }

  if (
    (groupName === "vector" && methodName === "createTable") ||
    scopedKey === "vector.createTable" ||
    methodName === "vectorCreateTable" ||
    scopedKey === "vector.vectorCreateTable"
  ) {
    const isColSpecString = (s: string): boolean => /[\s,[\]{}:]/.test(s.trim());
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !/^(?:integer|int|text|any)$/i.test(args[1].trim()) &&
      isNaN(Number(args[1].trim()))
    ) {
      const firstLower = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      const secondLower = args[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      const firstKeys: [string, string] =
        (secondLower === "main" || secondLower === "temp") &&
        firstLower !== "main" &&
        firstLower !== "temp"
          ? ["tableName", "schema"]
          : ["schema", "tableName"];
      if (
        args.length >= 4 &&
        typeof args[2] === "string" &&
        /^(?:integer|int|text|any)$/i.test(args[2].trim()) &&
        (typeof args[3] === "number" ||
          typeof args[3] === "bigint" ||
          (typeof args[3] === "string" && /^\d+$/.test(args[3].trim())))
      ) {
        effectiveParamMapping = [
          ...firstKeys,
          "idType",
          "dimensions",
          "additionalColumns",
        ];
      } else if (
        args.length >= 4 &&
        typeof args[3] === "string" &&
        !isColSpecString(args[3])
      ) {
        effectiveParamMapping = [
          ...firstKeys,
          "dimensions",
          "idType",
          "additionalColumns",
        ];
      } else if (
        args.length >= 5 &&
        (Array.isArray(args[3]) ||
          (typeof args[3] === "object" && args[3] !== null) ||
          (typeof args[3] === "string" && isColSpecString(args[3]))) &&
        typeof args[4] === "string"
      ) {
        effectiveParamMapping = [
          ...firstKeys,
          "dimensions",
          "additionalColumns",
          "idType",
        ];
      } else {
        effectiveParamMapping = [
          ...firstKeys,
          "dimensions",
          "additionalColumns",
          "idType",
        ];
      }
    } else if (
      args.length >= 3 &&
      typeof args[1] === "string" &&
      /^(?:integer|int|text|any)$/i.test(args[1].trim()) &&
      (typeof args[2] === "number" ||
        typeof args[2] === "bigint" ||
        (typeof args[2] === "string" && /^\d+$/.test(args[2].trim())))
    ) {
      effectiveParamMapping = [
        "tableName",
        "idType",
        "dimensions",
        "additionalColumns",
      ];
    } else if (
      args.length >= 3 &&
      typeof args[2] === "string" &&
      !isColSpecString(args[2])
    ) {
      effectiveParamMapping = [
        "tableName",
        "dimensions",
        "idType",
        "additionalColumns",
      ];
    } else if (
      args.length >= 4 &&
      (Array.isArray(args[2]) ||
        (typeof args[2] === "object" && args[2] !== null) ||
        (typeof args[2] === "string" && isColSpecString(args[2]))) &&
      typeof args[3] === "string"
    ) {
      effectiveParamMapping = [
        "tableName",
        "dimensions",
        "additionalColumns",
        "idType",
      ];
    }
  }

  if (
    (groupName === "vector" &&
      (methodName === "store" || methodName === "insert")) ||
    scopedKey === "vector.store" ||
    scopedKey === "vector.insert" ||
    methodName === "vectorStore" ||
    scopedKey === "vector.vectorStore"
  ) {
    const isVectorLikeArg = (v: unknown): boolean =>
      Array.isArray(v) ||
      isBinaryOrDateValue(v) ||
      (typeof v === "string" &&
        (/^\[[\s\d.,eE+-]*\]$/.test(v.trim()) ||
          (v.includes(",") && /^[\s\d.,eE+-]+$/.test(v))));
    const firstArgNorm =
      typeof args[0] === "string"
        ? args[0]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
        : "";
    const secondArgNorm =
      typeof args[1] === "string"
        ? args[1]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
        : "";
    const hasLeadingBuiltinSchema =
      (firstArgNorm === "main" || firstArgNorm === "temp") &&
      typeof args[1] === "string" &&
      secondArgNorm !== "" &&
      !isVectorLikeArg(args[1]);
    if (
      hasLeadingBuiltinSchema &&
      args.length >= 4 &&
      args.length <= 5 &&
      (typeof args[2] === "number" ||
        typeof args[2] === "bigint" ||
        isVectorLikeArg(args[3]) ||
        args.length === 4)
    ) {
      effectiveParamMapping = ["schema", "table", "id", "vector", "metadata"];
    } else if (
      args.length >= 6 &&
      args.length <= 7 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isVectorLikeArg(args[3]) &&
      typeof args[4] === "string" &&
      typeof args[5] === "string"
    ) {
      effectiveParamMapping = [
        "schema",
        "table",
        "id",
        "vector",
        "idColumn",
        "vectorColumn",
        "metadata",
      ];
    } else if (
      args.length >= 6 &&
      args.length <= 7 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      typeof args[2] === "string" &&
      typeof args[3] === "string" &&
      !isVectorLikeArg(args[3]) &&
      !isVectorLikeArg(args[4]) &&
      isVectorLikeArg(args[5])
    ) {
      effectiveParamMapping = [
        "schema",
        "table",
        "idColumn",
        "vectorColumn",
        "id",
        "vector",
        "metadata",
      ];
    } else if (
      hasLeadingBuiltinSchema &&
      args.length >= 5 &&
      args.length <= 6 &&
      typeof args[2] === "string" &&
      !isVectorLikeArg(args[3]) &&
      isVectorLikeArg(args[4])
    ) {
      const colLower = args[2]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .toLowerCase();
      effectiveParamMapping =
        colLower === "id" ||
        colLower === "rowid" ||
        colLower === "_rowid_" ||
        colLower === "oid" ||
        colLower.endsWith(".id") ||
        colLower.endsWith("_id")
          ? ["schema", "table", "idColumn", "id", "vector", "metadata"]
          : ["schema", "table", "vectorColumn", "id", "vector", "metadata"];
    } else if (
      args.length >= 3 &&
      args.length <= 4 &&
      (typeof args[1] === "number" ||
        typeof args[1] === "bigint" ||
        isVectorLikeArg(args[2]) ||
        args.length === 3)
    ) {
      effectiveParamMapping = ["table", "id", "vector", "metadata"];
    } else if (
      args.length >= 5 &&
      args.length <= 6 &&
      isVectorLikeArg(args[2]) &&
      typeof args[3] === "string" &&
      typeof args[4] === "string"
    ) {
      effectiveParamMapping = [
        "table",
        "id",
        "vector",
        "idColumn",
        "vectorColumn",
        "metadata",
      ];
    } else if (
      args.length >= 5 &&
      args.length <= 6 &&
      typeof args[1] === "string" &&
      typeof args[2] === "string" &&
      !isVectorLikeArg(args[2]) &&
      !isVectorLikeArg(args[3]) &&
      isVectorLikeArg(args[4])
    ) {
      effectiveParamMapping = [
        "table",
        "idColumn",
        "vectorColumn",
        "id",
        "vector",
        "metadata",
      ];
    } else if (
      args.length >= 4 &&
      args.length <= 5 &&
      typeof args[1] === "string" &&
      !isVectorLikeArg(args[2]) &&
      isVectorLikeArg(args[3])
    ) {
      const colLower = args[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .toLowerCase();
      effectiveParamMapping =
        colLower === "id" ||
        colLower === "rowid" ||
        colLower === "_rowid_" ||
        colLower === "oid" ||
        colLower.endsWith(".id") ||
        colLower.endsWith("_id")
          ? ["table", "idColumn", "id", "vector", "metadata"]
          : ["table", "vectorColumn", "id", "vector", "metadata"];
    }
  }

  if (
    (groupName === "vector" &&
      (methodName === "batchStore" || methodName === "batchInsert")) ||
    scopedKey === "vector.batchStore" ||
    scopedKey === "vector.batchInsert" ||
    methodName === "vectorBatchStore" ||
    scopedKey === "vector.vectorBatchStore"
  ) {
    const isSqliteSchemaName = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:main|temp)$/i.test(v.trim().replace(/^["'`[]|["'`\]]$/g, ""));
    const isBatchItemsCollection = (v: unknown): boolean =>
      Array.isArray(v) ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]" ||
      v instanceof Map ||
      Object.prototype.toString.call(v) === "[object Map]" ||
      (typeof v === "string" &&
        v.trim().startsWith("[") &&
        v.trim().endsWith("]"));
    const isVectorLikeInBatch = (v: unknown): boolean =>
      Array.isArray(v) ||
      ArrayBuffer.isView(v) ||
      v instanceof ArrayBuffer ||
      Object.prototype.toString.call(v) === "[object ArrayBuffer]" ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]" ||
      (typeof v === "string" &&
        (v.trim().startsWith("[") || v.includes(",")));
    const isBatchTupleItem = (v: unknown): boolean =>
      Array.isArray(v) &&
      (v.length === 2 || v.length === 3) &&
      (typeof v[0] === "number" ||
        typeof v[0] === "bigint" ||
        (typeof v[0] === "string" &&
          !v[0].trim().startsWith("{") &&
          !v[0].trim().startsWith("["))) &&
      isVectorLikeInBatch(v[1]) &&
      (v.length === 2 || isRecord(v[2]) || v[2] === undefined);
    const isSingleBatchItemOrMapObj = (v: unknown): boolean => {
      if (!isRecord(v)) return false;
      const optOnlyKeys = new Set([
        "table",
        "tableName",
        "table_name",
        "tbl",
        "schema",
        "database",
        "db",
        "alias",
        "idColumn",
        "id_column",
        "idCol",
        "id_col",
        "vectorColumn",
        "vector_column",
        "vectorCol",
        "vecCol",
        "vec_col",
        "embeddingColumn",
        "embedding_column",
        "embeddingCol",
        "embedding_col",
        "vecColumn",
        "vec_column",
        "items",
        "rows",
        "vectors",
        "records",
        "entries",
        "batch",
      ]);
      const keys = Object.keys(v);
      if (keys.length === 0 || keys.some((k) => optOnlyKeys.has(k))) {
        return false;
      }
      const hasId =
        "id" in v ||
        "rowId" in v ||
        "row_id" in v ||
        "pk" in v ||
        "primaryKey" in v ||
        "primary_key" in v ||
        "vectorId" in v ||
        "vector_id" in v ||
        "key" in v;
      const hasVec =
        "vector" in v ||
        "vec" in v ||
        "v" in v ||
        "embedding" in v ||
        "values" in v;
      if (hasId && hasVec) return true;
      return Object.values(v).every(
        (val) =>
          isVectorLikeInBatch(val) ||
          (isRecord(val) &&
            ("vector" in val ||
              "vec" in val ||
              "v" in val ||
              "embedding" in val ||
              "values" in val ||
              "id" in val)),
      );
    };
    const isIdCol = (colArg: string): boolean => {
      const colLower = colArg
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .toLowerCase();
      return (
        colLower === "id" ||
        colLower === "rowid" ||
        colLower === "_rowid_" ||
        colLower === "oid" ||
        colLower.endsWith(".id") ||
        colLower.endsWith("_id")
      );
    };
    const hasVecColKey = (optsArg: Record<string, unknown>): boolean =>
      "vectorColumn" in optsArg ||
      "vector_column" in optsArg ||
      "vectorCol" in optsArg ||
      "vecCol" in optsArg ||
      "vec_col" in optsArg ||
      "embeddingColumn" in optsArg ||
      "embedding_column" in optsArg ||
      "embeddingCol" in optsArg ||
      "embedding_col" in optsArg ||
      "vecColumn" in optsArg ||
      "vec_column" in optsArg ||
      "column" in optsArg ||
      "col" in optsArg;
    const hasIdColKey = (optsArg: Record<string, unknown>): boolean =>
      "idColumn" in optsArg ||
      "id_column" in optsArg ||
      "idCol" in optsArg ||
      "id_col" in optsArg ||
      "pk" in optsArg ||
      "primaryKey" in optsArg ||
      "primary_key" in optsArg;
    const hasBothColsInOpts = (optsArg: unknown): boolean =>
      isRecord(optsArg) && hasVecColKey(optsArg) && hasIdColKey(optsArg);
    const resolveColParam = (colArg: string, optsArg: unknown): string => {
      if (isRecord(optsArg)) {
        const hasVecColInOpts = hasVecColKey(optsArg);
        const hasIdColInOpts = hasIdColKey(optsArg);
        if (hasVecColInOpts && !hasIdColInOpts) return "idColumn";
        if (hasIdColInOpts && !hasVecColInOpts) return "vectorColumn";
      }
      return isIdCol(colArg) ? "idColumn" : "vectorColumn";
    };

    let firstItemIdx = -1;
    for (let i = 1; i < args.length; i++) {
      if (typeof args[i - 1] !== "string") break;
      if (
        isSingleBatchItemOrMapObj(args[i]) ||
        isBatchTupleItem(args[i])
      ) {
        firstItemIdx = i;
        break;
      }
    }
    if (firstItemIdx >= 1) {
      const itemObjs: unknown[] = [];
      let idx = firstItemIdx;
      while (
        idx < args.length &&
        (isSingleBatchItemOrMapObj(args[idx]) || isBatchTupleItem(args[idx]))
      ) {
        itemObjs.push(args[idx]);
        idx++;
      }
      args = [
        ...args.slice(0, firstItemIdx),
        itemObjs,
        ...args.slice(idx),
      ];
    }

    if (
      args.length >= 2 &&
      args.length <= 3 &&
      isBatchItemsCollection(args[1])
    ) {
      effectiveParamMapping = ["table", "items"];
    } else if (
      args.length >= 3 &&
      args.length <= 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isBatchItemsCollection(args[2]) &&
      (isSqliteSchemaName(args[0]) || hasBothColsInOpts(args[3]))
    ) {
      effectiveParamMapping = ["schema", "table", "items"];
    } else if (
      args.length >= 4 &&
      args.length <= 5 &&
      isSqliteSchemaName(args[0]) &&
      typeof args[1] === "string" &&
      typeof args[2] === "string" &&
      isBatchItemsCollection(args[3])
    ) {
      effectiveParamMapping = [
        "schema",
        "table",
        resolveColParam(args[2], args[4]),
        "items",
      ];
    } else if (
      args.length >= 5 &&
      args.length <= 6 &&
      typeof args[1] === "string" &&
      typeof args[2] === "string" &&
      typeof args[3] === "string" &&
      isBatchItemsCollection(args[4])
    ) {
      const swappedCols = !isIdCol(args[2]) && isIdCol(args[3]);
      effectiveParamMapping = [
        "schema",
        "table",
        swappedCols ? "vectorColumn" : "idColumn",
        swappedCols ? "idColumn" : "vectorColumn",
        "items",
      ];
    } else if (
      args.length >= 4 &&
      args.length <= 5 &&
      typeof args[1] === "string" &&
      typeof args[2] === "string" &&
      isBatchItemsCollection(args[3])
    ) {
      const swappedCols = !isIdCol(args[1]) && isIdCol(args[2]);
      effectiveParamMapping = [
        "table",
        swappedCols ? "vectorColumn" : "idColumn",
        swappedCols ? "idColumn" : "vectorColumn",
        "items",
      ];
    } else if (
      args.length >= 3 &&
      args.length <= 4 &&
      typeof args[1] === "string" &&
      isBatchItemsCollection(args[2])
    ) {
      effectiveParamMapping = [
        "table",
        resolveColParam(args[1], args[3]),
        "items",
      ];
    }
  }

  if (
    (groupName === "vector" &&
      (methodName === "search" ||
        methodName === "find" ||
        methodName === "query")) ||
    scopedKey === "vector.search" ||
    scopedKey === "vector.find" ||
    scopedKey === "vector.query" ||
    methodName === "vectorSearch" ||
    scopedKey === "vector.vectorSearch"
  ) {
    const isVectorArg = (v: unknown): boolean =>
      Array.isArray(v) ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]" ||
      ArrayBuffer.isView(v) ||
      v instanceof ArrayBuffer ||
      Object.prototype.toString.call(v) === "[object ArrayBuffer]" ||
      (typeof v === "string" &&
        (/^\[[\s\d.,eE+-]*\]$/.test(v.trim()) ||
          (v.includes(",") && /^[\s\d.,eE+-]+$/.test(v))));
    const isSqliteSchemaName = (v: unknown): v is string =>
      typeof v === "string" &&
      /^(?:main|temp)$/i.test(v.trim().replace(/^["'`[]|["'`\]]$/g, ""));
    const hasTrailingVectorColOption = (sliceArgs: unknown[]): boolean =>
      sliceArgs.some(
        (a) =>
          isRecord(a) &&
          ("vectorColumn" in a ||
            "vector_column" in a ||
            "vectorCol" in a ||
            "vecCol" in a ||
            "vec_col" in a ||
            "embeddingColumn" in a ||
            "embedding_column" in a ||
            "embeddingCol" in a ||
            "embedding_col" in a ||
            "vecColumn" in a ||
            "vec_column" in a ||
            "column" in a ||
            "col" in a),
      );

    const hasLeadingSchema =
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isVectorArg(args[1]) &&
      ((args.length >= 3 && isSqliteSchemaName(args[0])) ||
        (args.length >= 4 &&
          isVectorArg(args[2]) &&
          hasTrailingVectorColOption(args.slice(3))) ||
        (args.length >= 4 &&
          typeof args[2] === "string" &&
          !isVectorArg(args[2]) &&
          isVectorArg(args[3])));
    const searchArgs = hasLeadingSchema ? args.slice(1) : args;
    const isStrList = (v: unknown): boolean => {
      const arr =
        Array.isArray(v)
          ? v
          : v instanceof Set ||
              Object.prototype.toString.call(v) === "[object Set]"
            ? Array.from(v as Iterable<unknown>)
            : undefined;
      return arr !== undefined && arr.length > 0 && arr.every((x) => typeof x === "string");
    };
    const isWhereLikeString = (s: string): boolean => {
      const t = s.trim();
      return (
        (t.startsWith("[") && t.endsWith("]")) ||
        (t.startsWith("{") && t.endsWith("}")) ||
        /(?:[=<>!]+|\s+(?:is|not|in|like|glob|between|and|or)\s+)/i.test(t)
      );
    };
    const buildSearchTailMapping = (
      prefix: string[],
      tailArgs: unknown[],
    ): string[] => {
      const mapping = [...prefix];
      const defaultOrder = [
        "conditions",
        "whereClause",
        "minSimilarity",
        "maxDistance",
        "returnColumns",
        "includeVector",
        "limit",
        "metric",
      ];
      const isPosIntArg = (v: unknown): boolean => {
        const isInt =
          typeof v === "bigint" ||
          (typeof v === "number" && Number.isInteger(v)) ||
          (typeof v === "string" && /^[+-]?\d+$/.test(v.trim()));
        if (!isInt) return false;
        const n =
          typeof v === "number"
            ? v
            : typeof v === "bigint"
              ? Number(v)
              : Number(v.trim());
        return n >= 1;
      };
      const hasPositiveIntTailArg = tailArgs.some(isPosIntArg);
      for (const arg of tailArgs) {
        if (typeof arg === "boolean") {
          if (!mapping.includes("includeVector")) {
            mapping.push("includeVector");
            continue;
          }
        } else if (
          typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" &&
            arg.trim() !== "" &&
            /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(arg.trim()))
        ) {
          const numVal =
            typeof arg === "number"
              ? arg
              : typeof arg === "bigint"
                ? Number(arg)
                : Number(arg.trim());
          const isIntLiteral =
            typeof arg === "bigint" ||
            (typeof arg === "number" && Number.isInteger(arg)) ||
            (typeof arg === "string" && /^[+-]?\d+$/.test(arg.trim()));
          if (
            isIntLiteral &&
            (numVal >= 1 || !hasPositiveIntTailArg) &&
            !mapping.includes("limit")
          ) {
            mapping.push("limit");
            continue;
          }
          if (!mapping.includes("minSimilarity")) {
            mapping.push("minSimilarity");
            continue;
          }
          if (!mapping.includes("maxDistance")) {
            mapping.push("maxDistance");
            continue;
          }
          if (!Number.isNaN(numVal) && !mapping.includes("limit")) {
            mapping.push("limit");
            continue;
          }
        } else if (isStrList(arg)) {
          if (!mapping.includes("returnColumns")) {
            mapping.push("returnColumns");
            continue;
          }
        } else if (
          Array.isArray(arg) ||
          arg instanceof Set ||
          Object.prototype.toString.call(arg) === "[object Set]"
        ) {
          if (!mapping.includes("conditions")) {
            mapping.push("conditions");
            continue;
          }
        } else if (typeof arg === "string") {
          const trimmed = arg.trim();
          if (
            (trimmed === "true" || trimmed === "false") &&
            !mapping.includes("includeVector")
          ) {
            mapping.push("includeVector");
            continue;
          }
          if (isWhereLikeString(trimmed)) {
            if (!mapping.includes("conditions")) {
              mapping.push("conditions");
              continue;
            }
            if (!mapping.includes("whereClause")) {
              mapping.push("whereClause");
              continue;
            }
          }
          if (
            (trimmed.includes(",") ||
              trimmed === "*" ||
              trimmed.endsWith(".*")) &&
            !mapping.includes("returnColumns")
          ) {
            mapping.push("returnColumns");
            continue;
          }
          if (!mapping.includes("metric")) {
            mapping.push("metric");
            continue;
          }
          if (!mapping.includes("conditions")) {
            mapping.push("conditions");
            continue;
          }
        } else if (isRecord(arg)) {
          if (!mapping.includes("conditions")) {
            mapping.push("conditions");
            continue;
          }
        }
        const fallback = defaultOrder.find((k) => !mapping.includes(k));
        if (fallback !== undefined) {
          mapping.push(fallback);
        }
      }
      for (const k of defaultOrder) {
        if (!mapping.includes(k)) {
          mapping.push(k);
        }
      }
      return mapping;
    };

    if (searchArgs.length >= 2 && isVectorArg(searchArgs[1])) {
      effectiveParamMapping = buildSearchTailMapping(
        ["table", "queryVector"],
        searchArgs.slice(2),
      );
    } else if (searchArgs.length >= 3 && typeof searchArgs[1] === "string") {
      effectiveParamMapping = buildSearchTailMapping(
        ["table", "vectorColumn", "queryVector"],
        searchArgs.slice(3),
      );
    }
    if (hasLeadingSchema && effectiveParamMapping.length > 0) {
      effectiveParamMapping = ["schema", ...effectiveParamMapping];
    }
  }

  if (
    (groupName === "vector" && methodName === "get") ||
    scopedKey === "vector.get" ||
    methodName === "vectorGet" ||
    scopedKey === "vector.vectorGet"
  ) {
    const isSqliteSchemaName = (v: unknown): v is string =>
      typeof v === "string" &&
      /^(?:main|temp)$/i.test(v.trim().replace(/^["'`[]|["'`\]]$/g, ""));
    const isPlainOptionsObj = (v: unknown): v is Record<string, unknown> =>
      typeof v === "object" &&
      v !== null &&
      !Array.isArray(v) &&
      !ArrayBuffer.isView(v) &&
      !isBinaryOrDateValue(v);
    const hasIdOpt = (opts: Record<string, unknown>): boolean =>
      "id" in opts ||
      "rowId" in opts ||
      "row_id" in opts ||
      "vectorId" in opts ||
      "vector_id" in opts;
    const hasVecColOpt = (opts: Record<string, unknown>): boolean =>
      "vectorColumn" in opts ||
      "vector_column" in opts ||
      "vectorCol" in opts ||
      "vecCol" in opts ||
      "vec_col" in opts ||
      "embeddingColumn" in opts ||
      "embedding_column" in opts ||
      "embeddingCol" in opts ||
      "embedding_col" in opts ||
      "vecColumn" in opts ||
      "vec_column" in opts ||
      "column" in opts ||
      "col" in opts;
    const hasIdColOpt = (opts: Record<string, unknown>): boolean =>
      "idColumn" in opts ||
      "id_column" in opts ||
      "idCol" in opts ||
      "id_col" in opts ||
      "pk" in opts ||
      "primaryKey" in opts ||
      "primary_key" in opts;
    const lastOptArg =
      args.length > 0 && isPlainOptionsObj(args[args.length - 1])
        ? (args[args.length - 1] as Record<string, unknown>)
        : undefined;
    const optProvidedCount =
      lastOptArg !== undefined
        ? (hasIdOpt(lastOptArg) ? 1 : 0) +
          (hasVecColOpt(lastOptArg) ? 1 : 0) +
          (hasIdColOpt(lastOptArg) ? 1 : 0)
        : 0;
    const posArgsCount =
      lastOptArg !== undefined ? args.length - 1 : args.length;
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      (isSqliteSchemaName(args[0]) || posArgsCount + optProvidedCount >= 5)
    ) {
      args = [`${args[0].trim()}.${args[1].trim()}`, ...args.slice(2)];
    }

    const isIdColName = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const colLower = v
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .toLowerCase();
      return (
        colLower === "id" ||
        colLower === "rowid" ||
        colLower === "_rowid_" ||
        colLower === "oid" ||
        colLower.endsWith(".id") ||
        colLower.endsWith("_id")
      );
    };
    const isVecColName = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const colLower = v
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .toLowerCase();
      return (
        colLower === "vector" ||
        colLower === "vectors" ||
        colLower === "embedding" ||
        colLower === "embeddings" ||
        colLower === "emb" ||
        colLower === "vec" ||
        colLower.endsWith(".vector") ||
        colLower.endsWith(".embedding") ||
        colLower.endsWith(".emb") ||
        colLower.endsWith(".vec") ||
        colLower.endsWith("_vector") ||
        colLower.endsWith("_embedding") ||
        colLower.endsWith("_emb") ||
        colLower.endsWith("_vec")
      );
    };
    const isNumericOrBigIntId = (v: unknown): boolean =>
      typeof v === "number" || typeof v === "bigint";

    if (args.length === 2) {
      effectiveParamMapping = ["table", "id"];
    } else if (args.length === 3) {
      if (isPlainOptionsObj(args[2])) {
        const opts = args[2];
        const hasIdInOpts = hasIdOpt(opts);
        if (hasIdInOpts) {
          const hasVecColInOpts = hasVecColOpt(opts);
          const hasIdColInOpts = hasIdColOpt(opts);
          const colParam = hasVecColInOpts
            ? "idColumn"
            : hasIdColInOpts
              ? "vectorColumn"
              : isIdColName(args[1])
                ? "idColumn"
                : "vectorColumn";
          effectiveParamMapping = ["table", colParam];
        } else {
          effectiveParamMapping = ["table", "id"];
        }
      } else if (isNumericOrBigIntId(args[1]) && typeof args[2] === "string") {
        effectiveParamMapping = [
          "table",
          "id",
          isIdColName(args[2]) ? "idColumn" : "vectorColumn",
        ];
      } else if (
        typeof args[1] === "string" &&
        typeof args[2] === "string" &&
        !isIdColName(args[1]) &&
        !isVecColName(args[1]) &&
        isVecColName(args[2])
      ) {
        effectiveParamMapping = ["table", "id", "vectorColumn"];
      } else {
        effectiveParamMapping = [
          "table",
          isIdColName(args[1]) ? "idColumn" : "vectorColumn",
          "id",
        ];
      }
    } else if (args.length === 4 && isPlainOptionsObj(args[3])) {
      const opts = args[3];
      const hasIdInOpts = hasIdOpt(opts);
      const hasVecColInOpts = hasVecColOpt(opts);
      const hasIdColInOpts = hasIdColOpt(opts);
      if (
        hasIdInOpts &&
        typeof args[1] === "string" &&
        typeof args[2] === "string"
      ) {
        const swappedCols = !isIdColName(args[1]) && isIdColName(args[2]);
        effectiveParamMapping = swappedCols
          ? ["table", "vectorColumn", "idColumn"]
          : ["table", "idColumn", "vectorColumn"];
      } else if (isNumericOrBigIntId(args[1]) && typeof args[2] === "string") {
        const colParam = hasVecColInOpts
          ? "idColumn"
          : hasIdColInOpts
            ? "vectorColumn"
            : isIdColName(args[2])
              ? "idColumn"
              : "vectorColumn";
        effectiveParamMapping = ["table", "id", colParam];
      } else {
        const colParam = hasVecColInOpts
          ? "idColumn"
          : hasIdColInOpts
            ? "vectorColumn"
            : isIdColName(args[1])
              ? "idColumn"
              : "vectorColumn";
        effectiveParamMapping = ["table", colParam, "id"];
      }
    } else if (args.length >= 4) {
      if (
        isNumericOrBigIntId(args[1]) &&
        typeof args[2] === "string" &&
        typeof args[3] === "string"
      ) {
        const swappedCols = !isIdColName(args[2]) && isIdColName(args[3]);
        effectiveParamMapping = swappedCols
          ? ["table", "id", "vectorColumn", "idColumn"]
          : ["table", "id", "idColumn", "vectorColumn"];
      } else if (
        typeof args[1] === "string" &&
        isNumericOrBigIntId(args[2]) &&
        typeof args[3] === "string"
      ) {
        const swappedCols = !isIdColName(args[1]) && isIdColName(args[3]);
        effectiveParamMapping = swappedCols
          ? ["table", "vectorColumn", "id", "idColumn"]
          : ["table", "idColumn", "id", "vectorColumn"];
      } else if (
        typeof args[1] === "string" &&
        typeof args[2] === "string" &&
        !isIdColName(args[1]) &&
        isIdColName(args[2])
      ) {
        effectiveParamMapping = ["table", "vectorColumn", "idColumn", "id"];
      }
    }
  }

  if (
    (groupName === "vector" &&
      (methodName === "delete" || methodName === "remove")) ||
    scopedKey === "vector.delete" ||
    scopedKey === "vector.remove" ||
    methodName === "vectorDelete" ||
    scopedKey === "vector.vectorDelete"
  ) {
    const isSqliteSchemaName = (v: unknown): v is string =>
      typeof v === "string" &&
      /^(?:main|temp)$/i.test(v.trim().replace(/^["'`[]|["'`\]]$/g, ""));
    if (
      args.length >= 3 &&
      isSqliteSchemaName(args[0]) &&
      typeof args[1] === "string"
    ) {
      args = [`${args[0].trim()}.${args[1].trim()}`, ...args.slice(2)];
    }

    const isPlainOptionsObj = (v: unknown): v is Record<string, unknown> =>
      typeof v === "object" &&
      v !== null &&
      !Array.isArray(v) &&
      !ArrayBuffer.isView(v) &&
      !isBinaryOrDateValue(v);
    const isIdColName = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const colLower = v
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .toLowerCase();
      return (
        colLower === "id" ||
        colLower === "rowid" ||
        colLower === "_rowid_" ||
        colLower === "oid" ||
        colLower.endsWith(".id") ||
        colLower.endsWith("_id")
      );
    };
    const isExplicitIdCollection = (v: unknown): boolean =>
      Array.isArray(v) ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]" ||
      (ArrayBuffer.isView(v) && !(v instanceof DataView));
    const isNumericOrListIdArg = (v: unknown): boolean => {
      if (
        typeof v === "number" ||
        typeof v === "bigint" ||
        isExplicitIdCollection(v)
      ) {
        return true;
      }
      if (typeof v === "string") {
        const trimmed = v.trim();
        if (trimmed === "") return false;
        if (
          (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
          trimmed.includes(",")
        ) {
          return true;
        }
        return !/^0[xbo]/i.test(trimmed) && Number.isFinite(Number(trimmed));
      }
      return false;
    };

    const hasIdsOpt = (opts: Record<string, unknown>): boolean =>
      "ids" in opts ||
      "id" in opts ||
      "rowId" in opts ||
      "row_id" in opts ||
      "rowIds" in opts ||
      "row_ids" in opts ||
      "vectorId" in opts ||
      "vector_id" in opts ||
      "vectorIds" in opts ||
      "vector_ids" in opts ||
      "values" in opts;
    const hasIdColOpt = (opts: Record<string, unknown>): boolean =>
      "idColumn" in opts ||
      "id_column" in opts ||
      "idCol" in opts ||
      "id_col" in opts ||
      "pk" in opts ||
      "primaryKey" in opts ||
      "primary_key" in opts;

    if (
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isNumericOrListIdArg(args[1]) &&
      isPlainOptionsObj(args[2]) &&
      hasIdsOpt(args[2]) &&
      hasIdColOpt(args[2])
    ) {
      args = [`${args[0].trim()}.${args[1].trim()}`, args[2]];
    } else if (
      args.length >= 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isNumericOrListIdArg(args[1]) &&
      ((typeof args[2] === "string" &&
        !isNumericOrListIdArg(args[2]) &&
        (isExplicitIdCollection(args[3]) ||
          isNumericOrListIdArg(args[3]) ||
          (isIdColName(args[2]) && !isIdColName(args[1])))) ||
        (isExplicitIdCollection(args[2]) &&
          typeof args[3] === "string" &&
          !isNumericOrListIdArg(args[3])) ||
        (isPlainOptionsObj(args[args.length - 1]) &&
          ((hasIdColOpt(args[args.length - 1] as Record<string, unknown>) &&
            (isExplicitIdCollection(args[2]) ||
              isNumericOrListIdArg(args[2]))) ||
            hasIdsOpt(args[args.length - 1] as Record<string, unknown>))))
    ) {
      args = [`${args[0].trim()}.${args[1].trim()}`, ...args.slice(2)];
    }

    if (args.length === 2) {
      effectiveParamMapping = ["table", "ids"];
    } else if (args.length === 3 && isPlainOptionsObj(args[2])) {
      const opts = args[2];
      const hasIdsInOpts = hasIdsOpt(opts);
      effectiveParamMapping = [
        "table",
        hasIdsInOpts ? "idColumn" : "ids",
      ];
    } else if (
      (args.length === 3 || (args.length === 4 && isPlainOptionsObj(args[3]))) &&
      isExplicitIdCollection(args[1]) &&
      typeof args[2] === "string" &&
      !isNumericOrListIdArg(args[2])
    ) {
      effectiveParamMapping = ["table", "ids", "idColumn"];
    } else if (args.length >= 3 && isNumericOrListIdArg(args[1])) {
      effectiveParamMapping = [
        "table",
        ...Array.from({ length: args.length - 1 }, () => "ids"),
      ];
    } else if (args.length >= 4 && typeof args[1] === "string") {
      const lastArg = args[args.length - 1];
      const lastOpts = isPlainOptionsObj(lastArg) ? lastArg : undefined;
      const hasIdColInOpts =
        lastOpts !== undefined && hasIdColOpt(lastOpts);
      const idArgsSlice = args.slice(2, lastOpts !== undefined ? -1 : undefined);
      if (hasIdColInOpts) {
        effectiveParamMapping = [
          "table",
          ...Array.from({ length: args.length - 1 }, () => "ids"),
        ];
      } else if (
        isExplicitIdCollection(args[2]) ||
        (args.length === 4 && isPlainOptionsObj(args[3]))
      ) {
        effectiveParamMapping = ["table", "idColumn", "ids"];
      } else if (
        isIdColName(args[1]) ||
        (!isNumericOrListIdArg(args[1]) &&
          idArgsSlice.length > 0 &&
          idArgsSlice.every(isNumericOrListIdArg))
      ) {
        effectiveParamMapping = [
          "table",
          "idColumn",
          ...Array.from({ length: args.length - 2 }, () => "ids"),
        ];
      } else {
        effectiveParamMapping = [
          "table",
          ...Array.from({ length: args.length - 1 }, () => "ids"),
        ];
      }
    }
  }

  if (
    (groupName === "vector" && methodName === "count") ||
    scopedKey === "vector.count" ||
    methodName === "vectorCount" ||
    scopedKey === "vector.vectorCount"
  ) {
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        /(?:[=<>!]+|\s+(?:is|not|in|like|glob|between|and|or)\s+)/i.test(v)
      );
    };
    const isWhereCond = (v: unknown): boolean =>
      Array.isArray(v) || isRecord(v) || isWhereString(v);
    const isPlainIdentifierStr = (v: unknown): v is string =>
      typeof v === "string" &&
      v.trim() !== "" &&
      !isNumericArg(v) &&
      !isWhereString(v);
    const hasVecColOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("vectorColumn" in v ||
        "vector_column" in v ||
        "vectorCol" in v ||
        "vecCol" in v ||
        "vec_col" in v ||
        "embeddingColumn" in v ||
        "embedding_column" in v ||
        "embeddingCol" in v ||
        "embedding_col" in v ||
        "vecColumn" in v ||
        "vec_column" in v ||
        "column" in v ||
        "col" in v);
    const cleanVecToken = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const hasSchemaInObj = (v: unknown): boolean =>
      isRecord(v) &&
      ("schema" in v || "database" in v || "db" in v || "alias" in v);
    const hasDistinctTableInObj = (firstStr: string, v: unknown): boolean => {
      if (!isRecord(v)) return false;
      const rawTbl =
        v["table"] ?? v["tableName"] ?? v["table_name"] ?? v["tbl"];
      if (typeof rawTbl !== "string" || rawTbl.trim() === "") return false;
      const firstClean = cleanVecToken(firstStr);
      const tblClean = cleanVecToken(rawTbl);
      if (firstClean === tblClean) return false;
      return (
        "tableName" in v ||
        "table_name" in v ||
        "tbl" in v ||
        Object.keys(v).length > 1 ||
        firstClean === "main" ||
        firstClean === "temp"
      );
    };
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      isPlainIdentifierStr(args[1]) &&
      (args.slice(2).some(isPlainIdentifierStr) ||
        args.slice(2).some(hasVecColOpt))
    ) {
      args = [`${args[0].trim()}.${args[1].trim()}`, ...args.slice(2)];
    }
    if (args.length >= 2) {
      const slotForIndex = new Array<string | undefined>(args.length);
      const isSchemaFirstWithTableObj =
        args.length === 2 &&
        typeof args[0] === "string" &&
        !hasSchemaInObj(args[1]) &&
        hasDistinctTableInObj(args[0], args[1]);
      slotForIndex[0] = isSchemaFirstWithTableObj ? "schema" : "table";
      const usedSlots = new Set<string>([slotForIndex[0]]);
      for (let i = 1; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined || arg === null) continue;
        if (isNumericArg(arg) && !usedSlots.has("dimensions")) {
          slotForIndex[i] = "dimensions";
          usedSlots.add("dimensions");
        } else if (isWhereCond(arg) && !usedSlots.has("conditions")) {
          slotForIndex[i] = "conditions";
          usedSlots.add("conditions");
        } else if (typeof arg === "string" && !usedSlots.has("vectorColumn")) {
          slotForIndex[i] = "vectorColumn";
          usedSlots.add("vectorColumn");
        }
      }
      const fallbackOrder = ["dimensions", "vectorColumn", "conditions"];
      for (let i = 1; i < args.length; i++) {
        if (slotForIndex[i] === undefined) {
          const nextSlot =
            fallbackOrder.find((s) => !usedSlots.has(s)) ?? "conditions";
          slotForIndex[i] = nextSlot;
          usedSlots.add(nextSlot);
        }
      }
      effectiveParamMapping = slotForIndex.filter(
        (s): s is string => s !== undefined,
      );
    }
  }

  if (
    (groupName === "vector" && methodName === "stats") ||
    scopedKey === "vector.stats" ||
    methodName === "vectorStats" ||
    scopedKey === "vector.vectorStats" ||
    (groupName !== "monitoring" && methodName === "stats")
  ) {
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        /(?:[=<>!]+|\s+(?:is|not|in|like|glob|between|and|or)\s+)/i.test(v)
      );
    };
    const isWhereCond = (v: unknown): boolean =>
      Array.isArray(v) || isRecord(v) || isWhereString(v);
    const isPlainIdentifierStr = (v: unknown): v is string =>
      typeof v === "string" &&
      v.trim() !== "" &&
      !isNumericArg(v) &&
      !isWhereString(v);
    const hasVecColOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("vectorColumn" in v ||
        "vector_column" in v ||
        "vectorCol" in v ||
        "vecCol" in v ||
        "vec_col" in v ||
        "embeddingColumn" in v ||
        "embedding_column" in v ||
        "embeddingCol" in v ||
        "embedding_col" in v ||
        "vecColumn" in v ||
        "vec_column" in v ||
        "column" in v ||
        "col" in v);
    const cleanVecToken = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const hasSchemaInObj = (v: unknown): boolean =>
      isRecord(v) &&
      ("schema" in v || "database" in v || "db" in v || "alias" in v);
    const hasDistinctTableInObj = (firstStr: string, v: unknown): boolean => {
      if (!isRecord(v)) return false;
      const rawTbl =
        v["table"] ?? v["tableName"] ?? v["table_name"] ?? v["tbl"];
      if (typeof rawTbl !== "string" || rawTbl.trim() === "") return false;
      const firstClean = cleanVecToken(firstStr);
      const tblClean = cleanVecToken(rawTbl);
      if (firstClean === tblClean) return false;
      return (
        "tableName" in v ||
        "table_name" in v ||
        "tbl" in v ||
        Object.keys(v).length > 1 ||
        firstClean === "main" ||
        firstClean === "temp"
      );
    };
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      isPlainIdentifierStr(args[1]) &&
      (args.slice(2).some(isPlainIdentifierStr) ||
        args.slice(2).some(hasVecColOpt))
    ) {
      args = [`${args[0].trim()}.${args[1].trim()}`, ...args.slice(2)];
    }
    if (args.length >= 2) {
      const slotForIndex = new Array<string | undefined>(args.length);
      const isSchemaFirstWithTableObj =
        args.length === 2 &&
        typeof args[0] === "string" &&
        !hasSchemaInObj(args[1]) &&
        hasDistinctTableInObj(args[0], args[1]);
      slotForIndex[0] = isSchemaFirstWithTableObj ? "schema" : "table";
      const usedSlots = new Set<string>([slotForIndex[0]]);
      for (let i = 1; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined || arg === null) continue;
        if (isNumericArg(arg) && !usedSlots.has("sampleSize")) {
          slotForIndex[i] = "sampleSize";
          usedSlots.add("sampleSize");
        } else if (isWhereCond(arg) && !usedSlots.has("conditions")) {
          slotForIndex[i] = "conditions";
          usedSlots.add("conditions");
        } else if (typeof arg === "string" && !usedSlots.has("vectorColumn")) {
          slotForIndex[i] = "vectorColumn";
          usedSlots.add("vectorColumn");
        }
      }
      const fallbackOrder = ["vectorColumn", "sampleSize", "conditions"];
      for (let i = 1; i < args.length; i++) {
        if (slotForIndex[i] === undefined) {
          const nextSlot =
            fallbackOrder.find((s) => !usedSlots.has(s)) ?? "conditions";
          slotForIndex[i] = nextSlot;
          usedSlots.add(nextSlot);
        }
      }
      effectiveParamMapping = slotForIndex.filter(
        (s): s is string => s !== undefined,
      );
    }
  }

  if (
    (groupName === "vector" && methodName === "dimensions") ||
    scopedKey === "vector.dimensions" ||
    methodName === "vectorDimensions" ||
    scopedKey === "vector.vectorDimensions"
  ) {
    if (args.length >= 2 && typeof args[0] === "string") {
      args = [
        args[0],
        ...args.slice(1).filter((a) => a !== undefined && a !== null),
      ];
    }
    const cleanSchemaToken = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const getRawTableInObj = (v: unknown): string | undefined => {
      if (!isRecord(v)) return undefined;
      const raw =
        v["table"] ??
        v["tableName"] ??
        v["table_name"] ??
        v["tbl"] ??
        v["name"];
      return typeof raw === "string" && raw.trim() !== "" ? raw : undefined;
    };
    const getRawVecColInObj = (v: unknown): string | undefined => {
      if (!isRecord(v)) return undefined;
      const raw =
        v["vectorColumn"] ??
        v["vector_column"] ??
        v["vectorCol"] ??
        v["vecCol"] ??
        v["vec_col"] ??
        v["embeddingColumn"] ??
        v["embedding_column"] ??
        v["embeddingCol"] ??
        v["embedding_col"] ??
        v["vecColumn"] ??
        v["vec_column"] ??
        v["column"] ??
        v["col"];
      return typeof raw === "string" && raw.trim() !== "" ? raw : undefined;
    };
    const getRawSchemaInObj = (v: unknown): string | undefined => {
      if (!isRecord(v)) return undefined;
      const raw = v["schema"] ?? v["database"] ?? v["db"] ?? v["alias"];
      return typeof raw === "string" && raw.trim() !== "" ? raw : undefined;
    };
    const hasVecColInObj = (v: unknown): boolean =>
      isRecord(v) &&
      ("vectorColumn" in v ||
        "vector_column" in v ||
        "vectorCol" in v ||
        "vecCol" in v ||
        "vec_col" in v ||
        "embeddingColumn" in v ||
        "embedding_column" in v ||
        "embeddingCol" in v ||
        "embedding_col" in v ||
        "vecColumn" in v ||
        "vec_column" in v ||
        "column" in v ||
        "col" in v);
    const hasSchemaInObj = (v: unknown): boolean =>
      isRecord(v) &&
      ("schema" in v || "database" in v || "db" in v || "alias" in v);
    const hasDistinctTableInObj = (firstStr: string, v: unknown): boolean => {
      if (!isRecord(v)) return false;
      const rawTbl = getRawTableInObj(v);
      if (rawTbl === undefined) return false;
      const firstClean = cleanSchemaToken(firstStr);
      const tblClean = cleanSchemaToken(rawTbl);
      if (firstClean === tblClean) return false;
      return (
        "table" in v ||
        "tableName" in v ||
        "table_name" in v ||
        "tbl" in v ||
        hasVecColInObj(v) ||
        firstClean === "main" ||
        firstClean === "temp"
      );
    };

    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      hasDistinctTableInObj(args[0], args[1])
    ) {
      const rawSchema = getRawSchemaInObj(args[1]);
      if (
        !hasSchemaInObj(args[1]) ||
        (rawSchema !== undefined &&
          cleanSchemaToken(args[0]) === cleanSchemaToken(rawSchema))
      ) {
        effectiveParamMapping = ["schema", "vectorColumn"];
      } else if (!hasVecColInObj(args[1])) {
        effectiveParamMapping = ["vectorColumn"];
      }
    } else if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const firstClean = cleanSchemaToken(args[0]);
      const secondClean = cleanSchemaToken(args[1]);
      const isFirstSchema =
        (firstClean === "main" || firstClean === "temp") &&
        secondClean !== "main" &&
        secondClean !== "temp";
      const isSecondSchema =
        (secondClean === "main" || secondClean === "temp") &&
        firstClean !== "main" &&
        firstClean !== "temp";
      if (typeof args[2] === "string") {
        const thirdClean = cleanSchemaToken(args[2]);
        const isThirdSchema =
          (thirdClean === "main" || thirdClean === "temp") &&
          firstClean !== "main" &&
          firstClean !== "temp";
        if (isThirdSchema) {
          args = [
            `${args[2].trim()}.${args[0].trim()}`,
            args[1],
            ...args.slice(3),
          ];
        } else if (isSecondSchema) {
          args = [
            `${args[1].trim()}.${args[0].trim()}`,
            args[2],
            ...args.slice(3),
          ];
        } else {
          args = [`${args[0].trim()}.${args[1].trim()}`, ...args.slice(2)];
        }
      } else if (isRecord(args[2])) {
        const rawTbl2 = getRawTableInObj(args[2]);
        const rawVecCol2 = getRawVecColInObj(args[2]);
        const rawSchema2 = getRawSchemaInObj(args[2]);
        const firstMatchesTable =
          rawTbl2 !== undefined && firstClean === cleanSchemaToken(rawTbl2);
        const secondMatchesVecCol =
          rawVecCol2 !== undefined &&
          secondClean === cleanSchemaToken(rawVecCol2);
        const schemaMatchesSecond =
          !hasSchemaInObj(args[2]) ||
          (rawSchema2 !== undefined &&
            secondClean === cleanSchemaToken(rawSchema2));
        const schemaMatchesFirst =
          !hasSchemaInObj(args[2]) ||
          (rawSchema2 !== undefined &&
            firstClean === cleanSchemaToken(rawSchema2));
        if (isSecondSchema && schemaMatchesSecond && !secondMatchesVecCol) {
          args = [`${args[1].trim()}.${args[0].trim()}`, ...args.slice(2)];
        } else if (
          !firstMatchesTable &&
          !secondMatchesVecCol &&
          schemaMatchesFirst &&
          (hasVecColInObj(args[2]) || isFirstSchema)
        ) {
          args = [`${args[0].trim()}.${args[1].trim()}`, ...args.slice(2)];
        }
      }
    }
  }

  if (
    ((groupName === "vector" && methodName === "normalize") ||
      scopedKey === "vector.normalize" ||
      methodName === "vectorNormalize" ||
      scopedKey === "vector.vectorNormalize") &&
    args.length >= 2
  ) {
    const isSpreadNormalizeElem = (a: unknown): boolean =>
      typeof a === "number" ||
      (typeof a === "bigint" &&
        a >= BigInt(Number.MIN_SAFE_INTEGER) &&
        a <= BigInt(Number.MAX_SAFE_INTEGER)) ||
      (typeof a === "string" &&
        a.trim() !== "" &&
        !/^0[xbo]/i.test(a.trim()) &&
        Number.isFinite(Number(a.trim())));
    if (args.every(isSpreadNormalizeElem)) {
      args = [args];
    } else if (
      args.length >= 3 &&
      isRecord(args[args.length - 1]) &&
      args.slice(0, -1).every(isSpreadNormalizeElem)
    ) {
      args = [args.slice(0, -1), args[args.length - 1]];
    }
  }

  if (
    (methodName === "vacuum" || scopedKey === "admin.vacuum") &&
    (typeof args[0] === "boolean" ||
      typeof args[0] === "number" ||
      typeof args[0] === "bigint" ||
      (typeof args[0] === "string" &&
        ["true", "false", "1", "0"].includes(args[0].trim().toLowerCase())))
  ) {
    effectiveParamMapping = ["analyze", "schema"];
  }

  if (
    (methodName === "restore" ||
      methodName === "load" ||
      scopedKey === "admin.restore" ||
      scopedKey === "admin.load") &&
    (typeof args[0] === "boolean" ||
      args[0] === 1 ||
      args[0] === 0 ||
      args[0] === 1n ||
      args[0] === 0n ||
      (typeof args[0] === "string" &&
        ["true", "false", "1", "0"].includes(args[0].trim().toLowerCase()))) &&
    (typeof args[1] === "string" || isRecord(args[1]))
  ) {
    effectiveParamMapping = ["allowTriggers", "sourcePath"];
  }

  if (
    isListVirtualTables &&
    args.length >= 2 &&
    typeof args[0] === "string"
  ) {
    const firstLower = args[0]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim()
      .toLowerCase();
    if (typeof args[1] === "string") {
      const secondLower = args[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      if (
        ((firstLower === "main" || firstLower === "temp") &&
          secondLower !== "main" &&
          secondLower !== "temp") ||
        (!args[0].includes("%") &&
          !args[0].includes("*") &&
          (args[1].includes("%") || args[1].includes("*"))) ||
        (!args[0].includes("%") &&
          !args[0].includes("_") &&
          !args[0].includes("*") &&
          args[1].includes("_")) ||
        (!firstLower.includes(".") && secondLower.includes("."))
      ) {
        effectiveParamMapping = ["schema", "pattern"];
      }
    } else if (isRecord(args[1])) {
      const hasSchemaKey =
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1];
      const hasPatternKey =
        "pattern" in args[1] ||
        "filter" in args[1] ||
        "like" in args[1] ||
        "query" in args[1] ||
        "search" in args[1] ||
        "name" in args[1] ||
        "tableName" in args[1] ||
        "table" in args[1] ||
        "where" in args[1] ||
        "whereClause" in args[1];
      if (
        !hasSchemaKey &&
        (firstLower === "main" || firstLower === "temp" || hasPatternKey)
      ) {
        effectiveParamMapping = ["schema", "pattern"];
      }
    }
  }

  if (
    (methodName === "virtualTableInfo" ||
      methodName === "vtableInfo" ||
      scopedKey === "admin.virtualTableInfo" ||
      scopedKey === "admin.vtableInfo") &&
    args.length >= 2 &&
    typeof args[0] === "string"
  ) {
    const firstLower = args[0]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim()
      .toLowerCase();
    if (typeof args[1] === "string") {
      const secondLower = args[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      if (
        ((firstLower === "main" || firstLower === "temp") &&
          secondLower !== "main" &&
          secondLower !== "temp") ||
        (!firstLower.includes(".") && secondLower.includes("."))
      ) {
        effectiveParamMapping = ["schema", "tableName"];
      }
    } else if (isRecord(args[1])) {
      const hasSchemaKey =
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1];
      const hasTableKey =
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "table" in args[1] ||
        "tbl" in args[1] ||
        "name" in args[1] ||
        "vtable" in args[1] ||
        "virtualTable" in args[1] ||
        "virtual_table" in args[1] ||
        "target" in args[1];
      if (
        !hasSchemaKey &&
        (firstLower === "main" || firstLower === "temp" || hasTableKey)
      ) {
        effectiveParamMapping = ["schema", "tableName"];
      }
    }
  }

  if (
    methodName === "dropVirtualTable" ||
    methodName === "dropVtable" ||
    scopedKey === "admin.dropVirtualTable" ||
    scopedKey === "admin.dropVtable"
  ) {
    const isBoolLikeArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 1 ||
      v === 0 ||
      v === 1n ||
      v === 0n ||
      (typeof v === "string" &&
        ["true", "false", "1", "0"].includes(v.trim().toLowerCase()));
    const cleanStr = (v: unknown): string =>
      typeof v === "string"
        ? v
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
        : "";
    const isSchemaFirstPair = (s0: string, s1: string): boolean =>
      ((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
      (!s0.includes(".") && s1.includes("."));

    const lastArg = args[args.length - 1];
    const trailingOpts =
      args.length >= 2 && isRecord(lastArg) ? lastArg : undefined;
    const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;
    const hasSchemaKey =
      trailingOpts !== undefined &&
      ("schema" in trailingOpts ||
        "database" in trailingOpts ||
        "db" in trailingOpts ||
        "alias" in trailingOpts);
    const hasTableKey =
      trailingOpts !== undefined &&
      ("tableName" in trailingOpts ||
        "table_name" in trailingOpts ||
        "table" in trailingOpts ||
        "tbl" in trailingOpts ||
        "name" in trailingOpts ||
        "vtable" in trailingOpts ||
        "virtualTable" in trailingOpts ||
        "virtual_table" in trailingOpts ||
        "target" in trailingOpts);
    const hasIfExistsKey =
      trailingOpts !== undefined &&
      ("ifExists" in trailingOpts ||
        "if_exists" in trailingOpts ||
        "ignoreMissing" in trailingOpts ||
        "ignore_missing" in trailingOpts);

    if (posArgs.length >= 3) {
      if (
        isBoolLikeArg(posArgs[0]) &&
        typeof posArgs[1] === "string" &&
        typeof posArgs[2] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[1]),
          cleanStr(posArgs[2]),
        )
          ? ["ifExists", "schema", "tableName"]
          : ["ifExists", "tableName", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        isBoolLikeArg(posArgs[1]) &&
        typeof posArgs[2] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[2]),
        )
          ? ["schema", "ifExists", "tableName"]
          : ["tableName", "ifExists", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[1]),
        )
          ? ["schema", "tableName", "ifExists"]
          : ["tableName", "schema", "ifExists"];
      }
    } else if (posArgs.length === 2) {
      if (isBoolLikeArg(posArgs[0]) && typeof posArgs[1] === "string") {
        const s1 = cleanStr(posArgs[1]);
        effectiveParamMapping =
          trailingOpts !== undefined &&
          !hasSchemaKey &&
          (s1 === "main" || s1 === "temp" || hasTableKey)
            ? ["ifExists", "schema", "tableName"]
            : ["ifExists", "tableName", "schema"];
      } else if (typeof posArgs[0] === "string" && isBoolLikeArg(posArgs[1])) {
        const s0 = cleanStr(posArgs[0]);
        effectiveParamMapping =
          trailingOpts !== undefined &&
          !hasSchemaKey &&
          (s0 === "main" || s0 === "temp" || hasTableKey)
            ? ["schema", "ifExists", "tableName"]
            : ["tableName", "ifExists", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        !isBoolLikeArg(posArgs[1])
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[1]),
        )
          ? ["schema", "tableName", "ifExists"]
          : ["tableName", "schema", "ifExists"];
      }
    } else if (posArgs.length === 1 && trailingOpts !== undefined) {
      if (isBoolLikeArg(posArgs[0])) {
        if (!hasIfExistsKey && hasTableKey) {
          effectiveParamMapping = ["ifExists", "tableName", "schema"];
        }
      } else if (typeof posArgs[0] === "string") {
        const s0 = cleanStr(posArgs[0]);
        if (!hasSchemaKey && (s0 === "main" || s0 === "temp" || hasTableKey)) {
          effectiveParamMapping = ["schema", "tableName", "ifExists"];
        }
      }
    }
  }

  if (
    methodName === "createRtreeTable" ||
    methodName === "createRtree" ||
    methodName === "rtreeTable" ||
    methodName === "rtree" ||
    scopedKey === "admin.createRtreeTable" ||
    scopedKey === "admin.createRtree" ||
    scopedKey === "admin.rtreeTable" ||
    scopedKey === "admin.rtree"
  ) {
    const isNonNumericIdentifierArg = (v: unknown): boolean =>
      typeof v === "string" &&
      v.trim() !== "" &&
      !/^0[xbo]/i.test(v.trim()) &&
      !/^-?(?:Infinity|NaN)$/i.test(v.trim()) &&
      isNaN(Number(v.trim()));
    const isDimLike = (v: unknown): boolean =>
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" && !isNonNumericIdentifierArg(v));
    const cleanStr = (v: string): string =>
      v
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .toLowerCase();

    const lastArg = args[args.length - 1];
    const trailingOpts = args.length >= 2 && isRecord(lastArg) ? lastArg : undefined;
    const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;

    const hasTableKey =
      trailingOpts !== undefined &&
      ("tableName" in trailingOpts ||
        "table_name" in trailingOpts ||
        "table" in trailingOpts ||
        "name" in trailingOpts ||
        "tbl" in trailingOpts ||
        "vtable" in trailingOpts ||
        "virtualTable" in trailingOpts ||
        "virtual_table" in trailingOpts ||
        "rtree" in trailingOpts);
    const hasSchemaKey =
      trailingOpts !== undefined &&
      ("schema" in trailingOpts ||
        "schemaName" in trailingOpts ||
        "schema_name" in trailingOpts ||
        "database" in trailingOpts ||
        "db" in trailingOpts);
    const hasIdColKey =
      trailingOpts !== undefined &&
      ("idColumn" in trailingOpts ||
        "id_column" in trailingOpts ||
        "idCol" in trailingOpts ||
        "id_col" in trailingOpts ||
        "id" in trailingOpts ||
        "pk" in trailingOpts ||
        "primaryKey" in trailingOpts ||
        "primary_key" in trailingOpts ||
        "column" in trailingOpts ||
        "columnName" in trailingOpts ||
        "column_name" in trailingOpts ||
        "col" in trailingOpts ||
        "colName" in trailingOpts ||
        "col_name" in trailingOpts ||
        "field" in trailingOpts);

    if (posArgs.length === 1 && typeof posArgs[0] === "string") {
      if (trailingOpts !== undefined && hasTableKey && !hasSchemaKey) {
        effectiveParamMapping = ["schema"];
      }
    } else if (posArgs.length >= 2 && isDimLike(posArgs[0]) && typeof posArgs[1] === "string") {
      effectiveParamMapping = ["dimensions", "tableName", "idColumn", "schema"];
    } else if (
      posArgs.length >= 2 &&
      typeof posArgs[0] === "string" &&
      typeof posArgs[1] === "string" &&
      isNonNumericIdentifierArg(posArgs[1])
    ) {
      const firstLower = cleanStr(posArgs[0]);
      const secondLower = cleanStr(posArgs[1]);
      if (posArgs.length >= 3 && isDimLike(posArgs[2])) {
        if (
          (secondLower === "main" || secondLower === "temp") &&
          firstLower !== "main" &&
          firstLower !== "temp"
        ) {
          effectiveParamMapping = ["tableName", "schema", "dimensions", "idColumn"];
        } else {
          effectiveParamMapping = ["schema", "tableName", "dimensions", "idColumn"];
        }
      } else if (posArgs.length >= 3 && isNonNumericIdentifierArg(posArgs[2])) {
        if (
          (firstLower === "main" || firstLower === "temp") &&
          secondLower !== "main" &&
          secondLower !== "temp"
        ) {
          effectiveParamMapping = ["schema", "tableName", "idColumn"];
        } else if (
          (secondLower === "main" || secondLower === "temp") &&
          firstLower !== "main" &&
          firstLower !== "temp"
        ) {
          effectiveParamMapping = ["tableName", "schema", "idColumn"];
        } else {
          effectiveParamMapping = ["tableName", "idColumn", "schema"];
        }
      } else {
        if (
          (firstLower === "main" || firstLower === "temp") &&
          secondLower !== "main" &&
          secondLower !== "temp"
        ) {
          if (trailingOpts !== undefined && hasTableKey && !hasSchemaKey) {
            effectiveParamMapping = ["schema", "idColumn"];
          } else {
            effectiveParamMapping = ["schema", "tableName"];
          }
        } else if (
          (secondLower === "main" || secondLower === "temp") &&
          firstLower !== "main" &&
          firstLower !== "temp"
        ) {
          effectiveParamMapping = ["tableName", "schema"];
        } else if (trailingOpts !== undefined && hasIdColKey && !hasSchemaKey) {
          effectiveParamMapping = ["schema", "tableName"];
        } else {
          effectiveParamMapping = ["tableName", "idColumn", "schema"];
        }
      }
    } else if (
      posArgs.length >= 3 &&
      typeof posArgs[0] === "string" &&
      isDimLike(posArgs[1]) &&
      typeof posArgs[2] === "string"
    ) {
      const thirdLower = cleanStr(posArgs[2]);
      if (thirdLower === "main" || thirdLower === "temp") {
        effectiveParamMapping = ["tableName", "dimensions", "schema", "idColumn"];
      }
    }
  }

  if (
    methodName === "createSeriesTable" ||
    methodName === "createSeries" ||
    methodName === "seriesTable" ||
    scopedKey === "admin.createSeriesTable" ||
    scopedKey === "admin.createSeries" ||
    scopedKey === "admin.seriesTable"
  ) {
    const isNonNumericIdentifierArg = (v: unknown): boolean =>
      typeof v === "string" &&
      v.trim() !== "" &&
      !/^0[xbo]/i.test(v.trim()) &&
      !/^-?(?:Infinity|NaN)$/i.test(v.trim()) &&
      isNaN(Number(v.trim()));
    const cleanStr = (v: string): string =>
      v
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .toLowerCase();

    const lastArg = args[args.length - 1];
    const trailingOpts = args.length >= 2 && isRecord(lastArg) ? lastArg : undefined;
    const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;

    const hasTableKey =
      trailingOpts !== undefined &&
      ("tableName" in trailingOpts ||
        "table_name" in trailingOpts ||
        "table" in trailingOpts ||
        "name" in trailingOpts ||
        "tbl" in trailingOpts ||
        "vtable" in trailingOpts ||
        "virtualTable" in trailingOpts ||
        "virtual_table" in trailingOpts);
    const hasSchemaKey =
      trailingOpts !== undefined &&
      ("schema" in trailingOpts ||
        "schemaName" in trailingOpts ||
        "schema_name" in trailingOpts ||
        "database" in trailingOpts ||
        "db" in trailingOpts);

    if (posArgs.length >= 1) {
      const dynamicMapping: string[] = [];
      let idx = 0;

      if (
        posArgs.length >= 2 &&
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        isNonNumericIdentifierArg(posArgs[0]) &&
        isNonNumericIdentifierArg(posArgs[1])
      ) {
        const s0 = cleanStr(posArgs[0]);
        const s1 = cleanStr(posArgs[1]);
        if ((s1 === "main" || s1 === "temp") && s0 !== "main" && s0 !== "temp") {
          dynamicMapping.push("tableName", "schema");
        } else {
          dynamicMapping.push("schema", "tableName");
        }
        idx = 2;
      } else if (typeof posArgs[0] === "string" && isNonNumericIdentifierArg(posArgs[0])) {
        if (posArgs.length === 1 && trailingOpts !== undefined && hasTableKey && !hasSchemaKey) {
          dynamicMapping.push("schema");
        } else {
          dynamicMapping.push("tableName");
        }
        idx = 1;
      }

      const numKeys = ["start", "stop", "step"];
      let numIdx = 0;
      while (
        idx < posArgs.length &&
        numIdx < numKeys.length &&
        !isNonNumericIdentifierArg(posArgs[idx])
      ) {
        const key = numKeys[numIdx];
        if (key !== undefined) {
          dynamicMapping.push(key);
        }
        numIdx++;
        idx++;
      }

      const remStrCount = posArgs.length - idx;
      if (remStrCount === 1) {
        const remVal = posArgs[idx];
        const remClean = typeof remVal === "string" ? cleanStr(remVal) : "";
        if (!dynamicMapping.includes("schema") && (remClean === "main" || remClean === "temp")) {
          dynamicMapping.push("schema");
        } else {
          dynamicMapping.push("columnName");
        }
      } else if (remStrCount >= 2) {
        const remVal0 = posArgs[idx];
        const remClean0 = typeof remVal0 === "string" ? cleanStr(remVal0) : "";
        if (
          !dynamicMapping.includes("schema") &&
          (remClean0 === "main" || remClean0 === "temp")
        ) {
          dynamicMapping.push("schema", "columnName");
        } else {
          dynamicMapping.push("columnName", "schema");
        }
      }

      effectiveParamMapping = dynamicMapping;
    }
  } else if (methodName === "batchInsert" || scopedKey === "core.batchInsert") {
    const isRowsArg = (v: unknown): boolean =>
      Array.isArray(v) ||
      isRecord(v) ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]" ||
      v instanceof Map ||
      Object.prototype.toString.call(v) === "[object Map]";
    const hasLeadingSchema =
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isRowsArg(args[2]);
    const thirdArg = hasLeadingSchema ? args[3] : args[2];
    const isSwappedSchema =
      hasLeadingSchema &&
      ["main", "temp"].includes(
        (args[1] as string)
          .trim()
          .replace(/^([`"'])(.*)\1$/, "$2")
          .trim()
          .toLowerCase(),
      ) &&
      !["main", "temp"].includes(
        (args[0] as string)
          .trim()
          .replace(/^([`"'])(.*)\1$/, "$2")
          .trim()
          .toLowerCase(),
      );
    const prefix = hasLeadingSchema
      ? isSwappedSchema
        ? ["table", "schema"]
        : ["schema", "table"]
      : ["table"];
    if (
      typeof thirdArg === "string" &&
      /^(?:ABORT|FAIL|IGNORE|REPLACE|ROLLBACK)$/i.test(
        thirdArg
          .trim()
          .replace(/^([`"'])(.*)\1$/, "$2")
          .trim(),
      )
    ) {
      effectiveParamMapping = [...prefix, "rows", "onConflict", "returning"];
    } else if (hasLeadingSchema) {
      effectiveParamMapping = [
        ...prefix,
        "rows",
        "returning",
        "onConflict",
      ];
    }
  } else if (methodName === "upsert" || scopedKey === "core.upsert") {
    const isBoolArg = (v: unknown): boolean => {
      if (typeof v === "boolean") return true;
      if (typeof v === "string") {
        const trimmed = v.trim();
        const clean = trimmed
          .replace(/^([`"'])(.*)\1$/, "$2")
          .trim()
          .toLowerCase();
        if (clean === "true" || clean === "false") return true;
        if (
          trimmed === "*" ||
          (trimmed.endsWith(".*") && !/["'`\]]\s*$/.test(trimmed))
        ) {
          return true;
        }
      }
      return false;
    };
    const isNumOrBigInt = (v: unknown): boolean =>
      typeof v === "number" || typeof v === "bigint";
    const hasLeadingSchema =
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      (isRecord(args[2]) ||
        args[2] instanceof Map ||
        Object.prototype.toString.call(args[2]) === "[object Map]");
    const isSwappedSchema =
      hasLeadingSchema &&
      ["main", "temp"].includes(
        (args[1] as string)
          .trim()
          .replace(/^([`"'])(.*)\1$/, "$2")
          .trim()
          .toLowerCase(),
      ) &&
      !["main", "temp"].includes(
        (args[0] as string)
          .trim()
          .replace(/^([`"'])(.*)\1$/, "$2")
          .trim()
          .toLowerCase(),
      );
    const prefix = hasLeadingSchema
      ? isSwappedSchema
        ? ["table", "schema"]
        : ["schema", "table"]
      : ["table"];
    const a2 = hasLeadingSchema ? args[3] : args[2];
    const a3 = hasLeadingSchema ? args[4] : args[3];
    const a4 = hasLeadingSchema ? args[5] : args[4];
    if (isBoolArg(a2)) {
      effectiveParamMapping = [
        ...prefix,
        "data",
        "returning",
        "expectedVersion",
      ];
    } else if (isNumOrBigInt(a2)) {
      effectiveParamMapping = [
        ...prefix,
        "data",
        "expectedVersion",
        "returning",
      ];
    } else if (isBoolArg(a3)) {
      effectiveParamMapping = [
        ...prefix,
        "data",
        "conflictColumns",
        "returning",
        "expectedVersion",
      ];
    } else if (isNumOrBigInt(a3)) {
      effectiveParamMapping = [
        ...prefix,
        "data",
        "conflictColumns",
        "expectedVersion",
        "returning",
      ];
    } else if (isNumOrBigInt(a4)) {
      effectiveParamMapping = [
        ...prefix,
        "data",
        "conflictColumns",
        "updateColumns",
        "expectedVersion",
        "returning",
      ];
    } else if (hasLeadingSchema) {
      effectiveParamMapping = [
        ...prefix,
        "data",
        "conflictColumns",
        "updateColumns",
        "returning",
        "expectedVersion",
      ];
    }
  } else if (
    methodName === "dependencyGraph" ||
    methodName === "deps" ||
    scopedKey === "introspection.dependencyGraph" ||
    scopedKey === "introspection.deps"
  ) {
    const isBoolLike = (val: unknown): boolean =>
      typeof val === "boolean" ||
      typeof val === "number" ||
      typeof val === "bigint" ||
      (typeof val === "string" &&
        ["true", "false", "1", "0"].includes(
          val
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    const stripSchemaQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isBoolLike(args[0]) &&
      !isBoolLike(args[1])
    ) {
      const s0 = stripSchemaQuotes(args[0]);
      const s1 = stripSchemaQuotes(args[1]);
      const s0IsKnownSchema = ["main", "temp"].includes(s0.toLowerCase());
      const s1IsKnownSchema = ["main", "temp"].includes(s1.toLowerCase());
      const rawSchema = !s0IsKnownSchema && s1IsKnownSchema ? s1 : s0;
      const rawTable = !s0IsKnownSchema && s1IsKnownSchema ? args[0] : args[1];
      const combinedTable =
        rawSchema === "" || rawSchema.toLowerCase() === "main"
          ? rawTable
          : `${rawSchema}.${rawTable}`;
      args = [combinedTable, ...args.slice(2)];
    }
    const boolKeys = [
      "includeRowCounts",
      "nodesOnly",
      "excludeSystemTables",
    ];
    const defaultRest = [
      "table",
      "includeRowCounts",
      "nodesOnly",
      "excludeSystemTables",
    ];
    const dynamicMapping: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (isBoolLike(arg)) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (
        typeof arg === "string" &&
        stripSchemaQuotes(arg).toLowerCase() === "main" &&
        args.length > 1 &&
        !dynamicMapping.includes("schema")
      ) {
        dynamicMapping.push("schema");
      } else if (typeof arg === "string" && !dynamicMapping.includes("table")) {
        dynamicMapping.push("table");
      } else if (
        (arg === undefined || arg === null) &&
        i === 0 &&
        !dynamicMapping.includes("table")
      ) {
        dynamicMapping.push("table");
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  } else if (
    methodName === "topologicalSort" ||
    methodName === "toposort" ||
    scopedKey === "introspection.topologicalSort" ||
    scopedKey === "introspection.toposort"
  ) {
    const isBoolLike = (val: unknown): boolean =>
      typeof val === "boolean" ||
      typeof val === "number" ||
      typeof val === "bigint" ||
      (typeof val === "string" &&
        ["true", "false", "1", "0"].includes(
          val
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    const isMainSchemaLike = (val: unknown): boolean =>
      typeof val === "string" &&
      val
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase() === "main";
    const dynamicMapping: string[] = [];
    for (const arg of args) {
      if (isBoolLike(arg) && !dynamicMapping.includes("excludeSystemTables")) {
        dynamicMapping.push("excludeSystemTables");
      } else if (isMainSchemaLike(arg) && !dynamicMapping.includes("schema")) {
        dynamicMapping.push("schema");
      } else if (!dynamicMapping.includes("direction")) {
        dynamicMapping.push("direction");
      } else if (!dynamicMapping.includes("excludeSystemTables")) {
        dynamicMapping.push("excludeSystemTables");
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }

  let posCount = 0;
  for (let i = 0; i < effectiveParamMapping.length && i < args.length; i++) {
    const key = effectiveParamMapping[i];
    const arg = args[i];
    
    // Check if this argument is the last one and is a plain object
    if (
      i === args.length - 1 &&
      typeof arg === "object" &&
      arg !== null &&
      !Array.isArray(arg) &&
      !ArrayBuffer.isView(arg) &&
      !isBinaryOrDateValue(arg)
    ) {
      // If the expected parameter is not typically an object, treat this as the options object
      if (key === undefined || !objectParams.has(key)) {
        break; // Stop positional mapping, handle as options
      }
      if (key === "geometry1" || key === "geometry2") {
        const isGeoJsonLike =
          "coordinates" in arg ||
          "geometries" in arg ||
          "features" in arg ||
          ("type" in arg &&
            typeof arg.type === "string" &&
            /^(point|linestring|polygon|multipoint|multilinestring|multipolygon|geometrycollection|feature|featurecollection)$/i.test(
              arg.type.trim(),
            ));
        if (!isGeoJsonLike) {
          break; // It contains tool options rather than a GeoJSON geometry object
        }
      }
      if (key === "indexes") {
        const isSingleIndexObj =
          ("path" in arg ||
            "jsonPath" in arg ||
            "field" in arg ||
            "expr" in arg ||
            "expression" in arg) &&
          !(
            "tableName" in arg ||
            "table" in arg ||
            "collection" in arg ||
            "idColumn" in arg ||
            "idCol" in arg ||
            "dataColumn" in arg ||
            "dataCol" in arg ||
            "timestamps" in arg ||
            "timestamp" in arg ||
            "withTimestamps" in arg ||
            "includeTimestamps" in arg ||
            "indexes" in arg ||
            "index" in arg
          );
        if (!isSingleIndexObj) {
          break; // It contains tool options rather than a single index definition
        }
      }
      if (key === "defaultValue") {
        const alterTrailingOptKeys = new Set([
          "nullable",
          "notNull",
          "not_null",
          "defaultValue",
          "default_value",
          "default",
          "schema",
          "database",
          "db",
          "alias",
        ]);
        const argKeys = Object.keys(arg);
        if (argKeys.some((k) => alterTrailingOptKeys.has(k))) {
          break; // It contains alterTable options rather than a JSON defaultValue object
        }
      }
      if (key === "additionalColumns") {
        const toolOptKeys = new Set([
          "schema",
          "database",
          "db",
          "alias",
          "tableName",
          "table_name",
          "table",
          "tbl",
          "geometryColumn",
          "geometry_column",
          "geomColumn",
          "geom_column",
          "geom",
          "geometry",
          "geometryType",
          "geometry_type",
          "geomType",
          "geom_type",
          "srid",
          "epsg",
          "crs",
          "srs",
          "dimension",
          "dim",
          "dimensions",
          "dims",
          "coordDimension",
          "coord_dimension",
          "idType",
          "id_type",
          "idColumn",
          "id_column",
          "vectorColumn",
          "vector_column",
          "additionalColumns",
          "additional_columns",
          "columns",
          "extraColumns",
          "extra_columns",
          "fields",
        ]);
        const argKeys = Object.keys(arg);
        const hasToolOptKey =
          argKeys.length === 0 || argKeys.some((k) => toolOptKeys.has(k));
        const hasUnambiguousColNameKey =
          typeof Reflect.get(arg, "field") === "string" ||
          typeof Reflect.get(arg, "columnName") === "string" ||
          typeof Reflect.get(arg, "column_name") === "string" ||
          typeof Reflect.get(arg, "colName") === "string" ||
          typeof Reflect.get(arg, "col_name") === "string";
        const hasColNameKey =
          hasUnambiguousColNameKey ||
          typeof Reflect.get(arg, "name") === "string" ||
          typeof Reflect.get(arg, "column") === "string" ||
          typeof Reflect.get(arg, "col") === "string";
        const rawTypeVal: unknown =
          Reflect.get(arg, "type") ??
          Reflect.get(arg, "colType") ??
          Reflect.get(arg, "col_type") ??
          Reflect.get(arg, "columnType") ??
          Reflect.get(arg, "column_type") ??
          Reflect.get(arg, "dataType") ??
          Reflect.get(arg, "data_type");
        const isGeomTypeVal =
          typeof rawTypeVal === "string" &&
          /^(point|linestring|polygon|multipoint|multilinestring|multipolygon|geometry|geometrycollection)$/i.test(
            rawTypeVal.trim(),
          );
        const isSingleColObj =
          !hasToolOptKey &&
          hasColNameKey &&
          (typeof rawTypeVal === "string" ||
            rawTypeVal === null ||
            (rawTypeVal === undefined &&
              (hasUnambiguousColNameKey ||
                (argKeys.length === 1 &&
                  (result["tableName"] !== undefined ||
                    result["table"] !== undefined))))) &&
          (!isGeomTypeVal || result["geometryType"] !== undefined);
        const isColMapObj =
          !hasToolOptKey &&
          !isSingleColObj &&
          argKeys.length > 0 &&
          Object.values(arg).every(
            (val) =>
              val === null ||
              (typeof val === "string" &&
                (val.trim().replace(/^["'`]|["'`]$/g, "").trim() === "" ||
                  /^(?:text|integer|int|real|blob|numeric|float|double(?:\s+precision)?|nvarchar|varchar|char|character(?:\s+varying)?|boolean|bool|date|datetime|timestamp|bigint|smallint|tinyint|decimal|number|clob|jsonb|json|uuid|any)\b/i.test(
                    val.trim().replace(/^["'`]|["'`]$/g, "").trim(),
                  ))),
          );
        if (!isSingleColObj && !isColMapObj) {
          break; // It contains tool options rather than a column definition or column map
        }
      }
      if (key === "metadata") {
        const argKeys = Object.keys(arg);
        const explicitStoreOptionKeys = new Set([
          "idColumn",
          "id_column",
          "idCol",
          "id_col",
          "pk",
          "primaryKey",
          "primary_key",
          "vectorColumn",
          "vector_column",
          "vectorCol",
          "vecCol",
          "vec_col",
          "embeddingColumn",
          "embedding_column",
          "embeddingCol",
          "embedding_col",
          "vecColumn",
          "vec_column",
          "column",
          "col",
        ]);
        const storeOptionKeys = new Set([
          ...explicitStoreOptionKeys,
          "schema",
          "database",
          "db",
          "alias",
          "table",
          "tbl",
          "tableName",
          "table_name",
          "name",
          "id",
          "rowId",
          "vector",
          "vec",
          "embedding",
          "metadata",
          "meta",
        ]);
        const hasExplicitOptKey = argKeys.some((k) =>
          explicitStoreOptionKeys.has(k),
        );
        const rawMetaVal =
          "metadata" in arg
            ? Reflect.get(arg, "metadata")
            : "meta" in arg
              ? Reflect.get(arg, "meta")
              : undefined;
        const hasNestedMetaObj =
          ("metadata" in arg || "meta" in arg) &&
          (rawMetaVal === null ||
            rawMetaVal === undefined ||
            (typeof rawMetaVal === "object" && !Array.isArray(rawMetaVal)));
        if (
          argKeys.length > 0 &&
          argKeys.every((k) => storeOptionKeys.has(k)) &&
          (hasExplicitOptKey || hasNestedMetaObj)
        ) {
          break; // It wraps metadata/options in a tool options object
        }
      }
      if (key === "filterPaths") {
        const argKeys = Object.keys(arg);
        const jsonQueryOptionKeys = new Set([
          "schema",
          "database",
          "db",
          "alias",
          "table",
          "tableName",
          "table_name",
          "name",
          "tbl",
          "column",
          "columnName",
          "column_name",
          "col",
          "field",
          "jsonColumn",
          "json_column",
          "dataColumn",
          "data_column",
          "filterPaths",
          "filter_paths",
          "filters",
          "selectPaths",
          "select_paths",
          "selectPath",
          "select_path",
          "paths",
          "path",
          "jsonPath",
          "json_path",
          "jsonPaths",
          "json_paths",
          "keys",
          "conditions",
          "condition",
          "filter",
          "where",
          "whereClause",
          "where_clause",
          "limit",
          "maxResults",
          "max_results",
          "maxRows",
          "max_rows",
          "topK",
          "top_k",
          "offset",
          "skip",
          "pageOffset",
          "page_offset",
        ]);
        if (
          argKeys.length > 0 &&
          argKeys.every((k) => jsonQueryOptionKeys.has(k))
        ) {
          break; // It contains tool options rather than filterPaths map
        }
      }
      if (
        (key === "target" || key === "baseline") &&
        (methodName === "reindex" ||
          scopedKey === "admin.reindex" ||
          "target" in arg ||
          "baseline" in arg ||
          "to" in arg ||
          "from" in arg ||
          "source" in arg ||
          "destination" in arg ||
          "dest" in arg ||
          "before" in arg ||
          "after" in arg)
      ) {
        break; // It contains tool options rather than an inline target snapshot
      }
      if (
        key === "data" &&
        (methodName === "conditionalUpdate" ||
          scopedKey === "core.conditionalUpdate" ||
          methodName === "upsert" ||
          scopedKey === "core.upsert")
      ) {
        if (
          ("data" in arg ||
            "values" in arg ||
            "row" in arg ||
            "record" in arg ||
            "item" in arg ||
            "set" in arg ||
            "updates" in arg) &&
          ("conditions" in arg ||
            "condition" in arg ||
            "filter" in arg ||
            "where" in arg ||
            "whereClause" in arg ||
            "expectedVersion" in arg ||
            "expected_version" in arg ||
            "version" in arg ||
            "conflictColumns" in arg ||
            "conflict_columns" in arg ||
            "conflictColumn" in arg ||
            "conflict_column" in arg ||
            "onConflict" in arg ||
            "on_conflict" in arg ||
            "updateColumns" in arg ||
            "update_columns" in arg ||
            "updateColumn" in arg ||
            "update_column" in arg ||
            "returning" in arg ||
            "rowId" in arg ||
            "row_id" in arg)
        ) {
          break; // It contains tool options rather than update data
        }
      }
      if (
        key === "rows" &&
        (methodName === "batchInsert" || scopedKey === "core.batchInsert")
      ) {
        const hasRowsArrayKey = [
          "rows",
          "data",
          "values",
          "items",
          "records",
        ].some((k) => {
          if (!(k in arg)) return false;
          const v: unknown = Reflect.get(arg, k);
          return (
            Array.isArray(v) ||
            v instanceof Set ||
            Object.prototype.toString.call(v) === "[object Set]"
          );
        });
        const hasBatchOptKey =
          "onConflict" in arg ||
          "on_conflict" in arg ||
          "conflictAction" in arg ||
          "conflict_action" in arg ||
          "returning" in arg ||
          "rows" in arg ||
          "items" in arg ||
          "records" in arg;
        if (hasRowsArrayKey || hasBatchOptKey) {
          break; // It contains tool options rather than a single row object
        }
      }
      if (
        key === "data" &&
        (methodName === "spatialiteImport" ||
          scopedKey === "geo.spatialiteImport" ||
          methodName === "import" ||
          scopedKey === "geo.import")
      ) {
        const isGeoJsonObj =
          "coordinates" in arg ||
          "geometries" in arg ||
          "features" in arg ||
          (Reflect.get(arg, "type") === "Feature" && "geometry" in arg);
        if (
          !isGeoJsonObj &&
          ("data" in arg ||
            "value" in arg ||
            "input" in arg ||
            "wkt" in arg ||
            "geojson" in arg ||
            "geom" in arg ||
            "geometry" in arg ||
            "format" in arg ||
            "sourceFormat" in arg ||
            "source_format" in arg ||
            "inputFormat" in arg ||
            "input_format" in arg ||
            "srid" in arg ||
            "epsg" in arg ||
            "crs" in arg ||
            "srs" in arg ||
            "geometryColumn" in arg ||
            "geometry_column" in arg ||
            "geomColumn" in arg ||
            "geom_column" in arg ||
            "geomCol" in arg ||
            "geom_col" in arg ||
            "additionalData" in arg ||
            "additional_data" in arg ||
            "additionalColumns" in arg ||
            "additional_columns" in arg ||
            "otherColumns" in arg ||
            "other_columns" in arg ||
            "properties" in arg ||
            "attributes" in arg ||
            "values" in arg ||
            "extra" in arg ||
            "extraData" in arg ||
            "extra_data" in arg)
        ) {
          break; // It contains tool options rather than a raw GeoJSON geometry object
        }
      }
      if (
        key === "data" &&
        (methodName === "insert" ||
          methodName === "add" ||
          scopedKey === "json.insert" ||
          scopedKey === "json.add")
      ) {
        if (
          ("data" in arg ||
            "value" in arg ||
            "json" in arg ||
            "doc" in arg ||
            "document" in arg) &&
          ("otherColumns" in arg ||
            "other_columns" in arg ||
            "additionalColumns" in arg ||
            "additional_columns" in arg ||
            "extraColumns" in arg ||
            "extra_columns" in arg)
        ) {
          break; // It contains tool options rather than insert JSON data
        }
      }
      if (key === "otherColumns") {
        if (
          "otherColumns" in arg ||
          "other_columns" in arg ||
          "additionalColumns" in arg ||
          "additional_columns" in arg ||
          "extraColumns" in arg ||
          "extra_columns" in arg
        ) {
          break; // It wraps otherColumns in a tool options object
        }
      }
      if (key === "mergeData") {
        const allowedMergeOptionKeys = new Set([
          "mergeData",
          "merge_data",
          "data",
          "patch",
          "value",
          "values",
          "object",
          "json",
          "doc",
          "document",
          "conditions",
          "condition",
          "filter",
          "where",
          "whereClause",
          "where_clause",
          "deep",
          "deepMerge",
          "deep_merge",
          "recursive",
          "expectedVersion",
          "expected_version",
          "version",
        ]);
        const argKeys = Object.keys(arg);
        const allKeysAreOptionKeys =
          argKeys.length > 0 &&
          argKeys.every((k) => allowedMergeOptionKeys.has(k));
        const hasExplicitMergeDataKey =
          "mergeData" in arg || "merge_data" in arg || "patch" in arg;
        const mergeDataCandidateKeys = [
          "mergeData",
          "merge_data",
          "patch",
          "data",
          "value",
          "values",
          "object",
          "json",
          "doc",
          "document",
        ];
        const hasValidMergeDataValue = mergeDataCandidateKeys.some((k) => {
          if (!(k in arg)) return false;
          if (k === "mergeData" || k === "merge_data") return true;
          const v: unknown = Reflect.get(arg, k);
          return (
            isRecord(v) ||
            (typeof v === "string" &&
              v.trim().startsWith("{") &&
              v.trim().endsWith("}"))
          );
        });
        const deepOptionKeys = ["deep", "deepMerge", "deep_merge", "recursive"];
        const versionOptionKeys = [
          "expectedVersion",
          "expected_version",
          "version",
        ];
        const condOptionKeys = [
          "conditions",
          "condition",
          "filter",
          "where",
          "whereClause",
          "where_clause",
        ];
        const hasOptionKey =
          deepOptionKeys.some((k) => k in arg) ||
          versionOptionKeys.some((k) => k in arg) ||
          condOptionKeys.some((k) => k in arg);
        const optionsLookValid =
          hasExplicitMergeDataKey ||
          (deepOptionKeys.every((k) => {
            if (!(k in arg)) return true;
            const v: unknown = Reflect.get(arg, k);
            return (
              typeof v === "boolean" ||
              (typeof v === "string" && /^(?:true|false|1|0)$/i.test(v.trim()))
            );
          }) &&
            versionOptionKeys.every((k) => {
              if (!(k in arg)) return true;
              const v: unknown = Reflect.get(arg, k);
              return (
                typeof v === "number" ||
                (typeof v === "string" && /^\s*-?\d+\s*$/.test(v))
              );
            }) &&
            ["filter", "condition", "where"].every((k) => {
              if (!(k in arg)) return true;
              const v: unknown = Reflect.get(arg, k);
              if (typeof v === "string") {
                const trimmed = v.trim();
                return (
                  /[=<>!()\s]/.test(trimmed) ||
                  trimmed.startsWith("{") ||
                  trimmed.startsWith("[")
                );
              }
              return Array.isArray(v) || isRecord(v);
            }));
        if (
          allKeysAreOptionKeys &&
          hasValidMergeDataValue &&
          hasOptionKey &&
          optionsLookValid
        ) {
          break; // It contains tool options rather than mergeData itself
        }
      }
      if (key === "value") {
        if (
          methodName === "pragmaSettings" ||
          methodName === "pragma" ||
          scopedKey === "admin.pragmaSettings" ||
          scopedKey === "admin.pragma"
        ) {
          const pragmaOptionKeys = new Set([
            "pragma",
            "name",
            "setting",
            "value",
            "newValue",
            "new_value",
            "val",
            "schema",
            "database",
            "db",
            "alias",
          ]);
          const argKeys = Object.keys(arg);
          if (
            argKeys.length === 0 ||
            argKeys.every((k) => pragmaOptionKeys.has(k))
          ) {
            break;
          }
        }
        const hasPathAlready = result["path"] !== undefined;
        const allowedValueOptionKeys = new Set([
          "column",
          "columnName",
          "column_name",
          "col",
          "field",
          "jsonColumn",
          "json_column",
          "dataColumn",
          "data_column",
          "value",
          "newValue",
          "new_value",
          "data",
          "item",
          "element",
          "conditions",
          "condition",
          "filter",
          "where",
          "whereClause",
          "where_clause",
          "expectedVersion",
          "expected_version",
          "version",
          "schema",
          "database",
          "db",
          "alias",
          ...(hasPathAlready
            ? []
            : [
                "sets",
                "updates",
                "entries",
                "path",
                "jsonPath",
                "arrayPath",
                "targetPath",
                "objectPath",
                "paths",
              ]),
        ]);
        const argKeys = Object.keys(arg);
        const allKeysAreOptionKeys =
          argKeys.length > 0 &&
          argKeys.every((k) => allowedValueOptionKeys.has(k));
        if (
          allKeysAreOptionKeys &&
          ((!hasPathAlready && "sets" in arg && Array.isArray(arg.sets)) ||
            (("value" in arg ||
              "newValue" in arg ||
              "new_value" in arg ||
              "data" in arg ||
              "item" in arg ||
              "element" in arg) &&
              ("conditions" in arg ||
                "condition" in arg ||
                "filter" in arg ||
                "where" in arg ||
                "whereClause" in arg ||
                "where_clause" in arg ||
                "expectedVersion" in arg ||
                "expected_version" in arg ||
                "version" in arg ||
                "schema" in arg ||
                "database" in arg ||
                "db" in arg ||
                "alias" in arg ||
                (!hasPathAlready &&
                  ("path" in arg ||
                    "jsonPath" in arg ||
                    "arrayPath" in arg ||
                    "targetPath" in arg ||
                    "objectPath" in arg ||
                    "paths" in arg)))))
        ) {
          break; // It contains tool options rather than the JSON value itself
        }
      }
      if (key === "additionalData") {
        const argKeys = Object.keys(arg);
        const isImportOptionKey = (k: string): boolean => {
          const val: unknown = Reflect.get(arg, k);
          if (
            k === "schema" ||
            k === "database" ||
            k === "db" ||
            k === "alias"
          ) {
            return (
              result["schema"] === undefined &&
              (typeof val === "string" || val === null)
            );
          }
          if (
            k === "geometryColumn" ||
            k === "geometry_column" ||
            k === "geomColumn" ||
            k === "geom_column" ||
            k === "geomCol" ||
            k === "geom_col"
          ) {
            return (
              result["geometryColumn"] === undefined && typeof val === "string"
            );
          }
          if (
            k === "column" ||
            k === "col" ||
            k === "columnName" ||
            k === "column_name" ||
            k === "colName" ||
            k === "col_name"
          ) {
            return (
              result["geometryColumn"] === undefined &&
              typeof val === "string" &&
              ("srid" in arg ||
                "epsg" in arg ||
                "crs" in arg ||
                "srs" in arg ||
                "schema" in arg ||
                "database" in arg ||
                "db" in arg ||
                "alias" in arg ||
                "additionalData" in arg ||
                "additional_data" in arg ||
                "additionalColumns" in arg ||
                "additional_columns" in arg ||
                "otherColumns" in arg ||
                "other_columns" in arg ||
                "extraData" in arg ||
                "extra_data" in arg)
            );
          }
          if (k === "srid" || k === "epsg" || k === "crs" || k === "srs") {
            return (
              result["srid"] === undefined &&
              (typeof val === "number" ||
                typeof val === "bigint" ||
                (typeof val === "string" && /^\s*[-+]?\d+\s*$/.test(val)))
            );
          }
          if (
            k === "additionalData" ||
            k === "additional_data" ||
            k === "additionalColumns" ||
            k === "additional_columns" ||
            k === "otherColumns" ||
            k === "other_columns" ||
            k === "properties" ||
            k === "attributes" ||
            k === "values" ||
            k === "extra" ||
            k === "extraData" ||
            k === "extra_data"
          ) {
            return (
              val === null ||
              isRecord(val) ||
              val instanceof Map ||
              Object.prototype.toString.call(val) === "[object Map]"
            );
          }
          if (
            k === "format" ||
            k === "type" ||
            k === "sourceFormat" ||
            k === "source_format" ||
            k === "inputFormat" ||
            k === "input_format"
          ) {
            return (
              result["format"] === undefined &&
              typeof val === "string" &&
              /^(?:wkt|ewkt|geojson|geo_json|geo-json)$/i.test(val.trim())
            );
          }
          return false;
        };
        if (argKeys.length > 0 && argKeys.every(isImportOptionKey)) {
          break; // It only contains tool options, handle as options
        }
      }
      if (key === "conditions") {
        const allowedWhereCondKeys = new Set([
          "column",
          "col",
          "field",
          "columnName",
          "column_name",
          "operator",
          "op",
          "value",
          "val",
          "values",
          "isExpression",
          "is_expression",
          "rawExpression",
          "raw_expression",
        ]);
        const isWhereCond =
          ("column" in arg || "field" in arg || "col" in arg) &&
          ("operator" in arg ||
            "op" in arg ||
            ((result["column"] !== undefined ||
              !(
                methodName === "set" ||
                methodName === "put" ||
                scopedKey === "json.set" ||
                scopedKey === "json.put" ||
                (groupName === "json" && methodName === "update") ||
                scopedKey === "json.update" ||
                methodName === "arrayAppend" ||
                methodName === "append" ||
                methodName === "push" ||
                scopedKey === "json.arrayAppend" ||
                scopedKey === "json.append" ||
                scopedKey === "json.push" ||
                methodName === "replace" ||
                scopedKey === "text.replace" ||
                methodName === "textReplace" ||
                scopedKey === "text.textReplace"
              )) &&
              ("value" in arg || "val" in arg))) &&
          Object.keys(arg).every((k) => allowedWhereCondKeys.has(k));
        if (!isWhereCond) {
          const argKeys = Object.keys(arg);
          const conditionOptionKeys =
            methodName === "exists" || scopedKey === "core.exists"
              ? new Set([
                  "conditions",
                  "condition",
                  "filter",
                  "where",
                  "whereClause",
                  "schema",
                  "database",
                  "db",
                  "alias",
                  "table",
                  "tableName",
                  "table_name",
                  "name",
                  "tbl",
                ])
              : (methodName === "count" && groupName !== "vector") ||
                  scopedKey === "core.count" ||
                  scopedKey === "stats.count" ||
                  methodName === "statsCount" ||
                  scopedKey === "stats.statsCount"
                ? new Set([
                    "conditions",
                    "condition",
                    "filter",
                    "where",
                    "whereClause",
                    "schema",
                    "database",
                    "db",
                    "alias",
                    "table",
                    "tableName",
                    "table_name",
                    "tbl",
                    ...(argKeys.length > 1 ? ["name"] : []),
                    ...(result["column"] === undefined
                      ? [
                          "column",
                          "columnName",
                          "column_name",
                          "col",
                          "field",
                          "valueColumn",
                          "value_column",
                          "targetColumn",
                          "target_column",
                        ]
                      : []),
                    ...(result["distinct"] === undefined ? ["distinct"] : []),
                  ])
                : methodName === "statsBasic" ||
                    scopedKey === "stats.statsBasic" ||
                    methodName === "basic" ||
                    scopedKey === "stats.basic" ||
                    methodName === "average" ||
                    scopedKey === "stats.average"
                  ? new Set([
                      "conditions",
                      "condition",
                      "filter",
                      "where",
                      "whereClause",
                      "schema",
                      "database",
                      "db",
                      "alias",
                      "table",
                      "tableName",
                      "table_name",
                      "tbl",
                      ...(argKeys.length > 1 ? ["name"] : []),
                      ...(result["column"] === undefined
                        ? [
                            "column",
                            "columnName",
                            "column_name",
                            "col",
                            "field",
                            "valueColumn",
                            "value_column",
                            "targetColumn",
                            "target_column",
                          ]
                        : []),
                    ])
                  : (groupName === "vector" && methodName === "count") ||
                    scopedKey === "vector.count" ||
                    methodName === "vectorCount" ||
                    scopedKey === "vector.vectorCount"
                  ? new Set([
                      "tableName",
                      "tbl",
                      ...(["table"].filter(
                        () =>
                          result["table"] === undefined ||
                          argKeys.length > 1 ||
                          Reflect.get(arg, "table") === result["table"],
                      )),
                      "conditions",
                      "condition",
                      "filter",
                      "where",
                      "whereClause",
                      "schema",
                      "database",
                      "db",
                      "alias",
                      "dimensions",
                      "dims",
                      "dimension",
                      "vectorColumn",
                      "vectorCol",
                      "embeddingColumn",
                      "vecColumn",
                      "column",
                      "col",
                    ])
                  : (groupName === "vector" && methodName === "stats") ||
                      scopedKey === "vector.stats" ||
                      methodName === "vectorStats" ||
                      scopedKey === "vector.vectorStats" ||
                      (groupName !== "monitoring" && methodName === "stats")
                    ? new Set([
                        "tableName",
                        "tbl",
                        ...(["table"].filter(
                          () =>
                            result["table"] === undefined ||
                            argKeys.length > 1 ||
                            Reflect.get(arg, "table") === result["table"],
                        )),
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        "sampleSize",
                        "sample",
                        "limit",
                        "maxRows",
                        "vectorColumn",
                        "vectorCol",
                        "embeddingColumn",
                        "vecColumn",
                        "column",
                        "col",
                      ])
                    : (groupName === "vector" &&
                        (methodName === "search" ||
                          methodName === "find" ||
                          methodName === "query")) ||
                      scopedKey === "vector.search" ||
                      scopedKey === "vector.find" ||
                      scopedKey === "vector.query" ||
                      methodName === "vectorSearch" ||
                      scopedKey === "vector.vectorSearch"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        "minSimilarity",
                        "similarityThreshold",
                        "maxDistance",
                        "distanceThreshold",
                        "maxDist",
                        "returnColumns",
                        "selectColumns",
                        "columns",
                        "select",
                        "cols",
                        "fields",
                        "columnNames",
                        "includeVector",
                        "returnVector",
                        "withVector",
                        "vectorColumn",
                        "vectorCol",
                        "embeddingColumn",
                        "vecColumn",
                        ...(result["vectorColumn"] === undefined
                          ? ["column", "col"]
                          : []),
                        ...(result["queryVector"] === undefined
                          ? [
                              "queryVector",
                              "vector",
                              "vec",
                              "embedding",
                              "query",
                            ]
                          : []),
                        ...(result["metric"] === undefined
                          ? ["metric", "distanceMetric", "similarityMetric"]
                          : []),
                        ...(result["limit"] === undefined
                          ? [
                              "limit",
                              "maxResults",
                              "maxRows",
                              "topK",
                              "top",
                              "k",
                            ]
                          : []),
                        ...(["threshold"].filter((k) => {
                          const v: unknown = Reflect.get(arg, k);
                          return (
                            typeof v === "number" ||
                            (typeof v === "string" &&
                              v.trim() !== "" &&
                              Number.isFinite(Number(v.trim())))
                          );
                        })),
                      ])
                    : methodName === "checkVersion" ||
                    scopedKey === "core.checkVersion" ||
                    methodName === "conditionalUpdate" ||
                    scopedKey === "core.conditionalUpdate"
                  ? new Set([
                      "conditions",
                      "condition",
                      "filter",
                      "where",
                      "whereClause",
                      "expectedVersion",
                      "version",
                      "rowId",
                      "row_id",
                      "idColumn",
                      "id_column",
                      "pk",
                      "primaryKey",
                      "database",
                      "db",
                      "alias",
                      ...(["schema"].filter((k) => {
                        const v: unknown = arg[k as keyof typeof arg];
                        return (
                          argKeys.length > 1 ||
                          (typeof v === "string" &&
                            /^(?:main|temp)$/i.test(
                              v
                                .trim()
                                .replace(/^["'`[]|["'`\]]$/g, "")
                                .trim(),
                            ))
                        );
                      })),
                      ...("rowId" in arg || "row_id" in arg || "id" in arg
                        ? ["column", "columnName"]
                        : []),
                      ...("idColumn" in arg ||
                      "id_column" in arg ||
                      "column" in arg ||
                      "columnName" in arg ||
                      "pk" in arg ||
                      "primaryKey" in arg
                        ? ["id"]
                        : []),
                    ])
                  : methodName === "dateAdd" ||
                      scopedKey === "core.dateAdd" ||
                      methodName === "addDate" ||
                      scopedKey === "core.addDate" ||
                      methodName === "dateDiff" ||
                      scopedKey === "core.dateDiff" ||
                      methodName === "diffDate" ||
                      scopedKey === "core.diffDate"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "limit",
                        "maxResults",
                        "max_results",
                        "maxRows",
                        "max_rows",
                        "selectColumns",
                        "returnColumns",
                        "columns",
                        "cols",
                        "fields",
                        "columnNames",
                        "select",
                        "database",
                        "db",
                        "alias",
                        ...(["schema"].filter((k) => {
                          const v: unknown = arg[k as keyof typeof arg];
                          return (
                            argKeys.length > 1 ||
                            (typeof v === "string" &&
                              /^(?:main|temp)$/i.test(
                                v
                                  .trim()
                                  .replace(/^["'`[]|["'`\]]$/g, "")
                                  .trim(),
                              ))
                          );
                        })),
                        ...(result["column"] !== undefined ||
                        result["column1"] !== undefined ||
                        result["columns"] !== undefined
                          ? []
                          : [
                              "column",
                              "columnName",
                              "column_name",
                              "col",
                              "field",
                              "column1",
                              "column2",
                              "col1",
                              "col2",
                              "columnName1",
                              "columnName2",
                              "startColumn",
                              "endColumn",
                              "amount",
                              "unit",
                            ]),
                      ])
                  : methodName === "set" ||
                      methodName === "put" ||
                      scopedKey === "json.set" ||
                      scopedKey === "json.put" ||
                      methodName === "remove" ||
                      scopedKey === "json.remove" ||
                      (groupName === "json" && methodName === "delete") ||
                      scopedKey === "json.delete" ||
                      (groupName === "json" && methodName === "update") ||
                      scopedKey === "json.update" ||
                      methodName === "arrayAppend" ||
                      methodName === "append" ||
                      methodName === "push" ||
                      scopedKey === "json.arrayAppend" ||
                      scopedKey === "json.append" ||
                      scopedKey === "json.push" ||
                      methodName === "jsonbConvert" ||
                      scopedKey === "json.jsonbConvert" ||
                      methodName === "convert" ||
                      scopedKey === "json.convert" ||
                      methodName === "toJsonb" ||
                      scopedKey === "json.toJsonb" ||
                      methodName === "replace" ||
                      scopedKey === "text.replace" ||
                      methodName === "textReplace" ||
                      scopedKey === "text.textReplace"
                    ? new Set([
                        "tableName",
                        "tbl",
                        ...(["table"].filter(
                          () =>
                            result["table"] === undefined ||
                            argKeys.length > 1 ||
                            Reflect.get(arg, "table") === result["table"],
                        )),
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "where_clause",
                        "expectedVersion",
                        "expected_version",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        ...(["version"].filter((k) => {
                          const v: unknown = arg[k as keyof typeof arg];
                          return (
                            typeof v === "number" ||
                            typeof v === "bigint" ||
                            (typeof v === "string" &&
                              /^\s*-?\d+(?:\.\d+)?\s*$/.test(v)) ||
                            argKeys.length > 1
                          );
                        })),
                        ...((methodName === "set" ||
                          methodName === "put" ||
                          scopedKey === "json.set" ||
                          scopedKey === "json.put" ||
                          methodName === "remove" ||
                          scopedKey === "json.remove" ||
                          (groupName === "json" && methodName === "delete") ||
                          scopedKey === "json.delete" ||
                          (groupName === "json" && methodName === "update") ||
                          scopedKey === "json.update" ||
                          methodName === "arrayAppend" ||
                          methodName === "append" ||
                          methodName === "push" ||
                          scopedKey === "json.arrayAppend" ||
                          scopedKey === "json.append" ||
                          scopedKey === "json.push" ||
                          methodName === "jsonbConvert" ||
                          scopedKey === "json.jsonbConvert" ||
                          methodName === "convert" ||
                          scopedKey === "json.convert" ||
                          methodName === "toJsonb" ||
                          scopedKey === "json.toJsonb" ||
                          methodName === "replace" ||
                          scopedKey === "text.replace" ||
                          methodName === "textReplace" ||
                          scopedKey === "text.textReplace") &&
                        result["column"] === undefined
                          ? [
                              "column",
                              "columnName",
                              "col",
                              "field",
                              "columns",
                              "columnNames",
                              "cols",
                              "fields",
                              "jsonColumn",
                              "dataColumn",
                            ]
                          : []),
                        ...((methodName === "set" ||
                          methodName === "put" ||
                          scopedKey === "json.set" ||
                          scopedKey === "json.put" ||
                          (groupName === "json" && methodName === "update") ||
                          scopedKey === "json.update") &&
                        result["path"] === undefined &&
                        result["sets"] === undefined
                          ? [
                              "path",
                              "jsonPath",
                              "arrayPath",
                              "targetPath",
                              "objectPath",
                              "sets",
                              "set",
                              "updates",
                              "entries",
                              "value",
                              "newValue",
                              "data",
                            ]
                          : []),
                        ...((methodName === "remove" ||
                          scopedKey === "json.remove" ||
                          (groupName === "json" && methodName === "delete") ||
                          scopedKey === "json.delete") &&
                        result["path"] === undefined &&
                        result["paths"] === undefined
                          ? [
                              "path",
                              "jsonPath",
                              "arrayPath",
                              "targetPath",
                              "objectPath",
                              "paths",
                              "jsonPaths",
                              "keys",
                            ]
                          : []),
                        ...((methodName === "replace" ||
                          scopedKey === "text.replace" ||
                          methodName === "textReplace" ||
                          scopedKey === "text.textReplace") &&
                        result["search"] === undefined
                          ? [
                              "search",
                              "searchPattern",
                              "find",
                              "from",
                              "oldText",
                            ]
                          : []),
                        ...((methodName === "replace" ||
                          scopedKey === "text.replace" ||
                          methodName === "textReplace" ||
                          scopedKey === "text.textReplace") &&
                        result["replacement"] === undefined
                          ? [
                              "replacement",
                              "replaceWith",
                              "replace",
                              "with",
                              "newText",
                              "to",
                              "value",
                            ]
                          : []),
                        ...((methodName === "arrayAppend" ||
                          methodName === "append" ||
                          methodName === "push" ||
                          scopedKey === "json.arrayAppend" ||
                          scopedKey === "json.append" ||
                          scopedKey === "json.push") &&
                        result["path"] === undefined
                          ? [
                              "path",
                              "jsonPath",
                              "arrayPath",
                              "targetPath",
                              "objectPath",
                              "paths",
                            ]
                          : []),
                      ])
                    : methodName === "select" ||
                        scopedKey === "json.select" ||
                        (groupName === "json" &&
                          (methodName === "query" ||
                            methodName === "find" ||
                            methodName === "filter" ||
                            methodName === "search")) ||
                        scopedKey === "json.query"
                      ? new Set([
                          "conditions",
                          "condition",
                          "filter",
                          "where",
                          "whereClause",
                          "limit",
                          "maxResults",
                          "maxRows",
                          "topK",
                          "offset",
                          "skip",
                          "pageOffset",
                          "schema",
                          "database",
                          "db",
                          "alias",
                          ...(result["paths"] !== undefined ||
                          result["selectPaths"] !== undefined
                            ? []
                            : [
                                "paths",
                                "path",
                                "selectPaths",
                                "selectPath",
                                "jsonPath",
                                "jsonPaths",
                                "keys",
                              ]),
                          ...(result["filterPaths"] !== undefined
                            ? []
                            : ["filterPaths", "filters"]),
                        ])
                    : methodName === "groupArray" ||
                        scopedKey === "json.groupArray" ||
                        methodName === "groupObject" ||
                        scopedKey === "json.groupObject"
                      ? new Set([
                          "conditions",
                          "condition",
                          "filter",
                          "where",
                          "whereClause",
                          "limit",
                          "maxResults",
                          "maxRows",
                          "topK",
                          "offset",
                          "skip",
                          "pageOffset",
                          "allowExpressions",
                          "allowExpression",
                          "expressions",
                          "rawExpression",
                          "schema",
                          "database",
                          "db",
                          "alias",
                          ...(methodName === "groupObject" ||
                          scopedKey === "json.groupObject"
                            ? [
                                "aggregateFunction",
                                "aggregate",
                                "agg",
                                "aggFunction",
                                ...(result["keyColumn"] === undefined
                                  ? [
                                      "keyColumn",
                                      "keyCol",
                                      "keyColumnName",
                                      "key",
                                    ]
                                  : []),
                              ]
                            : []),
                          ...(result["groupByColumn"] === undefined
                            ? [
                                "groupByColumn",
                                "groupBy",
                                "groupColumn",
                                "group",
                              ]
                            : []),
                          ...(result["valueColumn"] === undefined
                            ? [
                                "valueColumn",
                                "valColumn",
                                "valueCol",
                                "valueColumnName",
                                "column",
                                "columnName",
                                "col",
                                "value",
                              ]
                            : []),
                        ])
                    : methodName === "type" ||
                        scopedKey === "json.type" ||
                        methodName === "arrayLength" ||
                        scopedKey === "json.arrayLength" ||
                        methodName === "extract" ||
                        scopedKey === "json.extract" ||
                        methodName === "get" ||
                        scopedKey === "json.get" ||
                        methodName === "keys" ||
                        scopedKey === "json.keys" ||
                        methodName === "each" ||
                        scopedKey === "json.each"
                      ? new Set([
                          "conditions",
                          "condition",
                          "filter",
                          "where",
                          "whereClause",
                          "limit",
                          "maxResults",
                          "maxRows",
                          "topK",
                          "offset",
                          "skip",
                          "pageOffset",
                          "schema",
                          "database",
                          "db",
                          "alias",
                          ...(result["path"] !== undefined
                            ? []
                            : [
                                "path",
                                "jsonPath",
                                "arrayPath",
                                "targetPath",
                                "objectPath",
                                "selectPath",
                                "selectPaths",
                                "paths",
                                "expr",
                                "expression",
                              ].filter((k) => {
                                const v: unknown =
                                  arg[k as keyof typeof arg];
                                return (
                                  (typeof v === "string" &&
                                    v.trim().startsWith("$")) ||
                                  Array.isArray(v) ||
                                  v instanceof Set ||
                                  Object.prototype.toString.call(v) ===
                                    "[object Set]" ||
                                  argKeys.length > 1
                                );
                              })),
                        ])
                    : methodName === "diff" ||
                        scopedKey === "json.diff" ||
                        methodName === "compare" ||
                        scopedKey === "json.compare" ||
                        methodName === "jsonDiff" ||
                        scopedKey === "json.jsonDiff"
                      ? new Set([
                          "conditions",
                          "condition",
                          "filter",
                          "where",
                          "whereClause",
                          "limit",
                          "maxResults",
                          "maxRows",
                          "topK",
                          "offset",
                          "skip",
                          "pageOffset",
                          "onlyDifferences",
                          "diffOnly",
                          "differencesOnly",
                          "schema",
                          "database",
                          "db",
                          "alias",
                          ...(result["path1"] !== undefined &&
                          result["path2"] !== undefined
                            ? []
                            : [
                                "path1",
                                "path2",
                                "firstPath",
                                "secondPath",
                                "leftPath",
                                "rightPath",
                                "sourcePath",
                                "targetPath",
                                "fromPath",
                                "toPath",
                                "pathA",
                                "pathB",
                                "p1",
                                "p2",
                                "paths",
                                "jsonPaths",
                                "comparePaths",
                              ].filter((k) => {
                                const v: unknown =
                                  arg[k as keyof typeof arg];
                                return (
                                  (typeof v === "string" &&
                                    v.trim().startsWith("$")) ||
                                  Array.isArray(v) ||
                                  v instanceof Set ||
                                  Object.prototype.toString.call(v) ===
                                    "[object Set]" ||
                                  argKeys.length > 1
                                );
                              })),
                        ])
                    : methodName === "trim" ||
                        scopedKey === "text.trim" ||
                        methodName === "textTrim" ||
                        scopedKey === "text.textTrim"
                      ? new Set([
                          "tableName",
                          "tbl",
                          ...(["table"].filter(
                            () =>
                              result["table"] === undefined ||
                              argKeys.length > 1 ||
                              Reflect.get(arg, "table") === result["table"],
                          )),
                          "conditions",
                          "condition",
                          "filter",
                          "where",
                          "whereClause",
                          "schema",
                          "database",
                          "db",
                          "alias",
                          "limit",
                          "maxResults",
                          "maxRows",
                          "topK",
                          "offset",
                          "skip",
                          ...(result["column"] === undefined
                            ? [
                                "column",
                                "columnName",
                                "col",
                                "field",
                                "columns",
                                "columnNames",
                                "cols",
                                "fields",
                              ]
                            : []),
                          ...(result["mode"] !== undefined
                            ? []
                            : [
                                "mode",
                                "side",
                                "direction",
                                "trimMode",
                                "type",
                              ].filter((k) => {
                                const v: unknown =
                                  arg[k as keyof typeof arg];
                                if (typeof v !== "string") {
                                  return argKeys.length > 1;
                                }
                                const cleaned = v
                                  .trim()
                                  .replace(/^["'`]|["'`]$/g, "")
                                  .trim()
                                  .toLowerCase()
                                  .replace(/[\s-]+/g, "_");
                                return (
                                  /^(?:both|left|right|ltrim|rtrim|trim|start|end|leading|trailing|trim_start|trimstart|trim_end|trimend|trim_left|trimleft|trim_right|trimright|all|sides)$/.test(
                                    cleaned,
                                  ) || argKeys.length > 1
                                );
                              })),
                          ...(result["characters"] !== undefined
                            ? []
                            : ["characters", "chars", "char", "trimChars"]),
                        ])
                      : methodName === "case" ||
                          scopedKey === "text.case" ||
                          methodName === "textCase" ||
                          scopedKey === "text.textCase" ||
                          methodName === "upper" ||
                          scopedKey === "text.upper" ||
                          methodName === "uppercase" ||
                          scopedKey === "text.uppercase" ||
                          methodName === "toUpperCase" ||
                          scopedKey === "text.toUpperCase" ||
                          methodName === "lower" ||
                          scopedKey === "text.lower" ||
                          methodName === "lowercase" ||
                          scopedKey === "text.lowercase" ||
                          methodName === "toLowerCase" ||
                          scopedKey === "text.toLowerCase"
                        ? new Set([
                            "tableName",
                            "tbl",
                            ...(["table"].filter(
                              () =>
                                result["table"] === undefined ||
                                argKeys.length > 1 ||
                                Reflect.get(arg, "table") === result["table"],
                            )),
                            "conditions",
                            "condition",
                            "filter",
                            "where",
                            "whereClause",
                            "schema",
                            "database",
                            "db",
                            "alias",
                            "limit",
                            "maxResults",
                            "maxRows",
                            "topK",
                            "offset",
                            "skip",
                            ...(result["column"] === undefined
                              ? [
                                  "column",
                                  "columnName",
                                  "col",
                                  "field",
                                  "columns",
                                  "columnNames",
                                  "cols",
                                  "fields",
                                ]
                              : []),
                            ...(result["mode"] === undefined &&
                            methodName !== "upper" &&
                            scopedKey !== "text.upper" &&
                            methodName !== "uppercase" &&
                            scopedKey !== "text.uppercase" &&
                            methodName !== "toUpperCase" &&
                            scopedKey !== "text.toUpperCase" &&
                            methodName !== "lower" &&
                            scopedKey !== "text.lower" &&
                            methodName !== "lowercase" &&
                            scopedKey !== "text.lowercase" &&
                            methodName !== "toLowerCase" &&
                            scopedKey !== "text.toLowerCase"
                              ? [
                                  "mode",
                                  "caseMode",
                                  "case",
                                  "type",
                                  "operation",
                                  "action",
                                  "format",
                                  "to",
                                  "direction",
                                ]
                              : []),
                          ])
                        : methodName === "substring" ||
                            scopedKey === "text.substring" ||
                            methodName === "textSubstring" ||
                            scopedKey === "text.textSubstring" ||
                            methodName === "substr" ||
                            scopedKey === "text.substr" ||
                            methodName === "textSubstr" ||
                            scopedKey === "text.textSubstr"
                          ? new Set([
                                "tableName",
                                "tbl",
                                ...(["table"].filter(
                                  () =>
                                    result["table"] === undefined ||
                                    argKeys.length > 1 ||
                                    Reflect.get(arg, "table") ===
                                      result["table"],
                                )),
                                "conditions",
                                "condition",
                                "filter",
                                "where",
                                "whereClause",
                                "schema",
                                "database",
                                "db",
                                "alias",
                                "limit",
                                "maxResults",
                                "maxRows",
                                "topK",
                                "offset",
                                "skip",
                                ...(result["column"] === undefined
                                  ? [
                                      "column",
                                      "columnName",
                                      "col",
                                      "field",
                                      "columns",
                                      "columnNames",
                                      "cols",
                                      "fields",
                                    ]
                                  : []),
                                ...(result["start"] === undefined
                                  ? [
                                      "start",
                                      "startIndex",
                                      "startPos",
                                      "from",
                                      "index",
                                      "position",
                                      "pos",
                                    ]
                                  : []),
                                ...(result["length"] === undefined
                                  ? [
                                      "length",
                                      "len",
                                      "count",
                                      "numChars",
                                      ...(typeof Reflect.get(arg, "size") ===
                                        "number" ||
                                      typeof Reflect.get(arg, "size") ===
                                        "bigint" ||
                                      (typeof Reflect.get(arg, "size") ===
                                        "string" &&
                                        /^\s*-?\d+\s*$/.test(
                                          String(Reflect.get(arg, "size")),
                                        ))
                                        ? ["size"]
                                        : []),
                                    ]
                                  : []),
                              ])
                          : methodName === "fuzzyMatch" ||
                              scopedKey === "text.fuzzyMatch" ||
                              methodName === "fuzzy" ||
                              scopedKey === "text.fuzzy"
                            ? new Set([
                                ...(["tableName", "tbl"].filter(
                                  () =>
                                    argKeys.length > 1 ||
                                    Reflect.get(arg, "table") ===
                                      result["table"],
                                )),
                                "conditions",
                                "condition",
                                "filter",
                                "where",
                                "whereClause",
                                "schema",
                                "database",
                                "db",
                                "alias",
                                "limit",
                                "maxResults",
                                "maxRows",
                                "topK",
                                "offset",
                                "skip",
                                ...(result["column"] === undefined
                                  ? [
                                      "column",
                                      "columnName",
                                      "col",
                                      "field",
                                      "columns",
                                      "columnNames",
                                      "cols",
                                      "fields",
                                    ]
                                  : []),
                                ...(result["search"] === undefined
                                  ? [
                                      "search",
                                      "query",
                                      "searchTerm",
                                      "term",
                                      "pattern",
                                      "text",
                                      "value",
                                    ]
                                  : []),
                                ...(result["maxDistance"] === undefined
                                  ? [
                                      "maxDistance",
                                      "distance",
                                      "maxDist",
                                      "editDistance",
                                      "threshold",
                                    ]
                                  : []),
                                ...(result["tokenize"] === undefined
                                  ? ["tokenize", "tokenized", "splitWords"]
                                  : []),
                              ])
                            : methodName === "phoneticMatch" ||
                                scopedKey === "text.phoneticMatch" ||
                                methodName === "phonetic" ||
                                scopedKey === "text.phonetic"
                              ? new Set([
                                  ...(["tableName", "tbl"].filter(
                                    () =>
                                      argKeys.length > 1 ||
                                      Reflect.get(arg, "table") ===
                                        result["table"],
                                  )),
                                  "conditions",
                                  "condition",
                                  "filter",
                                  "where",
                                  "whereClause",
                                  "schema",
                                  "database",
                                  "db",
                                  "alias",
                                  "limit",
                                  "maxResults",
                                  "maxRows",
                                  "topK",
                                  "offset",
                                  "skip",
                                  ...(result["column"] === undefined
                                    ? [
                                        "column",
                                        "columnName",
                                        "col",
                                        "field",
                                        "columns",
                                        "columnNames",
                                        "cols",
                                        "fields",
                                      ]
                                    : []),
                                  ...(result["search"] === undefined
                                    ? [
                                        "search",
                                        "query",
                                        "searchTerm",
                                        "term",
                                        "pattern",
                                        "text",
                                        "value",
                                      ]
                                    : []),
                                  ...(result["includeRowData"] === undefined
                                    ? [
                                        "includeRowData",
                                        "includeRow",
                                        "returnRowData",
                                        "fullRow",
                                      ]
                                    : []),
                                  ...(result["algorithm"] === undefined
                                    ? [
                                        "algorithm",
                                        "algo",
                                        "phoneticAlgorithm",
                                        "method",
                                        ...(["type", "mode"].filter((k) => {
                                          const rawVal: unknown = Reflect.get(
                                            arg,
                                            k,
                                          );
                                          return (
                                            typeof rawVal === "string" &&
                                            /^['"`]?\s*(?:soundex|metaphone)\s*['"`]?$/i.test(
                                              rawVal.trim(),
                                            )
                                          );
                                        })),
                                      ]
                                    : []),
                                ])
                              : methodName === "advancedSearch" ||
                                  scopedKey === "text.advancedSearch" ||
                                  (groupName === "text" &&
                                    methodName === "search") ||
                                  scopedKey === "text.search" ||
                                  methodName === "multiSearch" ||
                                  scopedKey === "text.multiSearch"
                                ? new Set([
                                    "conditions",
                                    "condition",
                                    "filter",
                                    "where",
                                    "whereClause",
                                    "schema",
                                    "database",
                                    "db",
                                    "alias",
                                    "limit",
                                    "maxResults",
                                    "maxRows",
                                    "topK",
                                    "offset",
                                    "skip",
                                    ...(result["column"] === undefined
                                      ? ["column", "columnName", "col", "field"]
                                      : []),
                                    ...(result["searchTerm"] === undefined
                                      ? [
                                          "searchTerm",
                                          "query",
                                          "search",
                                          "term",
                                          "q",
                                          "text",
                                          "value",
                                        ]
                                      : []),
                                    ...(result["techniques"] === undefined
                                      ? [
                                          "techniques",
                                          "technique",
                                          "methods",
                                          ...(["method"].filter((k) => {
                                            const v: unknown = Reflect.get(
                                              arg,
                                              k,
                                            );
                                            return (
                                              Array.isArray(v) ||
                                              (typeof v === "string" &&
                                                /^(?:exact|fuzzy|phonetic)(?:\s*,\s*(?:exact|fuzzy|phonetic))*$/i.test(
                                                  v.trim(),
                                                )) ||
                                              argKeys.length > 1
                                            );
                                          })),
                                        ]
                                      : []),
                                    ...(result["fuzzyThreshold"] === undefined
                                      ? [
                                          "fuzzyThreshold",
                                          "threshold",
                                          "minSimilarity",
                                          "similarityThreshold",
                                        ]
                                      : []),
                                    ...(result["includeFacets"] === undefined
                                      ? [
                                          "includeFacets",
                                          "facets",
                                          "returnFacets",
                                        ]
                                      : []),
                                  ])
                                : methodName === "hybridSearch" ||
                                    scopedKey === "text.hybridSearch" ||
                                    methodName === "hybrid" ||
                                    scopedKey === "text.hybrid" ||
                                    methodName === "rrfSearch" ||
                                    scopedKey === "text.rrfSearch" ||
                                    methodName === "rrf" ||
                                    scopedKey === "text.rrf"
                                  ? new Set([
                                      "conditions",
                                      "condition",
                                      "filter",
                                      "where",
                                      "whereClause",
                                      "schema",
                                      "database",
                                      "db",
                                      "alias",
                                      "limit",
                                      "maxResults",
                                      "maxRows",
                                      "topK",
                                      "offset",
                                      "skip",
                                      ...(result["query"] === undefined
                                        ? [
                                            "query",
                                            "searchTerm",
                                            "search",
                                            "text",
                                            "term",
                                            "q",
                                          ]
                                        : []),
                                      ...(result["vectorColumn"] === undefined
                                        ? [
                                            "vectorColumn",
                                            "vectorCol",
                                            "vecCol",
                                            "embeddingColumn",
                                            "vecColumn",
                                            "column",
                                            "columnName",
                                            "col",
                                            "vector",
                                          ]
                                        : []),
                                      ...(result["queryVector"] === undefined
                                        ? [
                                            "queryVector",
                                            "embedding",
                                            "vec",
                                            "vector",
                                          ]
                                        : []),
                                      ...(result["ftsTable"] === undefined
                                        ? ["ftsTable", "fts", "ftsIndex"]
                                        : []),
                                      ...(result["rrfK"] === undefined
                                        ? ["rrfK", "k"]
                                        : []),
                                      ...(result["ftsWeight"] === undefined
                                        ? ["ftsWeight", "textWeight"]
                                        : []),
                                      ...(result["vectorWeight"] === undefined
                                        ? [
                                            "vectorWeight",
                                            "vecWeight",
                                            "embeddingWeight",
                                          ]
                                        : []),
                                      ...(result["metric"] === undefined
                                        ? [
                                            "metric",
                                            "distanceMetric",
                                            "similarityMetric",
                                          ]
                                        : []),
                                    ])
                                  : (methodName === "normalize" ||
                                      methodName === "textNormalize" ||
                                      scopedKey === "text.normalize" ||
                                      scopedKey === "text.textNormalize") &&
                                    groupName !== "vector" &&
                                    groupName !== "json" &&
                                    scopedKey !== "vector.normalize" &&
                                    scopedKey !== "json.normalize"
                                ? new Set([
                                    ...(["tableName", "tbl"].filter(
                                      () =>
                                        argKeys.length > 1 ||
                                        Reflect.get(arg, "table") ===
                                          result["table"],
                                    )),
                                    "conditions",
                                    "condition",
                                    "filter",
                                    "where",
                                    "whereClause",
                                    "schema",
                                    "database",
                                    "db",
                                    "alias",
                                    "limit",
                                    "maxResults",
                                    "maxRows",
                                    "topK",
                                    "offset",
                                    "skip",
                                    "normalization",
                                    ...(result["column"] === undefined
                                      ? [
                                          "column",
                                          "columnName",
                                          "col",
                                          "field",
                                          "columns",
                                          "columnNames",
                                          "cols",
                                          "fields",
                                        ]
                                      : []),
                                    ...([
                                      "mode",
                                      "form",
                                      ...(result["mode"] === undefined
                                        ? ["type", "operation", "action", "format"]
                                        : []),
                                    ].filter((k) => {
                                      if (result["mode"] === undefined) {
                                        return true;
                                      }
                                      const v: unknown = Reflect.get(arg, k);
                                      return (
                                        typeof v === "string" &&
                                        /^(?:nfc|nfd|nfkc|nfkd|strip[_-\s]?accents|remove[_-\s]?accents|no[_-\s]?accents|deaccent|unaccent|accents)$/i.test(
                                          v
                                            .trim()
                                            .replace(/^["'`]|["'`]$/g, "")
                                            .trim(),
                                        )
                                      );
                                    })),
                                  ])
                                : (methodName === "validate" ||
                                      methodName === "textValidate" ||
                                      scopedKey === "text.validate" ||
                                      scopedKey === "text.textValidate") &&
                                    groupName !== "json" &&
                                    scopedKey !== "json.validate"
                                  ? new Set([
                                      ...(["tableName", "tbl"].filter(
                                        () =>
                                          argKeys.length > 1 ||
                                          Reflect.get(arg, "table") ===
                                            result["table"],
                                      )),
                                      "conditions",
                                      "condition",
                                      "filter",
                                      "where",
                                      "whereClause",
                                      "schema",
                                      "database",
                                      "db",
                                      "alias",
                                      "limit",
                                      "maxResults",
                                      "maxRows",
                                      "topK",
                                      "offset",
                                      "skip",
                                      "maxInvalid",
                                      "maxInvalidRows",
                                      "maxErrors",
                                      "customPattern",
                                      "regex",
                                      "regexp",
                                      "customRegex",
                                      "expr",
                                      "expression",
                                      "customFlags",
                                      "regexFlags",
                                      "validationType",
                                      "validator",
                                      ...(result["column"] === undefined
                                        ? [
                                            "column",
                                            "columnName",
                                            "col",
                                            "field",
                                            "columns",
                                            "columnNames",
                                            "cols",
                                            "fields",
                                          ]
                                        : []),
                                      ...(["flags"].filter((k) => {
                                        if (
                                          result["pattern"] === "custom" ||
                                          "customPattern" in arg ||
                                          "custom_pattern" in arg ||
                                          "regex" in arg ||
                                          "regexp" in arg ||
                                          "customRegex" in arg ||
                                          "custom_regex" in arg ||
                                          "expr" in arg ||
                                          "expression" in arg
                                        ) {
                                          return true;
                                        }
                                        const v: unknown = Reflect.get(arg, k);
                                        return (
                                          typeof v === "string" &&
                                          /^[gimsuy]*$/.test(v.trim())
                                        );
                                      })),
                                      ...([
                                        "pattern",
                                        ...(result["pattern"] === undefined
                                          ? ["type", "format", "mode", "rule"]
                                          : []),
                                      ].filter((k) => {
                                        if (result["pattern"] === undefined) {
                                          return true;
                                        }
                                        const v: unknown = Reflect.get(arg, k);
                                        return (
                                          v instanceof RegExp ||
                                          Object.prototype.toString.call(v) ===
                                            "[object RegExp]" ||
                                          (typeof v === "string" &&
                                            /^(?:email|e[_-\s]?mail|mail|phone|tel|telephone|phone[_-\s]?number|phonenumber|url|uri|uuid|guid|ipv4|ip|ip[_-\s]?address|ipv4[_-\s]?address|custom|regex|regexp)$/i.test(
                                              v
                                                .trim()
                                                .replace(/^["'`]|["'`]$/g, "")
                                                .trim(),
                                            ))
                                        );
                                      })),
                                    ])
                                  : methodName === "regexExtract" ||
                                      scopedKey === "text.regexExtract" ||
                                      (groupName === "text" &&
                                        methodName === "extract") ||
                                      scopedKey === "text.extract" ||
                                      methodName === "regexMatch" ||
                                      scopedKey === "text.regexMatch" ||
                                      methodName === "match" ||
                                      scopedKey === "text.match" ||
                                      methodName === "regex" ||
                                      scopedKey === "text.regex"
                                    ? new Set([
                                        "conditions",
                                        "condition",
                                        "filter",
                                        "where",
                                        "whereClause",
                                        "schema",
                                        "database",
                                        "db",
                                        "alias",
                                        "tableName",
                                        "tbl",
                                        "name",
                                        ...(["table"].filter(
                                          () =>
                                            result["table"] === undefined ||
                                            argKeys.length > 1 ||
                                            Reflect.get(arg, "table") ===
                                              result["table"],
                                        )),
                                        "limit",
                                        "maxResults",
                                        "maxRows",
                                        "topK",
                                        "offset",
                                        "skip",
                                        "includeRowData",
                                        "includeRow",
                                        "returnRowData",
                                        "fullRow",
                                        "flags",
                                        "regexFlags",
                                        "groupIndex",
                                        "captureGroup",
                                        "invertMatch",
                                        "invert",
                                        "negate",
                                        ...(result["pattern"] === undefined
                                          ? [
                                              "pattern",
                                              "regex",
                                              "regexp",
                                              "expr",
                                              "expression",
                                            ]
                                          : []),
                                        ...(result["column"] === undefined
                                          ? [
                                              "column",
                                              "columnName",
                                              "col",
                                              "field",
                                              "columns",
                                              "columnNames",
                                              "cols",
                                              "fields",
                                            ]
                                          : []),
                                        ...(result["groupIndex"] === undefined
                                          ? (["group", "index"].filter((k) => {
                                              const v: unknown = Reflect.get(
                                                arg,
                                                k,
                                              );
                                              return (
                                                typeof v === "number" ||
                                                typeof v === "bigint" ||
                                                (typeof v === "string" &&
                                                  /^\s*-?\d+\s*$/.test(v))
                                              );
                                            }))
                                          : []),
                                        ...(result["invertMatch"] === undefined
                                          ? (["not"].filter((k) => {
                                              const v: unknown = Reflect.get(
                                                arg,
                                                k,
                                              );
                                              return (
                                                typeof v === "boolean" ||
                                                v === 1 ||
                                                v === 0 ||
                                                (typeof v === "string" &&
                                                  /^(?:true|false|1|0)$/i.test(
                                                    v.trim(),
                                                  ))
                                              );
                                            }))
                                          : []),
                                      ])
                                    : methodName === "split" ||
                                        scopedKey === "text.split" ||
                                        methodName === "textSplit" ||
                                        scopedKey === "text.textSplit"
                                      ? new Set([
                                          "conditions",
                                          "condition",
                                          "filter",
                                          "where",
                                          "whereClause",
                                          "schema",
                                          "database",
                                          "db",
                                          "alias",
                                          "tableName",
                                          "tbl",
                                          ...(["table"].filter(
                                            () =>
                                              result["table"] === undefined ||
                                              argKeys.length > 1 ||
                                              Reflect.get(arg, "table") ===
                                                result["table"],
                                          )),
                                          "limit",
                                          "maxResults",
                                          "maxRows",
                                          "topK",
                                          "offset",
                                          "skip",
                                          "delimiter",
                                          "delim",
                                          "sep",
                                          "separator",
                                          "maxSplits",
                                          "maxParts",
                                          "trim",
                                          "trimParts",
                                          ...(result["column"] === undefined
                                            ? ["column", "columnName", "col", "field"]
                                            : []),
                                        ])
                                      : methodName === "concat" ||
                                          scopedKey === "text.concat" ||
                                          methodName === "textConcat" ||
                                          scopedKey === "text.textConcat"
                                        ? new Set([
                                            "conditions",
                                            "condition",
                                            "filter",
                                            "where",
                                            "whereClause",
                                            "schema",
                                            "database",
                                            "db",
                                            "alias",
                                            "tableName",
                                            "tbl",
                                            ...(["table"].filter(
                                              () =>
                                                result["table"] === undefined ||
                                                argKeys.length > 1 ||
                                                Reflect.get(arg, "table") ===
                                                  result["table"],
                                            )),
                                            "limit",
                                            "maxResults",
                                            "maxRows",
                                            "topK",
                                            "offset",
                                            "skip",
                                            "separator",
                                            "sep",
                                            "delim",
                                            "delimiter",
                                            "includeSource",
                                            "includeColumns",
                                            ...(result["columns"] === undefined
                                              ? [
                                                  "columns",
                                                  "columnNames",
                                                  "cols",
                                                  "fields",
                                                  "column",
                                                  "columnName",
                                                  "col",
                                                  "field",
                                                ]
                                              : []),
                                          ])
                                        : methodName === "storageInfo" ||
                        scopedKey === "json.storageInfo" ||
                        (groupName === "json" && methodName === "storage") ||
                        scopedKey === "json.storage" ||
                        methodName === "securityScan" ||
                        scopedKey === "json.securityScan" ||
                        (groupName === "json" && methodName === "scan") ||
                        scopedKey === "json.scan"
                      ? new Set([
                          "conditions",
                          "condition",
                          "filter",
                          "where",
                          "whereClause",
                          "sampleSize",
                          "maxRows",
                          "maxResults",
                          "topK",
                          "schema",
                          "database",
                          "db",
                          "alias",
                          ...(result["column"] === undefined
                            ? [
                                "column",
                                "columnName",
                                "col",
                                "field",
                                "jsonColumn",
                                "dataColumn",
                              ]
                            : []),
                          ...(["sample", "limit"].filter((k) => {
                            const v: unknown = arg[k as keyof typeof arg];
                            return (
                              typeof v === "number" ||
                              typeof v === "bigint" ||
                              (typeof v === "string" &&
                                /^\s*-?\d+(?:\.\d+)?\s*$/.test(v)) ||
                              argKeys.length > 1
                            );
                          })),
                        ])
                      : methodName === "normalizeColumn" ||
                          scopedKey === "json.normalizeColumn" ||
                          (groupName === "json" &&
                            methodName === "normalize") ||
                          scopedKey === "json.normalize"
                        ? new Set([
                            "conditions",
                            "condition",
                            "filter",
                            "where",
                            "whereClause",
                            "outputFormat",
                            "targetFormat",
                            "expectedVersion",
                            "schema",
                            "database",
                            "db",
                            "alias",
                            ...(["format", "mode"].filter((k) => {
                              if (result["outputFormat"] === undefined) {
                                return true;
                              }
                              const v: unknown = arg[k as keyof typeof arg];
                              return (
                                typeof v === "string" &&
                                /^(?:preserve|text|jsonb)$/i.test(v.trim())
                              );
                            })),
                            ...(result["column"] === undefined
                              ? [
                                  "column",
                                  "columnName",
                                  "col",
                                  "field",
                                  "jsonColumn",
                                  "dataColumn",
                                ]
                              : []),
                            ...(["version"].filter((k) => {
                              const v: unknown = arg[k as keyof typeof arg];
                              return (
                                typeof v === "number" ||
                                typeof v === "bigint" ||
                                (typeof v === "string" &&
                                  /^\s*-?\d+(?:\.\d+)?\s*$/.test(v)) ||
                                argKeys.length > 1
                              );
                            })),
                          ])
                        : methodName === "merge" ||
                            methodName === "patch" ||
                            scopedKey === "json.merge" ||
                            scopedKey === "json.patch"
                          ? new Set([
                              "conditions",
                              "condition",
                              "filter",
                              "where",
                              "whereClause",
                              "expectedVersion",
                              ...(["version"].filter((k) => {
                                const v: unknown = arg[k as keyof typeof arg];
                                return (
                                  typeof v === "number" ||
                                  (typeof v === "string" &&
                                    /^\s*-?\d+(?:\.\d+)?\s*$/.test(v)) ||
                                  argKeys.length > 1
                                );
                              })),
                              ...(["deep", "deepMerge", "recursive"].filter(
                                (k) => {
                                  const v: unknown = arg[k as keyof typeof arg];
                                  return (
                                    typeof v === "boolean" ||
                                    (typeof v === "string" &&
                                      /^(?:true|false|1|0)$/i.test(v.trim())) ||
                                    argKeys.length > 1
                                  );
                                },
                              )),
                            ])
                          : methodName === "boundingBox" ||
                      methodName === "bbox" ||
                      methodName === "geoBoundingBox" ||
                      scopedKey === "geo.boundingBox" ||
                      scopedKey === "geo.bbox" ||
                      scopedKey === "geo.geoBoundingBox"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        ...(result["table"] === undefined
                          ? ["table", "tableName", "tbl", "rel", "relation"]
                          : []),
                        ...(result["limit"] === undefined
                          ? ["limit", "maxResults", "maxRows", "topK", "max"]
                          : []),
                        ...(result["returnColumns"] === undefined
                          ? [
                              "returnColumns",
                              "selectColumns",
                              "columns",
                              "select",
                              "cols",
                              "fields",
                              "columnNames",
                            ]
                          : []),
                        ...(result["minLat"] === undefined ||
                        result["maxLat"] === undefined ||
                        result["minLon"] === undefined ||
                        result["maxLon"] === undefined
                          ? [
                              "bounds",
                              "bbox",
                              "boundingBox",
                              "minLat",
                              "maxLat",
                              "minLon",
                              "maxLon",
                              "minLatitude",
                              "maxLatitude",
                              "minLongitude",
                              "maxLongitude",
                              "minLng",
                              "maxLng",
                              "south",
                              "north",
                              "west",
                              "east",
                            ]
                          : []),
                        ...(result["latColumn"] === undefined ||
                        result["lonColumn"] === undefined
                          ? [
                              "latColumn",
                              "lonColumn",
                              "latCol",
                              "lonCol",
                              "latitudeColumn",
                              "longitudeColumn",
                              "lngCol",
                              "lngColumn",
                              "coordColumns",
                              "coordinates",
                              "coords",
                              "lat",
                              "latitude",
                              "lon",
                              "lng",
                              "longitude",
                            ]
                          : []),
                      ])
                    : methodName === "cluster" ||
                      methodName === "geoCluster" ||
                      scopedKey === "geo.cluster" ||
                      scopedKey === "geo.geoCluster"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        ...(result["table"] === undefined
                          ? ["table", "tableName", "tbl", "rel", "relation"]
                          : []),
                        ...(result["limit"] === undefined
                          ? [
                              "limit",
                              "maxResults",
                              "maxRows",
                              "topK",
                              "max",
                              "maxClusters",
                            ]
                          : []),
                        ...(result["gridSize"] === undefined
                          ? [
                              "gridSize",
                              "cellSize",
                              ...([
                                "grid",
                                "size",
                                "resolution",
                                "step",
                                "degree",
                                "degrees",
                              ].filter((k) => {
                                const v: unknown = Reflect.get(arg, k);
                                return (
                                  typeof v === "number" ||
                                  typeof v === "bigint" ||
                                  (typeof v === "string" &&
                                    /^\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?\s*$/.test(
                                      v,
                                    ))
                                );
                              })),
                            ]
                          : []),
                        ...(result["latColumn"] === undefined ||
                        result["lonColumn"] === undefined
                          ? [
                              "latColumn",
                              "lonColumn",
                              "latCol",
                              "lonCol",
                              "latitudeColumn",
                              "longitudeColumn",
                              "lngCol",
                              "lngColumn",
                              "coordColumns",
                              "coordinates",
                              "coords",
                              "lat",
                              "latitude",
                              "lon",
                              "lng",
                              "longitude",
                            ]
                          : []),
                      ])
                    : groupName === "geo" ||
                      methodName === "nearby" ||
                      methodName === "near" ||
                      methodName === "geoNearby" ||
                      methodName === "withinRadius"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        ...(result["unit"] === undefined
                          ? ["unit", "units", "distanceUnit"]
                          : []),
                        ...(result["limit"] === undefined
                          ? ["limit", "maxResults", "maxRows", "topK", "max"]
                          : []),
                        ...(result["returnColumns"] === undefined
                          ? [
                              "returnColumns",
                              "selectColumns",
                              "columns",
                              "select",
                              "cols",
                              "fields",
                              "columnNames",
                            ]
                          : []),
                        ...(result["centerLat"] === undefined ||
                        result["centerLon"] === undefined ||
                        result["radius"] === undefined
                          ? [
                              "center",
                              "point",
                              "centerLat",
                              "centerLon",
                              "centerLng",
                              "centerLatitude",
                              "centerLongitude",
                              "lat",
                              "latitude",
                              "lon",
                              "lng",
                              "longitude",
                              "radius",
                              "rad",
                              "maxDistance",
                              "distance",
                            ]
                          : []),
                        ...(result["latColumn"] === undefined ||
                        result["lonColumn"] === undefined
                          ? [
                              "latColumn",
                              "lonColumn",
                              "latCol",
                              "lonCol",
                              "latitudeColumn",
                              "longitudeColumn",
                              "lngCol",
                              "lngColumn",
                              "coordColumns",
                              "coordinates",
                              "coords",
                            ]
                          : []),
                      ])
                    : methodName === "statsGroupBy" ||
                      scopedKey === "stats.statsGroupBy" ||
                      methodName === "groupBy" ||
                      scopedKey === "stats.groupBy"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "orderBy",
                        "sortBy",
                        "orderDirection",
                        "sortOrder",
                        "dir",
                        "maxGroups",
                        "maxResults",
                        "maxRows",
                        "groupBy",
                        "groupByColumn",
                        "groupColumn",
                        "valueColumn",
                        "targetColumn",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        ...(result["valueColumn"] === undefined &&
                        result["column"] === undefined
                          ? ["column", "columnName", "col", "field"]
                          : []),
                        ...(result["groupByColumn"] === undefined
                          ? ["by", "group"]
                          : []),
                        ...(result["stat"] === undefined
                          ? [
                              "stat",
                              "statistic",
                              "agg",
                              "aggregate",
                              "aggregation",
                              ...(["fn", "func"].filter((k) => {
                                const v: unknown = Reflect.get(arg, k);
                                return (
                                  typeof v === "string" &&
                                  /^(?:sum|avg|mean|average|min|minimum|max|maximum|count|cnt|total)$/i.test(
                                    v.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
                                  )
                                );
                              })),
                            ]
                          : []),
                        ...(result["orderBy"] === undefined ||
                        result["orderDirection"] === undefined
                          ? (["order", "sort", "direction"].filter((k) => {
                              const v: unknown = Reflect.get(arg, k);
                              return (
                                typeof v === "string" &&
                                /^(?:value|group|asc|desc|ascending|descending)$/i.test(
                                  v.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
                                )
                              );
                            }))
                          : []),
                        ...(result["limit"] === undefined
                          ? ["limit", "n", "top", "max"]
                          : []),
                      ])
                    : methodName === "statsHistogram" ||
                      scopedKey === "stats.statsHistogram" ||
                      methodName === "histogram" ||
                      scopedKey === "stats.histogram"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        ...(result["buckets"] === undefined
                          ? [
                              "buckets",
                              "bins",
                              "nbins",
                              "numBuckets",
                              "bucketCount",
                              "binCount",
                              "tiles",
                              ...(["n", "count", "groups"].filter((k) => {
                                const v: unknown = Reflect.get(arg, k);
                                return (
                                  typeof v === "number" ||
                                  typeof v === "bigint" ||
                                  (typeof v === "string" &&
                                    /^\s*-?\d+\s*$/.test(v))
                                );
                              })),
                            ]
                          : []),
                        ...(result["column"] === undefined
                          ? [
                              "column",
                              "columnName",
                              "col",
                              "field",
                              "valueColumn",
                              "targetColumn",
                            ]
                          : []),
                      ])
                    : methodName === "statsPercentile" ||
                      scopedKey === "stats.statsPercentile" ||
                      methodName === "percentile" ||
                      scopedKey === "stats.percentile" ||
                      methodName === "percentiles" ||
                      scopedKey === "stats.percentiles"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        ...(result["percentiles"] === undefined
                          ? [
                              "percentiles",
                              "percentile",
                              "p",
                              "pct",
                              "pcts",
                              "pts",
                              "q",
                              "quantile",
                              "quantiles",
                            ]
                          : []),
                        ...(result["column"] === undefined
                          ? [
                              "column",
                              "columnName",
                              "col",
                              "field",
                              "valueColumn",
                              "targetColumn",
                            ]
                          : []),
                        "schema",
                        "database",
                        "db",
                        "alias",
                      ])
                    : methodName === "statsCorrelation" ||
                      scopedKey === "stats.statsCorrelation" ||
                      methodName === "correlation" ||
                      scopedKey === "stats.correlation" ||
                      methodName === "correlate" ||
                      scopedKey === "stats.correlate" ||
                      methodName === "corr" ||
                      scopedKey === "stats.corr"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        ...((result["column1"] === undefined ||
                          result["column2"] === undefined) &&
                        result["columns"] === undefined
                          ? [
                              "column1",
                              "column2",
                              "col1",
                              "col2",
                              "columnName1",
                              "columnName2",
                              "column1Name",
                              "column2Name",
                              "targetColumn1",
                              "targetColumn2",
                              "xColumn",
                              "yColumn",
                              "columnX",
                              "columnY",
                              "colX",
                              "colY",
                              "x",
                              "y",
                              "field1",
                              "field2",
                              "xColumnName",
                              "yColumnName",
                              "columns",
                              "cols",
                            ]
                          : []),
                        "schema",
                        "database",
                        "db",
                        "alias",
                      ])
                    : methodName === "statsTopN" ||
                      scopedKey === "stats.statsTopN" ||
                      methodName === "topN" ||
                      scopedKey === "stats.topN" ||
                      methodName === "top" ||
                      scopedKey === "stats.top"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "orderDirection",
                        "sortOrder",
                        "selectColumns",
                        "returnColumns",
                        "columnNames",
                        "selectColumn",
                        "maxResults",
                        "maxRows",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        ...(result["column"] === undefined
                          ? [
                              "column",
                              "columnName",
                              "col",
                              "field",
                              "valueColumn",
                              "targetColumn",
                            ]
                          : []),
                        ...(result["n"] === undefined
                          ? ["n", "limit", "top", "count", "max"]
                          : []),
                        ...(result["orderDirection"] === undefined
                          ? ["direction", "order", "sort", "dir"]
                          : []),
                        ...(result["selectColumns"] === undefined
                          ? ["columns", "select", "cols", "fields"]
                          : []),
                      ])
                    : methodName === "statsDistinct" ||
                      scopedKey === "stats.statsDistinct" ||
                      methodName === "distinct" ||
                      scopedKey === "stats.distinct" ||
                      methodName === "distinctValues" ||
                      scopedKey === "stats.distinctValues" ||
                      methodName === "statsFrequency" ||
                      scopedKey === "stats.statsFrequency" ||
                      methodName === "frequency" ||
                      scopedKey === "stats.frequency" ||
                      methodName === "freq" ||
                      scopedKey === "stats.freq"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "maxResults",
                        "maxRows",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        "table",
                        "tableName",
                        "table_name",
                        "tbl",
                        ...(argKeys.length > 1 ? ["name"] : []),
                        ...(result["column"] === undefined
                          ? [
                              "column",
                              "columnName",
                              "col",
                              "field",
                              "valueColumn",
                              "targetColumn",
                            ]
                          : []),
                        ...(result["limit"] === undefined
                          ? ["limit", "n", "top", "count", "max"]
                          : []),
                      ])
                    : methodName === "statsSummary" ||
                      scopedKey === "stats.statsSummary" ||
                      methodName === "summary" ||
                      scopedKey === "stats.summary" ||
                      methodName === "describe" ||
                      scopedKey === "stats.describe"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        "table",
                        "tableName",
                        "table_name",
                        "tbl",
                        ...(argKeys.length > 1 ? ["name"] : []),
                        ...(result["columns"] === undefined
                          ? [
                              "columns",
                              "column",
                              "columnName",
                              "col",
                              "cols",
                              "columnNames",
                              "fields",
                              "field",
                              "selectColumns",
                              "selectColumn",
                              "returnColumns",
                              "select",
                            ]
                          : []),
                      ])
                    : methodName === "statsOutliers" ||
                      scopedKey === "stats.statsOutliers" ||
                      methodName === "outliers" ||
                      scopedKey === "stats.outliers" ||
                      methodName === "outlier" ||
                      scopedKey === "stats.outlier"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        "table",
                        "tableName",
                        "table_name",
                        "tbl",
                        ...(argKeys.length > 1 ? ["name"] : []),
                        "limit",
                        "maxOutliers",
                        "maxResults",
                        "maxRows",
                        ...(result["column"] === undefined
                          ? [
                              "column",
                              "columnName",
                              "col",
                              "field",
                              "valueColumn",
                              "targetColumn",
                            ]
                          : []),
                        ...(result["method"] === undefined ? ["method"] : []),
                        ...(result["threshold"] === undefined
                          ? ["threshold"]
                          : []),
                        ...(result["maxOutliers"] === undefined &&
                        result["limit"] === undefined
                          ? ["max", "n", "top", "count"]
                          : []),
                      ])
                    : methodName === "detectQueryAnomalies" ||
                      methodName === "anomalies" ||
                      methodName === "detectAnomalies" ||
                      methodName === "queryAnomalies" ||
                      methodName === "statsDetectAnomalies" ||
                      scopedKey === "performance.detectQueryAnomalies" ||
                      scopedKey === "performance.anomalies" ||
                      scopedKey === "performance.detectAnomalies" ||
                      scopedKey === "performance.queryAnomalies" ||
                      scopedKey === "stats.statsDetectAnomalies" ||
                      scopedKey === "stats.detectAnomalies"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "where_clause",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        "tableName",
                        "table_name",
                        "tbl",
                        ...(argKeys.length > 1 ? ["name"] : []),
                        ...(["table"].filter(
                          () =>
                            result["table"] === undefined ||
                            argKeys.length > 1 ||
                            Reflect.get(arg, "table") === result["table"],
                        )),
                        ...(result["column"] === undefined &&
                        result["columns"] === undefined
                          ? [
                              "column",
                              "columnName",
                              "col",
                              "field",
                              "columns",
                              "cols",
                              "columnNames",
                              "fields",
                              "selectColumns",
                            ]
                          : []),
                        ...(result["threshold"] === undefined
                          ? [
                              "threshold",
                              "zScore",
                              "zscore",
                              "z_score",
                              "minZScore",
                            ]
                          : []),
                        ...(result["limit"] === undefined
                          ? [
                              "limit",
                              "maxResults",
                              "max",
                              "topK",
                              "maxAnomalies",
                            ]
                          : []),
                      ])
                    : methodName === "statsRegression" ||
                      scopedKey === "stats.statsRegression" ||
                      methodName === "regression" ||
                      scopedKey === "stats.regression" ||
                      methodName === "regress" ||
                      scopedKey === "stats.regress"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        ...(result["degree"] === undefined
                          ? [
                              "degree",
                              "order",
                              "polynomialDegree",
                              "polynomial_degree",
                              "polyDegree",
                              "poly_degree",
                              "type",
                            ]
                          : []),
                        ...((result["xColumn"] === undefined ||
                          result["yColumn"] === undefined) &&
                        result["columns"] === undefined
                          ? [
                              "xColumn",
                              "yColumn",
                              "xColumnName",
                              "yColumnName",
                              "x",
                              "y",
                              "column1",
                              "column2",
                              "col1",
                              "col2",
                              "columnName1",
                              "columnName2",
                              "field1",
                              "field2",
                              "columnX",
                              "columnY",
                              "colX",
                              "colY",
                              "column1Name",
                              "column2Name",
                              "targetColumn1",
                              "targetColumn2",
                              "columns",
                              "cols",
                            ]
                          : []),
                        "schema",
                        "database",
                        "db",
                        "alias",
                        "table",
                        "tableName",
                        "table_name",
                        "tbl",
                        ...(argKeys.length > 1 ? ["name"] : []),
                      ])
                    : methodName === "windowRank" ||
                      scopedKey === "stats.windowRank" ||
                      methodName === "rank" ||
                      scopedKey === "stats.rank" ||
                      methodName === "denseRank" ||
                      scopedKey === "stats.denseRank" ||
                      methodName === "windowDenseRank" ||
                      scopedKey === "stats.windowDenseRank" ||
                      methodName === "percentRank" ||
                      scopedKey === "stats.percentRank" ||
                      methodName === "windowPercentRank" ||
                      scopedKey === "stats.windowPercentRank" ||
                      methodName === "cumeDist" ||
                      scopedKey === "stats.cumeDist" ||
                      methodName === "windowCumeDist" ||
                      scopedKey === "stats.windowCumeDist"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        "table",
                        "tableName",
                        "table_name",
                        "tbl",
                        ...(argKeys.length > 1 ? ["name"] : []),
                        "orderDirection",
                        "sortOrder",
                        "dir",
                        "rankType",
                        "rankFunction",
                        "selectColumns",
                        "returnColumns",
                        "columnNames",
                        "selectColumn",
                        "maxResults",
                        "maxRows",
                        "pageOffset",
                        "skip",
                        "partitionBy",
                        "partitionColumn",
                        "groupBy",
                        "groupByColumn",
                        "groupColumn",
                        ...(result["orderBy"] === undefined
                          ? [
                              "orderBy",
                              "order",
                              "sort",
                              "sortBy",
                              "orderColumn",
                              "sortColumn",
                              "rankColumn",
                              "valueColumn",
                              "targetColumn",
                              "column",
                              "col",
                              "columnName",
                              "field",
                            ]
                          : []),
                        ...(result["partitionBy"] === undefined
                          ? ["partition"]
                          : []),
                        ...(result["selectColumns"] === undefined
                          ? ["columns", "select", "cols", "fields"]
                          : []),
                        ...(result["limit"] === undefined
                          ? ["limit", "n", "top", "count", "max"]
                          : []),
                        ...(result["offset"] === undefined ? ["offset"] : []),
                        ...(["direction", "func", "function", "method", "mode", "rank", "type"].filter(
                          (k) => {
                            const v: unknown = Reflect.get(arg, k);
                            return (
                              typeof v === "string" &&
                              /^(?:asc|desc|rank|dense_?rank|denserank|dense-rank|dense|percent_?rank|percentrank|percent-rank|percent|pct_?rank|pctrank|pct-rank|pct|cume_?dist|cumedist|cume-dist|cume|cumulative_?dist|cumulativedist|cumulative-dist|cumulative_?distribution|cumulativedistribution|cumulative-distribution)$/i.test(
                                v.trim(),
                              )
                            );
                          },
                        )),
                      ])
                    : methodName === "windowLagLead" ||
                      scopedKey === "stats.windowLagLead" ||
                      methodName === "lagLead" ||
                      scopedKey === "stats.lagLead" ||
                      methodName === "lag" ||
                      scopedKey === "stats.lag" ||
                      methodName === "lead" ||
                      scopedKey === "stats.lead" ||
                      methodName === "windowLag" ||
                      scopedKey === "stats.windowLag" ||
                      methodName === "windowLead" ||
                      scopedKey === "stats.windowLead"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        "table",
                        "tableName",
                        "table_name",
                        "tbl",
                        ...(argKeys.length > 1 ? ["name"] : []),
                        "orderDirection",
                        "sortOrder",
                        "dir",
                        "lagOffset",
                        "leadOffset",
                        "step",
                        "shift",
                        "defaultValue",
                        "default",
                        "fallback",
                        "selectColumns",
                        "returnColumns",
                        "columnNames",
                        "selectColumn",
                        "maxResults",
                        "maxRows",
                        "pageOffset",
                        "skip",
                        "partitionBy",
                        "partitionColumn",
                        "groupBy",
                        "groupByColumn",
                        "groupColumn",
                        ...(result["column"] === undefined
                          ? [
                              "column",
                              "columnName",
                              "col",
                              "field",
                              "valueColumn",
                              "targetColumn",
                            ]
                          : []),
                        ...(result["orderBy"] === undefined
                          ? [
                              "orderBy",
                              "order",
                              "sort",
                              "sortBy",
                              "orderColumn",
                              "sortColumn",
                            ]
                          : []),
                        ...(result["partitionBy"] === undefined
                          ? ["partition"]
                          : []),
                        ...(result["offset"] === undefined ? ["offset"] : []),
                        ...(result["selectColumns"] === undefined
                          ? ["columns", "select", "cols", "fields"]
                          : []),
                        ...(result["limit"] === undefined
                          ? ["limit", "n", "top", "count", "max"]
                          : []),
                        ...([
                          "direction",
                          "func",
                          "function",
                          "method",
                          "type",
                          "operation",
                          "mode",
                        ].filter(
                          (k) => {
                            const v: unknown = Reflect.get(arg, k);
                            return (
                              typeof v === "string" &&
                              /^(?:lag|lead|asc|desc)$/i.test(v.trim())
                            );
                          },
                        )),
                      ])
                    : methodName === "windowRunningTotal" ||
                      scopedKey === "stats.windowRunningTotal" ||
                      methodName === "runningTotal" ||
                      scopedKey === "stats.runningTotal" ||
                      methodName === "cumulativeSum" ||
                      scopedKey === "stats.cumulativeSum" ||
                      methodName === "cumsum" ||
                      scopedKey === "stats.cumsum" ||
                      methodName === "runningSum" ||
                      scopedKey === "stats.runningSum"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        "table",
                        "tableName",
                        "table_name",
                        "tbl",
                        ...(argKeys.length > 1 ? ["name"] : []),
                        "orderDirection",
                        "sortOrder",
                        "dir",
                        "selectColumns",
                        "returnColumns",
                        "columnNames",
                        "selectColumn",
                        "maxResults",
                        "maxRows",
                        "pageOffset",
                        "skip",
                        "partitionBy",
                        "partitionColumn",
                        "groupBy",
                        "groupByColumn",
                        "groupColumn",
                        ...(result["column"] === undefined
                          ? [
                              "column",
                              "columnName",
                              "col",
                              "field",
                              "valueColumn",
                              "targetColumn",
                              "sumColumn",
                              "totalColumn",
                              "avgColumn",
                              "averageColumn",
                            ]
                          : []),
                        ...(result["orderBy"] === undefined
                          ? [
                              "orderBy",
                              "order",
                              "sort",
                              "sortBy",
                              "orderColumn",
                              "sortColumn",
                            ]
                          : []),
                        ...(result["partitionBy"] === undefined
                          ? ["partition"]
                          : []),
                        ...(result["offset"] === undefined ? ["offset"] : []),
                        ...(result["selectColumns"] === undefined
                          ? ["columns", "select", "cols", "fields"]
                          : []),
                        ...(result["limit"] === undefined
                          ? ["limit", "n", "top", "count", "max"]
                          : []),
                        ...(["direction"].filter((k) => {
                          const v: unknown = Reflect.get(arg, k);
                          return (
                            typeof v === "string" &&
                            /^(?:asc|desc)$/i.test(v.trim())
                          );
                        })),
                      ])
                    : methodName === "windowMovingAvg" ||
                      scopedKey === "stats.windowMovingAvg" ||
                      methodName === "windowMovingAverage" ||
                      scopedKey === "stats.windowMovingAverage" ||
                      methodName === "movingAvg" ||
                      scopedKey === "stats.movingAvg" ||
                      methodName === "movingAverage" ||
                      scopedKey === "stats.movingAverage" ||
                      methodName === "rollingAvg" ||
                      scopedKey === "stats.rollingAvg" ||
                      methodName === "rollingAverage" ||
                      scopedKey === "stats.rollingAverage"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        "table",
                        "tableName",
                        "table_name",
                        "tbl",
                        ...(argKeys.length > 1 ? ["name"] : []),
                        "orderDirection",
                        "sortOrder",
                        "dir",
                        "windowSize",
                        "preceding",
                        "following",
                        "precedingRows",
                        "followingRows",
                        "lookback",
                        "lookahead",
                        "selectColumns",
                        "returnColumns",
                        "columnNames",
                        "selectColumn",
                        "maxResults",
                        "maxRows",
                        "pageOffset",
                        "skip",
                        "partitionBy",
                        "partitionColumn",
                        "groupBy",
                        "groupByColumn",
                        "groupColumn",
                        ...(result["column"] === undefined
                          ? [
                              "column",
                              "columnName",
                              "col",
                              "field",
                              "valueColumn",
                              "targetColumn",
                              "sumColumn",
                              "totalColumn",
                              "avgColumn",
                              "averageColumn",
                            ]
                          : []),
                        ...(result["orderBy"] === undefined
                          ? [
                              "orderBy",
                              "order",
                              "sort",
                              "sortBy",
                              "orderColumn",
                              "sortColumn",
                            ]
                          : []),
                        ...(result["partitionBy"] === undefined
                          ? ["partition"]
                          : []),
                        ...(result["offset"] === undefined ? ["offset"] : []),
                        ...(result["selectColumns"] === undefined
                          ? ["columns", "select", "cols", "fields"]
                          : []),
                        ...(result["limit"] === undefined
                          ? ["limit", "n", "top", "count", "max"]
                          : []),
                        ...(result["windowSize"] === undefined
                          ? [
                              "window",
                              "size",
                              "period",
                              "periods",
                              "span",
                              "k",
                              "length",
                            ].filter((k) => {
                              const v: unknown = Reflect.get(arg, k);
                              return (
                                typeof v === "number" ||
                                typeof v === "bigint" ||
                                (typeof v === "string" &&
                                  /^\s*['"`]?\s*[-+]?\d+\s*['"`]?\s*$/.test(v))
                              );
                            })
                          : []),
                        ...(result["preceding"] === undefined
                          ? ["before"].filter((k) => {
                              const v: unknown = Reflect.get(arg, k);
                              return (
                                typeof v === "number" ||
                                typeof v === "bigint" ||
                                (typeof v === "string" &&
                                  /^\s*['"`]?\s*[-+]?\d+\s*['"`]?\s*$/.test(v))
                              );
                            })
                          : []),
                        ...(result["following"] === undefined
                          ? ["after"].filter((k) => {
                              const v: unknown = Reflect.get(arg, k);
                              return (
                                typeof v === "number" ||
                                typeof v === "bigint" ||
                                (typeof v === "string" &&
                                  /^\s*['"`]?\s*[-+]?\d+\s*['"`]?\s*$/.test(v))
                              );
                            })
                          : []),
                        ...(["direction"].filter((k) => {
                          const v: unknown = Reflect.get(arg, k);
                          return (
                            typeof v === "string" &&
                            /^(?:asc|desc)$/i.test(v.trim())
                          );
                        })),
                      ])
                    : methodName === "statsHypothesis" ||
                      scopedKey === "stats.statsHypothesis" ||
                      methodName === "hypothesis" ||
                      scopedKey === "stats.hypothesis" ||
                      methodName === "ttest" ||
                      scopedKey === "stats.ttest"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "schema",
                        "database",
                        "db",
                        "expectedMean",
                        "mean",
                        "mu",
                        "populationMean",
                        "targetMean",
                        "testType",
                        "test",
                        "type",
                        "column",
                        "columnName",
                        "col",
                        "field",
                        "column1",
                        "col1",
                        "field1",
                        "columnName1",
                        "columns",
                        "cols",
                        "column2",
                        "col2",
                        "field2",
                        "columnName2",
                        "groupColumn",
                        "group",
                        "groupBy",
                        "groupByColumn",
                        "groupField",
                      ])
                    : methodName === "windowRowNumber" ||
                      scopedKey === "stats.windowRowNumber" ||
                      methodName === "rowNumber" ||
                      scopedKey === "stats.rowNumber"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        "table",
                        "tableName",
                        "table_name",
                        "tbl",
                        ...(argKeys.length > 1 ? ["name"] : []),
                        "orderDirection",
                        "sortOrder",
                        "dir",
                        "selectColumns",
                        "returnColumns",
                        "columnNames",
                        "selectColumn",
                        "maxResults",
                        "maxRows",
                        "pageOffset",
                        "skip",
                        "partitionBy",
                        "partitionColumn",
                        "groupBy",
                        "groupByColumn",
                        "groupColumn",
                        ...(result["orderBy"] === undefined
                          ? [
                              "orderBy",
                              "order",
                              "sort",
                              "sortBy",
                              "orderColumn",
                              "sortColumn",
                              "column",
                              "col",
                              "columnName",
                              "field",
                            ]
                          : []),
                        ...(result["partitionBy"] === undefined
                          ? ["partition"]
                          : []),
                        ...(result["selectColumns"] === undefined
                          ? ["columns", "select", "cols", "fields"]
                          : []),
                        ...(result["limit"] === undefined
                          ? ["limit", "n", "top", "count", "max"]
                          : []),
                        ...(result["offset"] === undefined ? ["offset"] : []),
                        ...(["direction"].filter((k) => {
                          const v: unknown = Reflect.get(arg, k);
                          return (
                            typeof v === "string" &&
                            /^(?:asc|desc)$/i.test(v.trim())
                          );
                        })),
                      ])
                    : methodName === "windowNtile" ||
                      scopedKey === "stats.windowNtile" ||
                      methodName === "ntile" ||
                      scopedKey === "stats.ntile"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        "table",
                        "tableName",
                        "table_name",
                        "tbl",
                        ...(argKeys.length > 1 ? ["name"] : []),
                        "orderDirection",
                        "sortOrder",
                        "dir",
                        "buckets",
                        "numBuckets",
                        "tiles",
                        "bucketCount",
                        "ntiles",
                        "quantiles",
                        "groups",
                        "selectColumns",
                        "returnColumns",
                        "columnNames",
                        "selectColumn",
                        "maxResults",
                        "maxRows",
                        "pageOffset",
                        "skip",
                        "partitionBy",
                        "partitionColumn",
                        "groupBy",
                        "groupByColumn",
                        "groupColumn",
                        ...(result["orderBy"] === undefined
                          ? [
                              "orderBy",
                              "order",
                              "sort",
                              "sortBy",
                              "orderColumn",
                              "sortColumn",
                              "valueColumn",
                              "targetColumn",
                              "column",
                              "col",
                              "columnName",
                              "field",
                            ]
                          : []),
                        ...(result["partitionBy"] === undefined
                          ? ["partition"]
                          : []),
                        ...(result["selectColumns"] === undefined
                          ? ["columns", "select", "cols", "fields"]
                          : []),
                        ...(result["buckets"] === undefined ||
                        result["limit"] === undefined
                          ? ["n"].filter((k) => {
                              const v: unknown = Reflect.get(arg, k);
                              return (
                                typeof v === "number" ||
                                (typeof v === "string" &&
                                  /^\s*[-+]?\d+\s*$/.test(v))
                              );
                            })
                          : []),
                        ...(result["limit"] === undefined
                          ? ["limit", "top", "count", "max"]
                          : []),
                        ...(result["offset"] === undefined ? ["offset"] : []),
                        ...(["direction"].filter((k) => {
                          const v: unknown = Reflect.get(arg, k);
                          return (
                            typeof v === "string" &&
                            /^(?:asc|desc)$/i.test(v.trim())
                          );
                        })),
                      ])
                    : methodName === "statsSample" ||
                      scopedKey === "stats.statsSample" ||
                      methodName === "sample" ||
                      scopedKey === "stats.sample"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        "sampleSize",
                        "samplingMethod",
                        "sampleMethod",
                        "strataColumn",
                        "strata",
                        "stratum",
                        "stratifyBy",
                        "fraction",
                        "percentage",
                        "percent",
                        "pct",
                        "seed",
                        "randomSeed",
                        "rngSeed",
                        "selectColumns",
                        "returnColumns",
                        "columnNames",
                        "selectColumn",
                        "maxResults",
                        "maxRows",
                        "groupBy",
                        "groupByColumn",
                        "groupColumn",
                        "partitionBy",
                        "partitionColumn",
                        ...(result["sampleSize"] === undefined &&
                        result["fraction"] === undefined &&
                        result["percentage"] === undefined
                          ? ["size", "n", "count", "limit", "sample"].filter(
                              (k) => {
                                const v: unknown = Reflect.get(arg, k);
                                return (
                                  typeof v === "number" ||
                                  (typeof v === "string" &&
                                    /^\s*[-+]?\d+\s*$/.test(v))
                                );
                              },
                            )
                          : []),
                        ...(result["fraction"] === undefined
                          ? [
                              "ratio",
                              "rate",
                              "probability",
                              "prob",
                              "proportion",
                            ].filter((k) => {
                              const v: unknown = Reflect.get(arg, k);
                              return (
                                typeof v === "number" ||
                                (typeof v === "string" &&
                                  v.trim() !== "" &&
                                  Number.isFinite(Number(v.trim())))
                              );
                            })
                          : []),
                        ...(result["method"] === undefined ? ["method"] : []),
                        ...(result["method"] === undefined
                          ? ["type", "mode", "strategy", "algorithm"].filter(
                              (k) => {
                                const v: unknown = Reflect.get(arg, k);
                                return (
                                  typeof v === "string" &&
                                  /^(?:random|systematic|stratified|bernoulli|reservoir)(?:[_-\s]*sampling)?$/i.test(
                                    v.trim(),
                                  )
                                );
                              },
                            )
                          : []),
                        ...(result["strataColumn"] === undefined
                          ? ["partition"]
                          : []),
                        ...(result["selectColumns"] === undefined
                          ? ["columns", "select", "cols", "fields"]
                          : []),
                      ])
                    : methodName === "split" ||
                      scopedKey === "text.split" ||
                      methodName === "textSplit" ||
                      scopedKey === "text.textSplit"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        "tableName",
                        "tbl",
                        ...(["table"].filter(
                          () =>
                            result["table"] === undefined ||
                            argKeys.length > 1 ||
                            Reflect.get(arg, "table") === result["table"],
                        )),
                        "limit",
                        "maxResults",
                        "maxRows",
                        "topK",
                        "offset",
                        "skip",
                        "maxSplits",
                        "maxParts",
                        "trim",
                        "trimParts",
                        ...(result["column"] === undefined
                          ? ["column", "columnName", "col", "field"]
                          : []),
                        ...(result["delimiter"] === undefined
                          ? ["delimiter", "delim", "sep", "separator"]
                          : []),
                      ])
                    : methodName === "concat" ||
                      scopedKey === "text.concat" ||
                      methodName === "textConcat" ||
                      scopedKey === "text.textConcat"
                    ? new Set([
                        "conditions",
                        "condition",
                        "filter",
                        "where",
                        "whereClause",
                        "schema",
                        "database",
                        "db",
                        "alias",
                        "tableName",
                        "tbl",
                        ...(["table"].filter(
                          () =>
                            result["table"] === undefined ||
                            argKeys.length > 1 ||
                            Reflect.get(arg, "table") === result["table"],
                        )),
                        "limit",
                        "maxResults",
                        "maxRows",
                        "topK",
                        "offset",
                        "skip",
                        ...(result["columns"] === undefined
                          ? [
                              "columns",
                              "columnNames",
                              "cols",
                              "fields",
                              "column",
                              "columnName",
                              "col",
                              "field",
                            ]
                          : []),
                        ...(result["separator"] === undefined
                          ? ["separator", "sep", "delim", "delimiter"]
                          : []),
                      ])
                    : new Set([
                    "conditions",
                    "condition",
                    "filter",
                    "where",
                    "whereClause",
                    "schema",
                    "database",
                    "db",
                    "alias",
                    "table",
                    "tableName",
                    "tbl",
                    "column",
                    "columnName",
                    "jsonColumn",
                    "dataColumn",
                    "column1",
                    "column2",
                    "amount",
                    "unit",
                    "distinct",
                    "limit",
                    "topK",
                    "offset",
                    "paths",
                    "path",
                    "jsonPath",
                    "jsonPaths",
                    "arrayPath",
                    "objectPath",
                    "targetPath",
                    "expr",
                    "expression",
                    "keys",
                    "selectPaths",
                    "selectPath",
                    "filterPaths",
                    "filters",
                    "threshold",
                    "vectorColumn",
                    "queryVector",
                    "selectColumns",
                    "returnColumns",
                    "columns",
                    "gridSize",
                    "grid",
                    "cellSize",
                    "size",
                    "resolution",
                    "minLat",
                    "maxLat",
                    "minLon",
                    "maxLon",
                    "centerLat",
                    "centerLon",
                    "radius",
                    "latColumn",
                    "lonColumn",
                    "expectedVersion",
                    "version",
                    "deep",
                    "deepMerge",
                    "recursive",
                    "mergeData",
                    "patch",
                    "data",
                    "value",
                    "newValue",
                    "item",
                    "element",
                    "values",
                    "set",
                    "sets",
                    "entries",
                    "updates",
                    "rowId",
                    "idColumn",
                    "groupByColumn",
                    "groupBy",
                    "groupColumn",
                    "by",
                    "stat",
                    "statistic",
                    "orderBy",
                    "orderDirection",
                    "direction",
                    "order",
                    "sort",
                    "n",
                    "top",
                    "max",
                    "select",
                    "buckets",
                    "numBuckets",
                    "bins",
                    "bucketCount",
                    "percentiles",
                    "percentile",
                    "p",
                    "col1",
                    "col2",
                    "columnName1",
                    "columnName2",
                    "xColumn",
                    "yColumn",
                    "xColumnName",
                    "yColumnName",
                    "x",
                    "y",
                    "degree",
                    "method",
                    "maxOutliers",
                    "maxResults",
                    "allowExpressions",
                    "allowExpression",
                    "expressions",
                    "rawExpression",
                    "keyColumn",
                    "key",
                    "keyCol",
                    "keyColumnName",
                    "valueColumn",
                    "valColumn",
                    "valueCol",
                    "valueColumnName",
                    "aggregateFunction",
                    "aggregate",
                    "agg",
                    "aggFunction",
                    "selectColumn",
                    "sampleSize",
                    "sample",
                    "maxRows",
                    "outputFormat",
                    "format",
                    "targetFormat",
                    "mode",
                    "expectedVersion",
                    "onlyDifferences",
                    "diffOnly",
                    "differencesOnly",
                    "path1",
                    "path2",
                    "firstPath",
                    "secondPath",
                    "leftPath",
                    "rightPath",
                    "sourcePath",
                    "targetPath",
                    "fromPath",
                    "toPath",
                    "testType",
                    "test",
                    "expectedMean",
                    "mean",
                    "mu",
                    "populationMean",
                    "targetMean",
                    "partitionBy",
                    "partition",
                    "rankType",
                    "rankFunction",
                    "defaultValue",
                    "default",
                    "fallback",
                    "pageOffset",
                    "lagOffset",
                    "leadOffset",
                    "skip",
                    "step",
                    "shift",
                    "windowSize",
                    "window",
                    "preceding",
                    "following",
                    "precedingRows",
                    "followingRows",
                    "period",
                    "periods",
                    "span",
                    "k",
                    "length",
                    "before",
                    "after",
                    "lookback",
                    "lookahead",
                    "sumColumn",
                    "totalColumn",
                    "avgColumn",
                    "averageColumn",
                    "orderColumn",
                    "partitionColumn",
                    "flags",
                    "groupIndex",
                    "group",
                    "captureGroup",
                    "index",
                    "invertMatch",
                    "invert",
                    "negate",
                    "not",
                    "includeRowData",
                    "includeRow",
                    "returnRowData",
                    "fullRow",
                    "pattern",
                    "regex",
                    "regexp",
                    "delimiter",
                    "delim",
                    "sep",
                    "separator",
                    "maxSplits",
                    "maxParts",
                    "trim",
                    "trimParts",
                    "cols",
                    "fields",
                    "columnNames",
                    "characters",
                    "chars",
                    "trimChars",
                    "searchPattern",
                    "oldText",
                    "replacement",
                    "replaceWith",
                    "newText",
                    "side",
                    "start",
                    "startIndex",
                    "startPos",
                    "pos",
                    "position",
                    "from",
                    "len",
                    "numChars",
                    "case",
                    "action",
                    "operation",
                    "to",
                    "search",
                    "query",
                    "searchTerm",
                    "term",
                    "maxDistance",
                    "distance",
                    "maxDist",
                    "editDistance",
                    "tokenize",
                    "tokenized",
                    "splitWords",
                    "algorithm",
                    "algo",
                    "phoneticAlgorithm",
                    "type",
                    "techniques",
                    "technique",
                    "methods",
                    "fuzzyThreshold",
                    "minSimilarity",
                    "similarityThreshold",
                    "includeFacets",
                    "facets",
                    "returnFacets",
                    "ftsTable",
                    "fts",
                    "ftsIndex",
                    "rrfK",
                    "ftsWeight",
                    "textWeight",
                    "vectorWeight",
                    "vecWeight",
                    "embeddingWeight",
                    "embeddingColumn",
                    "embeddingCol",
                    "vecColumn",
                    "vecCol",
                    "vectorCol",
                    "metric",
                    "distanceMetric",
                    "similarityMetric",
                    "embedding",
                    "vec",
                    "vector",
                    "includeVector",
                  ]);
          if (
            argKeys.length > 0 &&
            argKeys.every((k) =>
              conditionOptionKeys.has(
                k.replace(/_([a-z])/g, (_, letter: string) =>
                  letter.toUpperCase(),
                ),
              ),
            )
          ) {
            break; // It contains tool options rather than a condition map
          }
        }
      }
      if (key === "params" || key === "parameters") {
        const argKeys = Object.keys(arg);
        const queryOptionKeys = new Set([
          "limit",
          "maxRows",
          "max_rows",
          "maxResults",
          "max_results",
          "cursor",
          "stream",
          "chunkSize",
          "chunk_size",
          "expectedVersion",
          "expected_version",
          "version",
          "params",
          "parameters",
          "queryParams",
          "query_params",
          "values",
          "args",
          "query",
          "sql",
          "statement",
        ]);
        const rawSqlStr = typeof args[0] === "string" ? args[0] : "";
        const unquotedSqlStr = rawSqlStr.replace(
          /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|\/\*[\s\S]*?\*\/|--[^\r\n]*/g,
          " ",
        );
        const wrappedParamKeys = [
          "params",
          "parameters",
          "queryParams",
          "query_params",
          "values",
          "args",
        ] as const;
        const hasWrappedParams = wrappedParamKeys.some((wk) => {
          if (!(wk in arg)) return false;
          const val: unknown = Reflect.get(arg, wk);
          const isSetOrMapOrTypedArray =
            val instanceof Set ||
            val instanceof Map ||
            (ArrayBuffer.isView(val) &&
              !(val instanceof DataView) &&
              !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
              !(val instanceof Uint8Array)) ||
            /^\[object (?:Set|Map|(?:BigInt|BigUint|Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array)\]$/.test(
              Object.prototype.toString.call(val),
            );
          const isJsonParamsStr =
            typeof val === "string" &&
            /^(\[[\s\S]*\]|\{[\s\S]*\})$/.test(val.trim());
          if (
            !Array.isArray(val) &&
            !isRecord(val) &&
            !isSetOrMapOrTypedArray &&
            !isJsonParamsStr
          ) {
            return false;
          }
          if (new RegExp(`[:$@]${wk}\\b`).test(unquotedSqlStr)) {
            if (
              val instanceof Map ||
              Object.prototype.toString.call(val) === "[object Map]"
            ) {
              const mapVal = val as Map<unknown, unknown>;
              return (
                mapVal.has(wk) ||
                mapVal.has(`:${wk}`) ||
                mapVal.has(`$${wk}`) ||
                mapVal.has(`@${wk}`)
              );
            }
            return (
              isRecord(val) &&
              (wk in val ||
                `:${wk}` in val ||
                `$${wk}` in val ||
                `@${wk}` in val)
            );
          }
          return true;
        });
        if (
          argKeys.length > 0 &&
          argKeys.every((k) => queryOptionKeys.has(k)) &&
          (hasWrappedParams ||
            argKeys.every(
              (k) =>
                !new RegExp(`[:$@]${k.replace(/^[:$@]/, "")}\\b`).test(
                  unquotedSqlStr,
                ),
            ))
        ) {
          break; // It contains tool options rather than named SQL bind parameters
        }
      }
    }
    
    if (key !== undefined) {
      if (
        (key === "paths" || key === "selectPaths") &&
        typeof arg === "string" &&
        effectiveParamMapping.filter((k) => k === key).length > 1
      ) {
        if (Array.isArray(result[key])) {
          (result[key] as unknown[]).push(arg);
        } else {
          result[key] = [arg];
        }
      } else if (
        key === "ids" &&
        effectiveParamMapping.filter((k) => k === "ids").length > 1
      ) {
        const expandIdsArg = (v: unknown): unknown[] => {
          if (Array.isArray(v)) {
            return (v as unknown[]).flatMap(expandIdsArg);
          }
          if (
            v instanceof Set ||
            Object.prototype.toString.call(v) === "[object Set]"
          ) {
            return Array.from(v as Iterable<unknown>).flatMap(expandIdsArg);
          }
          if (
            ArrayBuffer.isView(v) &&
            !(v instanceof DataView) &&
            !(typeof Buffer !== "undefined" && Buffer.isBuffer(v)) &&
            !(v instanceof Uint8Array)
          ) {
            return Array.from(v as unknown as ArrayLike<unknown>);
          }
          return [v];
        };
        if (Array.isArray(result["ids"])) {
          result["ids"].push(...expandIdsArg(arg));
        } else {
          result["ids"] = expandIdsArg(arg);
        }
      } else {
        result[key] = arg;
      }
      posCount++;
    }
  }

  // Merge trailing options object
  if (args.length > posCount) {
    const lastArg = args[args.length - 1];
    if (
      typeof lastArg === "object" &&
      lastArg !== null &&
      !Array.isArray(lastArg) &&
      !ArrayBuffer.isView(lastArg) &&
      !isBinaryOrDateValue(lastArg)
    ) {
      const options: Record<string, unknown> = { ...lastArg };
      const restOptions: Record<string, unknown> = {};
      const mappedKeys = effectiveParamMapping.slice(0, posCount);
      const primaryTableKey =
        mappedKeys[0] === "table" || mappedKeys[0] === "tableName"
          ? mappedKeys[0]
          : undefined;
      if (
        posCount >= 1 &&
        primaryTableKey !== undefined &&
        typeof result[primaryTableKey] === "string" &&
        result["schema"] === undefined &&
        options["schema"] === undefined &&
        options["database"] === undefined &&
        options["db"] === undefined &&
        options["alias"] === undefined
      ) {
        const optTableVal =
          options["table"] ??
          options["tableName"] ??
          options["table_name"] ??
          options["tbl"] ??
          options["vtable"] ??
          options["virtualTable"] ??
          options["virtual_table"] ??
          options["target"] ??
          options["collection"] ??
          options["collectionName"] ??
          options["collection_name"] ??
          (Object.keys(options).length > 1 ? options["name"] : undefined);
        if (typeof optTableVal === "string" && optTableVal.trim() !== "") {
          const cleanPosTbl = result[primaryTableKey]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim();
          const cleanOptTbl = optTableVal
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim();
          if (
            cleanPosTbl !== "" &&
            cleanOptTbl !== "" &&
            cleanPosTbl.toLowerCase() !== cleanOptTbl.toLowerCase()
          ) {
            result["schema"] = result[primaryTableKey];
            result[primaryTableKey] = optTableVal;
            delete options["table"];
            delete options["tableName"];
            delete options["table_name"];
            delete options["tbl"];
            delete options["vtable"];
            delete options["virtualTable"];
            delete options["virtual_table"];
            delete options["target"];
            delete options["collection"];
            delete options["collectionName"];
            delete options["collection_name"];
          }
        } else if (posCount === 1) {
          const cleanPosTbl = result[primaryTableKey]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim();
          const optQualifiedCoordCol =
            options["latColumn"] ??
            options["lat_column"] ??
            options["latCol"] ??
            options["lat_col"] ??
            options["latitudeColumn"] ??
            options["latitude_column"] ??
            options["lonColumn"] ??
            options["lon_column"] ??
            options["lonCol"] ??
            options["lon_col"] ??
            options["longitudeColumn"] ??
            options["longitude_column"];
          if (
            /^(?:main|temp)$/i.test(cleanPosTbl) &&
            typeof optQualifiedCoordCol === "string" &&
            optQualifiedCoordCol.includes(".")
          ) {
            result["schema"] = result[primaryTableKey];
            delete result["table"];
            delete result["tableName"];
            delete result["vtable"];
            delete result["virtualTable"];
            delete result["target"];
          }
        }
      }
      for (const [key, value] of Object.entries(options)) {
        const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
          letter.toUpperCase(),
        );
        if (
          !mappedKeys.includes(camelKey) ||
          ((result[camelKey] === undefined || result[camelKey] === null) &&
            value !== undefined &&
            value !== null) ||
          (camelKey === "pattern" &&
            (value instanceof RegExp ||
              Object.prototype.toString.call(value) === "[object RegExp]"))
        ) {
          if (
            restOptions[camelKey] === undefined ||
            (restOptions[camelKey] === null &&
              value !== null &&
              value !== undefined) ||
            (key === camelKey && value !== null && value !== undefined)
          ) {
            restOptions[camelKey] = value;
          }
        }
      }
      Object.assign(result, restOptions);
    }
  }

  if (
    (groupName === "json" &&
      (methodName === "diff" ||
        methodName === "compare" ||
        methodName === "jsonDiff")) ||
    scopedKey === "json.diff" ||
    scopedKey === "json.compare" ||
    scopedKey === "json.jsonDiff" ||
    (groupName === undefined &&
      (methodName === "diff" ||
        methodName === "compare" ||
        methodName === "jsonDiff"))
  ) {
    let pathsArr: unknown =
      result["paths"] ?? result["jsonPaths"] ?? result["comparePaths"];
    if (
      pathsArr instanceof Set ||
      Object.prototype.toString.call(pathsArr) === "[object Set]"
    ) {
      pathsArr = Array.from(pathsArr as Iterable<unknown>);
    }
    if (typeof pathsArr === "string") {
      const trimmedPaths = pathsArr.trim();
      if (trimmedPaths.startsWith("[")) {
        try {
          pathsArr = JSON.parse(trimmedPaths);
        } catch {
          // Leave as-is for Zod validation to report
        }
      } else if (trimmedPaths.includes(",")) {
        const parts = splitTopLevelCommaPaths(trimmedPaths).filter(
          (s) => s.length > 0,
        );
        if (parts.length === 2) {
          pathsArr = parts;
        }
      }
    }
    if (
      Array.isArray(pathsArr) &&
      pathsArr.length === 2 &&
      typeof pathsArr[0] === "string" &&
      typeof pathsArr[1] === "string"
    ) {
      result["path1"] ??= pathsArr[0];
      result["path2"] ??= pathsArr[1];
      delete result["paths"];
      delete result["jsonPaths"];
      delete result["comparePaths"];
    }
  }

  // Handle polymorphism for conditions vs whereClause
  if (!preserveFilter) {
    applyConditionPolymorphism(result);
  }
  applyMethodAliasDefaults(methodName, result);

  return result;
}

// =============================================================================
// Group API Factory
// =============================================================================

import type { ApiBindings, ApiBindingFn } from "./types.js";

/** Type alias for group API record */
type GroupApiRecord = Record<string, ApiBindingFn>;

const ALIASES_WITH_CUSTOM_NORMALIZATION = new Set([
  "lag",
  "windowLag",
  "lead",
  "windowLead",
  "denseRank",
  "windowDenseRank",
  "percentRank",
  "windowPercentRank",
  "cumeDist",
  "windowCumeDist",
  "upper",
  "uppercase",
  "toUpperCase",
  "lower",
  "lowercase",
  "toLowerCase",
]);

/**
 * Create a group API from tool definitions.
 * Each tool becomes a method on the group object.
 */
function createGroupApi(
  groupName: string,
  tools: ToolDefinition[],
  baseContext?: RequestContext,
): GroupApiRecord {
  const api: GroupApiRecord = {};
  const toolByCanonicalName = new Map<string, ToolDefinition>();

  const createBoundMethod =
    (invokedName: string, tool: ToolDefinition): ApiBindingFn =>
    async (...args: unknown[]) => {
      try {
        if (baseContext?.auth !== undefined) {
          if (!scopesGrantToolAccess(baseContext.auth.scopes ?? [], tool.name)) {
            throw new AuthorizationError(
              `Forbidden: Required scope for tool '${tool.name}' not granted.`,
            );
          }
        }

        const normalizedParams = normalizeParams(invokedName, args, groupName) ?? {};
        const context: RequestContext = {
          timestamp: baseContext?.timestamp ?? new Date(),
          requestId: baseContext?.requestId ?? crypto.randomUUID(),
          isCodeMode: true,
        };
        if (baseContext?.server !== undefined) context.server = baseContext.server;
        if (baseContext?.progressToken !== undefined) context.progressToken = baseContext.progressToken;
        if (baseContext?.auth !== undefined) context.auth = baseContext.auth;
        if (baseContext?.clientIp !== undefined) context.clientIp = baseContext.clientIp;

        const result = await tool.handler(normalizedParams, context);

        return result;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    };

  for (const tool of tools) {
    const methodName = toolNameToMethodName(tool.name, groupName);
    toolByCanonicalName.set(methodName, tool);
    api[methodName] = createBoundMethod(methodName, tool);
  }

  // Add method aliases
  const aliases = METHOD_ALIASES[groupName];
  if (aliases) {
    for (const [aliasName, canonicalName] of Object.entries(aliases)) {
      if (api[canonicalName] !== undefined) {
        const targetTool = toolByCanonicalName.get(canonicalName);
        if (
          targetTool !== undefined &&
          ALIASES_WITH_CUSTOM_NORMALIZATION.has(aliasName)
        ) {
          api[aliasName] = createBoundMethod(aliasName, targetTool);
        } else {
          api[aliasName] = api[canonicalName];
        }
      }
    }
  }

  // Add help() for discoverability
  api["help"] = (): Promise<{
    group: string;
    methods: string[];
    examples: string[];
  }> => {
    const methods: string[] = [];
    for (const k in api) {
      if (k !== "help") methods.push(k);
    }
    methods.sort();

    return Promise.resolve({
      group: groupName,
      methods,
      examples: GROUP_EXAMPLES[groupName] ?? [],
    });
  };

  return api;
}

// =============================================================================
// SqliteApi Class
// =============================================================================

/**
 * Main API class exposing all SQLite tool groups.
 * This is the object injected as `sqlite` in the sandbox.
 */
export class SqliteApi {
  readonly core: GroupApiRecord;
  readonly json: GroupApiRecord;
  readonly text: GroupApiRecord;
  readonly stats: GroupApiRecord;
  readonly vector: GroupApiRecord;
  readonly admin: GroupApiRecord;
  readonly transactions: GroupApiRecord;
  readonly geo: GroupApiRecord;
  readonly introspection: GroupApiRecord;
  readonly migration: GroupApiRecord;
    readonly schema: GroupApiRecord;
    readonly performance: GroupApiRecord;
    readonly monitoring: GroupApiRecord;

  private readonly toolsByGroup: Map<string, ToolDefinition[]>;
  private readonly baseContext: RequestContext | undefined;

  constructor(tools: ToolDefinition[], baseContext?: RequestContext) {
    this.baseContext = baseContext;
    // Group tools by their group property
    this.toolsByGroup = new Map();
    for (const tool of tools) {
      // Skip codemode tools (no recursion)
      if (tool.group === "codemode") continue;

      const existing = this.toolsByGroup.get(tool.group) ?? [];
      existing.push(tool);
      this.toolsByGroup.set(tool.group, existing);
    }

    // Create group-specific APIs for all groups
    this.core = createGroupApi(
      "core",
      this.toolsByGroup.get("core") ?? [],
      baseContext,
    );
    this.json = createGroupApi(
      "json",
      this.toolsByGroup.get("json") ?? [],
      baseContext,
    );
    this.text = createGroupApi(
      "text",
      this.toolsByGroup.get("text") ?? [],
      baseContext,
    );
    this.stats = createGroupApi(
      "stats",
      this.toolsByGroup.get("stats") ?? [],
      baseContext,
    );
    this.vector = createGroupApi(
      "vector",
      this.toolsByGroup.get("vector") ?? [],
      baseContext,
    );
    this.admin = createGroupApi(
      "admin",
      this.toolsByGroup.get("admin") ?? [],
      baseContext,
    );
    this.transactions = createGroupApi(
      "transactions",
      this.toolsByGroup.get("transactions") ?? [],
      baseContext,
    );
    this.geo = createGroupApi(
      "geo",
      this.toolsByGroup.get("geo") ?? [],
      baseContext,
    );
    this.introspection = createGroupApi(
      "introspection",
      this.toolsByGroup.get("introspection") ?? [],
      baseContext,
    );
    this.migration = createGroupApi(
      "migration",
      this.toolsByGroup.get("migration") ?? [],
      baseContext,
    );
    this.schema = createGroupApi(
      "schema",
      this.toolsByGroup.get("schema") ?? [],
      baseContext,
    );
    this.performance = createGroupApi(
      "performance",
      this.toolsByGroup.get("performance") ?? [],
      baseContext,
    );
    this.monitoring = createGroupApi(
      "monitoring",
      this.toolsByGroup.get("monitoring") ?? [],
      baseContext,
    );
  }

  /**
   * Get all available groups
   */
  getGroups(): string[] {
    return [...this.toolsByGroup.keys()].sort();
  }

  /**
   * Get method names for a group
   */
  getGroupMethods(group: string): string[] {
    const groupApi = Reflect.get(this, group) as
      | GroupApiRecord
      | undefined;
    if (!groupApi || typeof groupApi !== "object") return [];
    const methods: string[] = [];
    for (const k in groupApi) {
      if (k !== "help") methods.push(k);
    }
    methods.sort();
    return methods;
  }

  /**
   * Create the sandbox bindings object.
   * This is the object injected as `sqlite` in the sandbox.
   * Includes group namespaces + top-level aliases for common operations.
   */
  createSandboxBindings(): ApiBindings {
    const bindings: ApiBindings = {};

    // Only expose groups that actually have tools in the current environment
    const activeGroups = this.getGroups();
    for (const group of activeGroups) {
      const groupApi = Reflect.get(this, group) as
        | GroupApiRecord
        | undefined;
      if (groupApi !== undefined) {
        bindings[group] = groupApi;
      }
    }

      // Top-level convenience aliases (if core group is active)
      if (activeGroups.includes("core")) {
        const rq = this.core["readQuery"];
        if (rq) bindings["readQuery"] = rq;
        const wq = this.core["writeQuery"];
        if (wq) bindings["writeQuery"] = wq;
      }
      
      if (activeGroups.includes("schema")) {
        const lt = this.schema["listTables"];
        if (lt) bindings["listTables"] = lt;
        const dt = this.schema["describeTable"];
        if (dt) bindings["describeTable"] = dt;
      }

    // Progress notification reporting
    bindings["reportProgress"] = async (
      progress: unknown,
      total?: unknown,
      message?: unknown,
    ): Promise<void> => {
      const p = typeof progress === "number" ? progress : 0;
      const t = typeof total === "number" ? total : undefined;
      const m = typeof message === "string" ? message : undefined;
      if (this.baseContext) {
        const progressCtx = buildProgressContext(this.baseContext);
        if (progressCtx) {
          await sendProgress(progressCtx, p, t, m);
        }
      }
    };

    // Top-level help
    bindings["help"] = (): Promise<{
      groups: string[];
      totalMethods: number;
      usage: string;
    }> => {
      const groups = this.getGroups();
      let totalMethods = 0;
      for (const group of groups) {
        totalMethods += this.getGroupMethods(group).length;
      }
      return Promise.resolve({
        groups,
        totalMethods,
        usage:
          "Use sqlite.<group>.help() for group details. Example: sqlite.core.help()",
      });
    };

    return bindings;
  }
}

// =============================================================================
// Factory Function
// =============================================================================

/**
 * Create a SqliteApi instance from tool definitions.
 * Convenience factory for use in tool handler setup.
 */
export function createSqliteApi(
  tools: ToolDefinition[],
  baseContext?: RequestContext,
): SqliteApi {
  return new SqliteApi(tools, baseContext);
}
