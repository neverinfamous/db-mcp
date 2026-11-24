/**
 * Positional Sequence Classification & Unwrapping for R-Tree & Series Tools
 *
 * Isolates positional argument slot resolution for R-Tree and Series multi-arg
 * calls and multi-element Array/Set containers.
 */

import { ValidationError } from "../../../../utils/errors/index.js";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import { INVALID_ADMIN_INPUT, unwrapAdminScalarItem } from "../admin/backup-analyze-preprocess.js";
import {
  RTREE_ALL_TABLE_KEYS,
  RTREE_SERIES_ALL_SCHEMA_KEYS,
} from "./rtree-series-aliases.js";
import {
  assertRtreeOrSeriesPositionalNoConflict,
  defineSafeProp,
  isBlankStr,
  mergeRtreeOrSeriesOptionRecords,
  RTREE_CONFLICT_SPECS,
  SERIES_CONFLICT_SPECS,
  unwrapRtreeOrSeriesMultiArgItem,
} from "./rtree-series-object-helpers.js";

const isNonNumericIdentifierArg = (v: unknown): boolean => {
  if (typeof v !== "string") return false;
  const clean = v.trim().replace(/^["'`]|["'`]$/g, "").trim();
  return (
    clean !== "" &&
    !/^0[xbo]/i.test(clean) &&
    !/^-?(?:Infinity|NaN)$/i.test(clean) &&
    Number.isNaN(Number(clean))
  );
};

const isDimLike = (v: unknown, allowQuoted = true): boolean =>
  typeof v === "number" ||
  typeof v === "bigint" ||
  (typeof v === "string" &&
    (allowQuoted || !/^["'`[]/.test(v.trim())) &&
    !isNonNumericIdentifierArg(v));

const isMainOrTempToken = (v: unknown): boolean => {
  if (typeof v !== "string") return false;
  const lower = v
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim()
    .toLowerCase();
  return lower === "main" || lower === "temp";
};

const hasPopulatedKey = (
  opts: Record<string, unknown>,
  keys: readonly string[],
): boolean =>
  keys.some((k) => {
    const v = opts[k];
    if (v === undefined || v === null) return false;
    return !isBlankStr(unwrapAdminScalarItem(v));
  });

function classifyRtreeTwoStringHead(
  posArgs: readonly unknown[],
): { kind: "ok"; mapping: string[] } | { kind: "tooMany" } {
  const p0MainTemp = isMainOrTempToken(posArgs[0]);
  const p1MainTemp = isMainOrTempToken(posArgs[1]);
  if (posArgs.length >= 3 && isDimLike(posArgs[2])) {
    if (p1MainTemp && !p0MainTemp) {
      return {
        kind: "ok",
        mapping: ["tableName", "schema", "dimensions", "idColumn"],
      };
    }
    if (
      posArgs.length === 4 &&
      !p0MainTemp &&
      !p1MainTemp &&
      isMainOrTempToken(posArgs[3])
    ) {
      return {
        kind: "ok",
        mapping: ["tableName", "idColumn", "dimensions", "schema"],
      };
    }
    return {
      kind: "ok",
      mapping: ["schema", "tableName", "dimensions", "idColumn"],
    };
  }
  if (posArgs.length === 3 && isNonNumericIdentifierArg(posArgs[2])) {
    if (p0MainTemp && !p1MainTemp) {
      return { kind: "ok", mapping: ["schema", "tableName", "idColumn"] };
    }
    if (p1MainTemp && !p0MainTemp) {
      return { kind: "ok", mapping: ["tableName", "schema", "idColumn"] };
    }
    return { kind: "ok", mapping: ["tableName", "idColumn", "schema"] };
  }
  if (posArgs.length === 4 && isDimLike(posArgs[3])) {
    return p0MainTemp && !p1MainTemp
      ? { kind: "ok", mapping: ["schema", "tableName", "idColumn", "dimensions"] }
      : { kind: "ok", mapping: ["tableName", "idColumn", "schema", "dimensions"] };
  }
  if (posArgs.length === 4) {
    return { kind: "tooMany" };
  }
  if (p0MainTemp && !p1MainTemp) {
    return { kind: "ok", mapping: ["schema", "tableName"] };
  }
  if (p1MainTemp && !p0MainTemp) {
    return { kind: "ok", mapping: ["tableName", "schema"] };
  }
  return { kind: "ok", mapping: ["tableName", "idColumn", "schema"] };
}

function classifyRtreePositionalArgs(
  posArgs: readonly unknown[],
  opts: Record<string, unknown>,
): { kind: "ok"; mapping: string[] } | { kind: "tooMany" } {
  if (posArgs.length > 4) return { kind: "tooMany" };
  const hasTableKey = hasPopulatedKey(opts, RTREE_ALL_TABLE_KEYS);
  const hasSchemaKey = hasPopulatedKey(opts, RTREE_SERIES_ALL_SCHEMA_KEYS);

  if (posArgs.length === 1) {
    if (
      typeof posArgs[0] === "string" &&
      isMainOrTempToken(posArgs[0]) &&
      hasTableKey &&
      !hasSchemaKey
    ) {
      return { kind: "ok", mapping: ["schema"] };
    }
    return { kind: "ok", mapping: ["tableName"] };
  }
  if (isDimLike(posArgs[0], false) && typeof posArgs[1] === "string") {
    return {
      kind: "ok",
      mapping: ["dimensions", "tableName", "idColumn", "schema"],
    };
  }
  if (
    typeof posArgs[0] === "string" &&
    typeof posArgs[1] === "string" &&
    isNonNumericIdentifierArg(posArgs[1])
  ) {
    return classifyRtreeTwoStringHead(posArgs);
  }
  if (
    posArgs.length >= 3 &&
    typeof posArgs[0] === "string" &&
    isDimLike(posArgs[1]) &&
    typeof posArgs[2] === "string" &&
    isMainOrTempToken(posArgs[2])
  ) {
    return {
      kind: "ok",
      mapping: ["tableName", "dimensions", "schema", "idColumn"],
    };
  }
  return { kind: "ok", mapping: ["tableName", "dimensions", "idColumn", "schema"] };
}

function classifySeriesPositionalArgs(
  posArgs: readonly unknown[],
  opts: Record<string, unknown>,
): { kind: "ok"; mapping: string[] } | { kind: "tooMany" } {
  if (posArgs.length > 6) return { kind: "tooMany" };
  const hasTableKey = hasPopulatedKey(opts, RTREE_ALL_TABLE_KEYS);
  const hasSchemaKey = hasPopulatedKey(opts, RTREE_SERIES_ALL_SCHEMA_KEYS);
  const mapping: string[] = [];
  let idx = 0;

  if (
    posArgs.length >= 2 &&
    typeof posArgs[0] === "string" &&
    typeof posArgs[1] === "string" &&
    isNonNumericIdentifierArg(posArgs[0]) &&
    isNonNumericIdentifierArg(posArgs[1])
  ) {
    if (isMainOrTempToken(posArgs[1]) && !isMainOrTempToken(posArgs[0])) {
      mapping.push("tableName", "schema");
    } else {
      mapping.push("schema", "tableName");
    }
    idx = 2;
  } else if (
    typeof posArgs[0] === "string" &&
    (isNonNumericIdentifierArg(posArgs[0]) ||
      (/^["'`[]/.test(posArgs[0].trim()) && !hasTableKey))
  ) {
    mapping.push(
      posArgs.length === 1 &&
        isMainOrTempToken(posArgs[0]) &&
        hasTableKey &&
        !hasSchemaKey
        ? "schema"
        : "tableName",
    );
    idx = 1;
  } else if (
    posArgs.length >= 2 &&
    (posArgs[0] === null || posArgs[0] === undefined) &&
    !hasTableKey
  ) {
    mapping.push("tableName");
    idx = 1;
  }

  const numKeys = ["start", "stop", "step"] as const;
  let numIdx = 0;
  while (
    idx < posArgs.length &&
    numIdx < numKeys.length &&
    !isNonNumericIdentifierArg(posArgs[idx])
  ) {
    const key = numKeys[numIdx];
    if (key !== undefined) mapping.push(key);
    numIdx++;
    idx++;
  }

  const remCount = posArgs.length - idx;
  const hasSchemaSlot = mapping.includes("schema");
  if (remCount > (hasSchemaSlot ? 1 : 2)) {
    return { kind: "tooMany" };
  }
  if (remCount === 1) {
    mapping.push(!hasSchemaSlot && isMainOrTempToken(posArgs[idx]) ? "schema" : "columnName");
  } else if (remCount === 2) {
    if (isMainOrTempToken(posArgs[idx])) {
      mapping.push("schema", "columnName");
    } else {
      mapping.push("columnName", "schema");
    }
  }
  return { kind: "ok", mapping };
}

function validateEffectivePositionalRecords(
  recordsCount: number,
  effectivePos: readonly unknown[],
  merged: Record<string, unknown>,
  throwOnError: boolean,
): boolean {
  if (effectivePos.every((p) => p === undefined || p === null)) {
    if (throwOnError) {
      throw new ValidationError("Invalid nullish positional arguments");
    }
    return false;
  }
  if (recordsCount === 0) {
    return true;
  }
  for (const [k, v] of Object.entries(merged)) {
    if (v !== undefined && v !== null && isBlankStr(unwrapAdminScalarItem(v))) {
      if (throwOnError) {
        throw new ValidationError(
          `Blank '${k}' option override is not permitted when passing positional arguments`,
        );
      }
      return false;
    }
  }
  return true;
}

function buildRtreeOrSeriesOutput(
  mode: "rtree" | "series",
  effectivePos: readonly unknown[],
  merged: Record<string, unknown>,
  throwOnError: boolean,
): Record<string, unknown> | symbol {
  const classified =
    mode === "rtree"
      ? classifyRtreePositionalArgs(effectivePos, merged)
      : classifySeriesPositionalArgs(effectivePos, merged);
  if (classified.kind === "tooMany") {
    if (throwOnError) {
      throw new ValidationError(
        `Too many positional arguments for ${mode === "rtree" ? "createRtreeTable" : "createSeriesTable"}`,
      );
    }
    return INVALID_ADMIN_INPUT;
  }
  const specs = mode === "rtree" ? RTREE_CONFLICT_SPECS : SERIES_CONFLICT_SPECS;
  const out: Record<string, unknown> = {};
  for (let i = 0; i < classified.mapping.length && i < effectivePos.length; i++) {
    const canonKey = classified.mapping[i];
    if (canonKey === undefined) continue;
    const posVal = effectivePos[i];
    if (
      !assertRtreeOrSeriesPositionalNoConflict(
        merged,
        canonKey,
        posVal,
        specs,
        throwOnError,
      )
    ) {
      return INVALID_ADMIN_INPUT;
    }
    if (posVal === undefined) continue;
    const specKeys = specs[canonKey]?.keys ?? [canonKey];
    const hasOptVal = hasPopulatedKey(merged, specKeys);
    const keepNullReq =
      posVal === null &&
      (canonKey === "tableName" || canonKey === "start" || canonKey === "stop");
    if (!hasOptVal && (posVal !== null || keepNullReq)) {
      defineSafeProp(out, canonKey, posVal);
    }
  }
  for (const [k, v] of Object.entries(merged)) {
    if (!Object.hasOwn(out, k)) {
      defineSafeProp(out, k, v);
    }
  }
  return out;
}

/**
 * Unwrap and validate multi-argument or container sequences for Code Mode
 * `createRtreeTable` and `createSeriesTable`, rejecting dirty/sparse containers,
 * non-plain objects, excess positionals, and positional-vs-options conflicts.
 */
export function unwrapRtreeOrSeriesSequence(
  items: readonly unknown[],
  mode: "rtree" | "series",
  stringCamelKeys: ReadonlySet<string>,
  throwOnError: boolean,
): Record<string, unknown> | symbol {
  const records: Record<string, unknown>[] = [];
  const positionals: unknown[] = [];
  for (const raw of items) {
    const u = unwrapRtreeOrSeriesMultiArgItem(raw, stringCamelKeys);
    if (typeof u === "symbol") {
      if (throwOnError) {
        throw new ValidationError(
          `Invalid ${mode === "rtree" ? "R-Tree" : "series"} container or non-plain argument`,
        );
      }
      return u;
    }
    if (isRecord(u) && isPlainZeroArgObject(u)) {
      records.push(u);
    } else {
      positionals.push(u);
    }
  }
  const merged = mergeRtreeOrSeriesOptionRecords(
    records,
    stringCamelKeys,
    throwOnError,
  );
  if (typeof merged === "symbol") return merged;
  const effectivePos =
    records.length > 0 && positionals.every((p) => p === undefined)
      ? []
      : positionals;
  if (effectivePos.length === 0) return merged;
  if (
    !validateEffectivePositionalRecords(
      records.length,
      effectivePos,
      merged,
      throwOnError,
    )
  ) {
    return INVALID_ADMIN_INPUT;
  }
  return buildRtreeOrSeriesOutput(mode, effectivePos, merged, throwOnError);
}
