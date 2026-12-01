/**
 * db-mcp - Single-Argument Normalization: Admin, Introspection, and Performance
 *
 * Extracted from normalizeArgs single-arg branch (L1048–1464).
 */

import { isMapLikeValue, isSetLikeValue, isUnknownArray } from "../primitives.js";

const BOOL_WORDS_ALL = new Set(["true", "false", "1", "0", "yes", "no", "on", "off"]);
const BOOL_WORDS_01 = new Set(["true", "false", "1", "0"]);
const BOOL_WORDS_TF = new Set(["true", "false"]);
const BOOL_WORDS_YN = new Set(["true", "false", "yes", "no", "on", "off"]);

function isNonArrayObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function isObjectOrArray(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null;
}

function cleanSingleQuotedLower(v: unknown): string {
  return typeof v === "string"
    ? v.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase()
    : "";
}

function cleanIdentLower(v: unknown): string {
  return typeof v === "string"
    ? v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase()
    : "";
}

function isMainOrTemp(v: unknown): boolean {
  const cleaned = cleanIdentLower(v);
  return cleaned === "main" || cleaned === "temp";
}

function isIntStringOrNum(v: unknown): boolean {
  if (typeof v === "number" || typeof v === "bigint") return true;
  return (
    typeof v === "string" &&
    v.trim() !== "" &&
    /^-?\d+$/.test(v.trim().replace(/^["'`]|["'`]$/g, "").trim())
  );
}

function isBoolLikeItem(v: unknown): boolean {
  return (
    typeof v === "boolean" ||
    v === 1 ||
    v === 0 ||
    v === 1n ||
    v === 0n ||
    (typeof v === "string" && BOOL_WORDS_ALL.has(cleanSingleQuotedLower(v)))
  );
}

function isBoolOr01(v: unknown): boolean {
  return (
    typeof v === "boolean" ||
    typeof v === "number" ||
    typeof v === "bigint" ||
    BOOL_WORDS_01.has(cleanIdentLower(v))
  );
}

function normalizeRestoreArgs(arr: unknown[]): Record<string, unknown> | undefined {
  if (arr.length === 1) {
    return isNonArrayObject(arr[0]) ? arr[0] : { sourcePath: arr[0] };
  }
  if (arr.length >= 2) {
    if (isBoolLikeItem(arr[0]) && typeof arr[1] === "string") {
      return { allowTriggers: arr[0], sourcePath: arr[1] };
    }
    if (isNonArrayObject(arr[1])) {
      return { sourcePath: arr[0], ...arr[1] };
    }
    return { sourcePath: arr[0], allowTriggers: arr[1] };
  }
  return undefined;
}

function normalizeVacuumArgs(arg: unknown): Record<string, unknown> | undefined {
  if (isUnknownArray(arg)) {
    if (arg.length === 0) return {};
    if (arg.length === 1) {
      if (isNonArrayObject(arg[0])) return arg[0];
      return typeof arg[0] === "number" || typeof arg[0] === "bigint" || isBoolLikeItem(arg[0])
        ? { analyze: arg[0] }
        : { schema: arg[0] };
    }
    const second = isObjectOrArray(arg[1]) ? arg[1] : undefined;
    if (typeof arg[0] === "number" || typeof arg[0] === "bigint" || isBoolLikeItem(arg[0])) {
      return { analyze: arg[0], ...(second ?? { schema: arg[1] }) };
    }
    return { schema: arg[0], ...(second ?? { analyze: arg[1] }) };
  }
  if (typeof arg === "number" || typeof arg === "bigint" || isBoolLikeItem(arg)) {
    return { analyze: arg };
  }
  return undefined;
}

function normalizeAdminIndexOrTriggerArgs(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
  isAdminScopeAllowed: boolean,
): Record<string, unknown> | undefined {
  if (
    methodName === "listTriggers" ||
    methodName === "triggers" ||
    scopedKey === "schema.listTriggers" ||
    scopedKey === "schema.triggers" ||
    scopedKey === "core.listTriggers"
  ) {
    if (isBoolLikeItem(arg)) return { excludeSystemTriggers: arg };
    if (isMainOrTemp(arg)) return { schema: arg };
  }
  const isIndexStatsOrList =
    (isAdminScopeAllowed &&
      (methodName === "indexStats" || scopedKey === "admin.indexStats")) ||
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
    scopedKey === "core.listIndexes";
  if (isIndexStatsOrList) {
    if (typeof arg === "boolean" || arg === 1 || arg === 0 || arg === 1n || arg === 0n) {
      return { excludeSystemIndexes: arg };
    }
    if (typeof arg === "string" && BOOL_WORDS_ALL.has(cleanSingleQuotedLower(arg))) {
      const lower = cleanSingleQuotedLower(arg);
      return {
        excludeSystemIndexes:
          lower === "true" || lower === "1" || lower === "yes" || lower === "on",
      };
    }
    if (isMainOrTemp(arg)) return { schema: arg };
  }
  return undefined;
}

function normalizeAdminMaintenanceArgs(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
): Record<string, unknown> | undefined {
  if (
    methodName === "integrityCheck" ||
    methodName === "check" ||
    scopedKey === "admin.integrityCheck" ||
    scopedKey === "admin.check"
  ) {
    if (isIntStringOrNum(arg)) return { maxErrors: arg };
    if (isMainOrTemp(arg)) return { schema: arg };
  }
  if (methodName === "optimize" || scopedKey === "admin.optimize") {
    if (
      typeof arg === "boolean" ||
      arg === 1 ||
      arg === 0 ||
      arg === 1n ||
      arg === 0n ||
      (typeof arg === "string" && BOOL_WORDS_01.has(cleanSingleQuotedLower(arg)))
    ) {
      return { reindex: arg };
    }
    if (isMainOrTemp(arg)) return { schema: arg };
  }
  if (methodName === "dbstat" || scopedKey === "admin.dbstat") {
    if (
      typeof arg === "boolean" ||
      (typeof arg === "string" && BOOL_WORDS_TF.has(cleanSingleQuotedLower(arg)))
    ) {
      return { summarize: arg };
    }
    if (isIntStringOrNum(arg)) return { limit: arg };
    if (isMainOrTemp(arg)) return { schema: arg };
  }
  if (
    (methodName === "pragmaOptimize" || scopedKey === "admin.pragmaOptimize") &&
    typeof arg === "string" &&
    arg.trim() !== "" &&
    !/^-?\d+(?:\.\d+)?$/.test(arg.trim()) &&
    !/^0[xbo]/i.test(arg.trim())
  ) {
    return { schema: arg };
  }
  return undefined;
}

function normalizeRiskArgs(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
): Record<string, unknown> | undefined {
  if (
    (methodName === "storageAnalysis" ||
      methodName === "storage" ||
      scopedKey === "introspection.storageAnalysis" ||
      scopedKey === "introspection.storage") &&
    (typeof arg === "boolean" || BOOL_WORDS_TF.has(cleanIdentLower(arg)))
  ) {
    return { includeTableDetails: arg };
  }
  const isRiskMethod =
    methodName === "detectSchemaRisks" ||
    methodName === "schemaRisks" ||
    (methodName === "risks" && groupName === "performance") ||
    methodName === "detectBloatRisk" ||
    methodName === "bloatRisk" ||
    methodName === "bloat" ||
    methodName === "detectBloat" ||
    scopedKey === "performance.detectSchemaRisks" ||
    scopedKey === "performance.schemaRisks" ||
    scopedKey === "performance.risks" ||
    scopedKey === "performance.detectBloatRisk" ||
    scopedKey === "performance.bloatRisk" ||
    scopedKey === "performance.bloat" ||
    scopedKey === "performance.detectBloat";
  if (
    isRiskMethod &&
    (typeof arg === "boolean" || BOOL_WORDS_YN.has(cleanIdentLower(arg)))
  ) {
    return { includeZeroRisk: arg };
  }
  return undefined;
}

function normalizeIntrospectionArgs(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
): Record<string, unknown> | undefined {
  if (
    methodName === "schemaSnapshot" ||
    methodName === "snapshot" ||
    scopedKey === "introspection.schemaSnapshot" ||
    scopedKey === "introspection.snapshot"
  ) {
    if (isBoolOr01(arg)) return { compact: arg };
    if (cleanIdentLower(arg) === "main") return { schema: arg };
  }
  if (
    methodName === "dependencyGraph" ||
    methodName === "deps" ||
    scopedKey === "introspection.dependencyGraph" ||
    scopedKey === "introspection.deps"
  ) {
    if (isBoolOr01(arg)) return { includeRowCounts: arg };
    if (cleanIdentLower(arg) === "main") return { schema: arg };
  }
  if (
    methodName === "topologicalSort" ||
    methodName === "toposort" ||
    scopedKey === "introspection.topologicalSort" ||
    scopedKey === "introspection.toposort"
  ) {
    if (isBoolOr01(arg)) return { excludeSystemTables: arg };
    if (cleanIdentLower(arg) === "main") return { schema: arg };
  }
  if (
    methodName === "constraintAnalysis" ||
    (methodName === "constraints" && groupName !== "schema" && groupName !== "core") ||
    scopedKey === "introspection.constraintAnalysis" ||
    scopedKey === "introspection.constraints"
  ) {
    if (isBoolOr01(arg)) return { excludeSystemTables: arg };
    if (Array.isArray(arg)) return { checks: arg };
    if (cleanIdentLower(arg) === "main") return { schema: arg };
  }
  return normalizeRiskArgs(arg, methodName, scopedKey, groupName);
}

function normalizeQueryPlanOrAuditArgs(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
): Record<string, unknown> | undefined {
  if (
    (methodName === "queryPlan" ||
      methodName === "plan" ||
      methodName === "explain" ||
      scopedKey === "introspection.queryPlan" ||
      scopedKey === "introspection.plan" ||
      scopedKey === "introspection.explain") &&
    isUnknownArray(arg)
  ) {
    if (arg.length === 0) return { sql: "" };
    if (arg.length === 1) {
      return isNonArrayObject(arg[0]) ? arg[0] : { sql: arg[0] };
    }
    const second = arg[1];
    const isBindCollection =
      Array.isArray(second) ||
      isSetLikeValue(second) ||
      isMapLikeValue(second) ||
      (typeof second === "object" &&
        second !== null &&
        !(second instanceof Date) &&
        Object.prototype.toString.call(second) !== "[object Date]" &&
        !ArrayBuffer.isView(second));
    return {
      sql: arg[0],
      parameters: arg.length === 2 && isBindCollection ? second : arg.slice(1),
    };
  }
  if (
    methodName === "indexAudit" ||
    methodName === "audit" ||
    scopedKey === "introspection.indexAudit" ||
    scopedKey === "introspection.audit" ||
    scopedKey === "introspection.indexes"
  ) {
    if (isBoolLikeItem(arg)) return { excludeSystemTables: arg };
    if (isUnknownArray(arg)) {
      if (arg.length === 0) return {};
      if (
        arg.length === 1 &&
        typeof arg[0] === "string" &&
        !/^\s*(?:\/\*[^*]*(?:\*(?!\/)[^*]*)*\*\/\s*|--[^\r\n]*(?:\r?\n|$)\s*|;\s*)*(?:EXPLAIN(?:\s+QUERY\s+PLAN)?\s+)?(?:SELECT|WITH|UPDATE|DELETE|INSERT|REPLACE|VALUES)\b/i.test(
          arg[0],
        )
      ) {
        return (
          normalizeSingleArgAdminIntrospection(arg[0], methodName, scopedKey, groupName) ?? {
            table: arg[0],
          }
        );
      }
      return { recommendComposite: true, queriesToAnalyze: arg };
    }
    if (isMainOrTemp(arg)) return { schema: arg };
  }
  return undefined;
}

export function normalizeSingleArgAdminIntrospection(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
): Record<string, unknown> | undefined {
  const isAdminScopeAllowed =
    (groupName === undefined || groupName === "admin") &&
    (scopedKey === undefined || scopedKey.startsWith("admin."));
  if (
    isAdminScopeAllowed &&
    (methodName === "restore" ||
      methodName === "load" ||
      methodName === "restoreBackup" ||
      scopedKey === "admin.restore" ||
      scopedKey === "admin.load" ||
      scopedKey === "admin.restoreBackup") &&
    isUnknownArray(arg)
  ) {
    const restoreRes = normalizeRestoreArgs(arg);
    if (restoreRes !== undefined) return restoreRes;
  }
  if (isAdminScopeAllowed && (methodName === "vacuum" || scopedKey === "admin.vacuum")) {
    const vacuumRes = normalizeVacuumArgs(arg);
    if (vacuumRes !== undefined) return vacuumRes;
  }
  const indexRes = normalizeAdminIndexOrTriggerArgs(
    arg,
    methodName,
    scopedKey,
    isAdminScopeAllowed,
  );
  if (indexRes !== undefined) return indexRes;
  if (isAdminScopeAllowed) {
    const maintRes = normalizeAdminMaintenanceArgs(arg, methodName, scopedKey);
    if (maintRes !== undefined) return maintRes;
  }
  return (
    normalizeIntrospectionArgs(arg, methodName, scopedKey, groupName) ??
    normalizeQueryPlanOrAuditArgs(arg, methodName, scopedKey, groupName)
  );
}
