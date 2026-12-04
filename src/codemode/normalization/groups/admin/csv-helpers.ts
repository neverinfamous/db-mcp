/**
 * Code Mode Single-Arg, Container, Snake-Case & Positional-Override Helpers
 * for `admin.createCsvTable` and `admin.analyzeCsvSchema`
 */

import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
} from "../../../../adapters/sqlite/schemas/admin/admin-input-guards.js";
import {
  CSV_ALL_PATH_KEYS,
  CSV_ALL_SAMPLE_ROWS_KEYS,
  CSV_ALL_SCHEMA_KEYS,
  CSV_ALL_TABLE_KEYS,
} from "../../../../adapters/sqlite/schemas/virtual/csv-fields.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { hasExtraContainerProperties } from "../../../../utils/type-guards.js";
import {
  ANALYZE_CSV_STRING_CAMEL_KEYS,
  assertNoBlankPositionalOptions,
  assertNoCsvKeyConflict,
  CREATE_CSV_STRING_CAMEL_KEYS,
  CSV_FIELD_CONFLICT_SPECS,
  hasPopulatedCsvKey,
  isCsvBoolLiteral,
  isLikelyCsvPath,
  isMainOrTempSchemaLiteral,
  prepareCsvArgs,
  unquoteCsvOuter,
  unquoteLower,
} from "./csv-conflict-check-helpers.js";
import {
  defineProp,
  isDirtyMap,
  isMapObj,
  isPlainArgRecord,
  isSetObj,
  isSparseArray,
  mapToSafePlainObject,
} from "./integrity-optimize-shared.js";
import {
  isDirtyOrNonPlainArg,
  normalizePragmaObjectArg,
} from "./pragma-optimize-helpers.js";

const CREATE_CSV_METHODS = new Set([
  "createCsvTable",
  "createCsv",
  "csvTable",
  "admin.createCsvTable",
  "admin.createCsv",
  "admin.csvTable",
]);

const ANALYZE_CSV_METHODS = new Set([
  "analyzeCsvSchema",
  "analyzeCsv",
  "csvSchema",
  "admin.analyzeCsvSchema",
  "admin.analyzeCsv",
  "admin.csvSchema",
]);

const isSampleRowsLikeArg = (
  v: unknown,
  opts: Record<string, unknown>,
): boolean =>
  (typeof v === "number" && Number.isInteger(v) && v >= 1) ||
  (typeof v === "bigint" && v >= 1n) ||
  (typeof v === "string" &&
    /^[+]?\d+$/.test(unquoteLower(v)) &&
    Number(unquoteLower(v)) >= 1) ||
  hasPopulatedCsvKey(opts, CSV_ALL_SAMPLE_ROWS_KEYS);

const assignAnalyzeRestPositionals = (
  rest: readonly unknown[],
  opts: Record<string, unknown>,
  out: Record<string, unknown>,
): void => {
  const assigned = new Set<string>(["filePath"]);
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    const hasLaterSampleRows =
      !assigned.has("sampleRows") &&
      (hasPopulatedCsvKey(opts, CSV_ALL_SAMPLE_ROWS_KEYS) ||
        rest.slice(i + 1).some((nextArg) => isSampleRowsLikeArg(nextArg, opts)));
    const isOne =
      arg === 1 ||
      arg === 1n ||
      (typeof arg === "string" && unquoteLower(arg) === "1");
    const isBoolHeader =
      typeof arg === "boolean" ||
      arg === 0 ||
      arg === 0n ||
      (typeof arg === "string" &&
        ["true", "false", "0", "yes", "no", "on", "off"].includes(
          unquoteLower(arg),
        )) ||
      (isOne && (assigned.has("sampleRows") || hasLaterSampleRows));

    let target: string | undefined;
    if (isBoolHeader && !assigned.has("header")) {
      target = "header";
    } else if (
      (typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" &&
          unquoteLower(arg) !== "" &&
          /^-?\d+$/.test(unquoteLower(arg)))) &&
      !assigned.has("sampleRows")
    ) {
      target = "sampleRows";
    } else if (typeof arg === "string" && !assigned.has("delimiter")) {
      target = "delimiter";
    } else {
      target = ["header", "sampleRows", "delimiter"].find(
        (k) => !assigned.has(k),
      );
    }
    if (target === undefined) {
      throw new ValidationError(
        "Too many positional arguments for analyzeCsvSchema",
      );
    }
    assigned.add(target);
    assertNoCsvKeyConflict(opts, target, arg);
    if (!hasPopulatedCsvKey(opts, CSV_FIELD_CONFLICT_SPECS[target]?.keys ?? [])) {
      defineProp(out, target, arg);
    }
  }
};

const assignCreateHeadPositionals = (
  positionals: readonly unknown[],
  opts: Record<string, unknown>,
): { mapping: string[]; startIdx: number } => {
  const [p0, p1, p2] = positionals;
  if (positionals.length === 1) {
    if (isLikelyCsvPath(p0)) {
      return { mapping: ["filePath"], startIdx: 1 };
    }
    if (
      isMainOrTempSchemaLiteral(p0) &&
      hasPopulatedCsvKey(opts, CSV_ALL_TABLE_KEYS) &&
      hasPopulatedCsvKey(opts, CSV_ALL_PATH_KEYS) &&
      !hasPopulatedCsvKey(opts, CSV_ALL_SCHEMA_KEYS)
    ) {
      return { mapping: ["schema"], startIdx: 1 };
    }
    return { mapping: ["tableName"], startIdx: 1 };
  }
  if (
    positionals.length === 2 &&
    typeof p0 === "string" &&
    !isLikelyCsvPath(p0) &&
    typeof p1 === "string" &&
    !isLikelyCsvPath(p1) &&
    hasPopulatedCsvKey(opts, CSV_ALL_PATH_KEYS) &&
    !hasPopulatedCsvKey(opts, CSV_ALL_SCHEMA_KEYS) &&
    !hasPopulatedCsvKey(opts, CSV_ALL_TABLE_KEYS)
  ) {
    return { mapping: ["schema", "tableName"], startIdx: 2 };
  }
  if (
    positionals.length >= 3 &&
    typeof p0 === "string" &&
    !isLikelyCsvPath(p0) &&
    typeof p1 === "string" &&
    !isLikelyCsvPath(p1) &&
    isLikelyCsvPath(p2)
  ) {
    const tableThenSchema =
      isMainOrTempSchemaLiteral(p1) && !isMainOrTempSchemaLiteral(p0);
    return {
      mapping: tableThenSchema
        ? ["tableName", "schema", "filePath"]
        : ["schema", "tableName", "filePath"],
      startIdx: 3,
    };
  }
  if (
    positionals.length >= 3 &&
    isMainOrTempSchemaLiteral(p0) &&
    isLikelyCsvPath(p1) &&
    typeof p2 === "string" &&
    !isLikelyCsvPath(p2) &&
    !isMainOrTempSchemaLiteral(p2) &&
    p2.length > 1 &&
    p2 !== "\\t" &&
    !isCsvBoolLiteral(p2)
  ) {
    return { mapping: ["schema", "filePath", "tableName"], startIdx: 3 };
  }
  if (isLikelyCsvPath(p0) && !isLikelyCsvPath(p1)) {
    return { mapping: ["filePath", "tableName"], startIdx: 2 };
  }
  return { mapping: ["tableName", "filePath"], startIdx: 2 };
};

const isCreatePositionalDelimiter = (
  arg: unknown,
  restIndex: number,
  nextArg: unknown,
  mapping: readonly string[],
  startIdx: number,
): boolean => {
  if (typeof arg !== "string") {
    return false;
  }
  const unquoted = unquoteCsvOuter(arg);
  const isQuotedSingle =
    unquoted !== arg.trim() &&
    (unquoted === "\\t" ||
      (unquoted.length === 1 && !/^[a-zA-Z0-9_]$/.test(unquoted)));
  return (
    (arg.length === 1 && !/^\d$/.test(arg)) ||
    arg === "\\t" ||
    arg === "" ||
    isQuotedSingle ||
    /^[^a-zA-Z0-9_"'`[\].]+$/.test(arg) ||
    (restIndex === startIdx + 1 &&
      mapping[startIdx] === "header" &&
      typeof nextArg === "string")
  );
};

const unwrapSingleCsvContainerElement = (
  elem: unknown,
  rawContainer: unknown,
  stringCamelKeys: ReadonlySet<string>,
  mapScalar: (val: unknown) => Record<string, unknown>,
): unknown => {
  if (
    elem === undefined ||
    elem === null ||
    typeof elem === "symbol" ||
    typeof elem === "function"
  ) {
    return rawContainer;
  }
  if (typeof elem !== "object") {
    return mapScalar(elem);
  }
  if (isMapObj(elem)) {
    if (isDirtyMap(elem)) {
      return rawContainer;
    }
    const plain = mapToSafePlainObject(elem);
    return isPlainArgRecord(plain)
      ? normalizePragmaObjectArg(plain, stringCamelKeys)
      : rawContainer;
  }
  if (isPlainArgRecord(elem)) {
    return normalizePragmaObjectArg(elem, stringCamelKeys);
  }
  return rawContainer;
};

const normalizeCsvSingleArgShared = (
  arg: unknown,
  stringCamelKeys: ReadonlySet<string>,
  mapScalar: (val: unknown) => Record<string, unknown>,
  mapMulti: (items: readonly unknown[]) => Record<string, unknown>,
): unknown => {
  if (arg === undefined) {
    return undefined;
  }
  if (arg === null || typeof arg === "symbol" || typeof arg === "function") {
    return arg;
  }
  if (typeof arg !== "object") {
    return mapScalar(arg);
  }
  if (hasDirtyAdminValue(arg, new WeakSet(), true, true)) {
    return arg;
  }
  if (Array.isArray(arg)) {
    if (
      hasExtraContainerProperties(arg, true) ||
      isSparseArray(arg) ||
      hasForbiddenAdminOwnKeys(arg)
    ) {
      return arg;
    }
    if (arg.length === 0) {
      return {};
    }
    if (arg.length === 1) {
      return unwrapSingleCsvContainerElement(
        arg[0],
        arg,
        stringCamelKeys,
        mapScalar,
      );
    }
    return mapMulti(arg);
  }
  if (isSetObj(arg)) {
    if (hasExtraContainerProperties(arg, false) || hasForbiddenAdminOwnKeys(arg)) {
      return arg;
    }
    const items = Array.from(arg);
    if (items.length === 0) {
      return {};
    }
    if (items.length === 1) {
      return unwrapSingleCsvContainerElement(
        items[0],
        arg,
        stringCamelKeys,
        mapScalar,
      );
    }
    return mapMulti(items);
  }
  if (isMapObj(arg)) {
    if (isDirtyMap(arg)) {
      return arg;
    }
    const plain = mapToSafePlainObject(arg);
    return isPlainArgRecord(plain)
      ? normalizePragmaObjectArg(plain, stringCamelKeys)
      : arg;
  }
  if (isDirtyOrNonPlainArg(arg) || !isPlainArgRecord(arg)) {
    return arg;
  }
  return normalizePragmaObjectArg(arg, stringCamelKeys);
};

/** True when targeting Code Mode `admin.createCsvTable` or its aliases (never sibling groups). */
export function isAdminCreateCsvMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  if (groupName !== undefined && groupName !== "admin") {
    return false;
  }
  if (scopedKey !== undefined && !scopedKey.startsWith("admin.")) {
    return false;
  }
  return (
    CREATE_CSV_METHODS.has(methodName) ||
    (scopedKey !== undefined && CREATE_CSV_METHODS.has(scopedKey))
  );
}

/** True when targeting Code Mode `admin.analyzeCsvSchema` or its aliases (never sibling groups). */
export function isAdminAnalyzeCsvMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  if (groupName !== undefined && groupName !== "admin") {
    return false;
  }
  if (scopedKey !== undefined && !scopedKey.startsWith("admin.")) {
    return false;
  }
  return (
    ANALYZE_CSV_METHODS.has(methodName) ||
    (scopedKey !== undefined && ANALYZE_CSV_METHODS.has(scopedKey))
  );
}

/** Normalize single-argument Code Mode `admin.createCsvTable` inputs cleanly without dropping conflicts. */
export function normalizeAdminCreateCsvSingleArg(arg: unknown): unknown {
  return normalizeCsvSingleArgShared(
    arg,
    CREATE_CSV_STRING_CAMEL_KEYS,
    (val) => (isLikelyCsvPath(val) ? { filePath: val } : { tableName: val }),
    normalizeAdminCreateCsvArgs,
  );
}

/** Normalize single-argument Code Mode `admin.analyzeCsvSchema` inputs cleanly without dropping conflicts. */
export function normalizeAdminAnalyzeCsvSingleArg(arg: unknown): unknown {
  return normalizeCsvSingleArgShared(
    arg,
    ANALYZE_CSV_STRING_CAMEL_KEYS,
    (val) => ({ filePath: val }),
    normalizeAdminAnalyzeCsvArgs,
  );
}

/** Normalize multi-argument Code Mode `admin.analyzeCsvSchema` positional and options arguments. */
export function normalizeAdminAnalyzeCsvArgs(
  args: readonly unknown[],
): Record<string, unknown> {
  const { opts, positionals } = prepareCsvArgs(
    args,
    ANALYZE_CSV_STRING_CAMEL_KEYS,
  );
  if (positionals.length > 4) {
    throw new ValidationError(
      "Too many positional arguments for analyzeCsvSchema",
    );
  }
  const out: Record<string, unknown> = { ...opts };
  if (positionals.length === 0) {
    return out;
  }
  assertNoBlankPositionalOptions(opts);
  assertNoCsvKeyConflict(opts, "filePath", positionals[0]);
  if (!hasPopulatedCsvKey(opts, CSV_ALL_PATH_KEYS)) {
    defineProp(out, "filePath", positionals[0]);
  }
  assignAnalyzeRestPositionals(positionals.slice(1), opts, out);
  return out;
}

/** Normalize multi-argument Code Mode `admin.createCsvTable` positional and options arguments. */
export function normalizeAdminCreateCsvArgs(
  args: readonly unknown[],
): Record<string, unknown> {
  const { opts, positionals } = prepareCsvArgs(
    args,
    CREATE_CSV_STRING_CAMEL_KEYS,
  );
  if (positionals.length > 5) {
    throw new ValidationError(
      "Too many positional arguments for createCsvTable",
    );
  }
  const out: Record<string, unknown> = { ...opts };
  if (positionals.length === 0) {
    return out;
  }
  assertNoBlankPositionalOptions(opts);
  const { mapping, startIdx } = assignCreateHeadPositionals(positionals, opts);
  for (let i = startIdx; i < positionals.length; i++) {
    const arg = positionals[i];
    let target: string | undefined;
    if (isCsvBoolLiteral(arg) && !mapping.includes("header")) {
      target = "header";
    } else if (
      !mapping.includes("delimiter") &&
      isCreatePositionalDelimiter(arg, i, positionals[i + 1], mapping, startIdx)
    ) {
      target = "delimiter";
    } else if (
      typeof arg === "string" &&
      arg.length > 1 &&
      arg !== "\\t" &&
      !mapping.includes("schema")
    ) {
      target = "schema";
    } else {
      target = ["header", "delimiter", "schema"].find(
        (k) => !mapping.includes(k),
      );
    }
    if (target === undefined) {
      throw new ValidationError(
        "Too many positional arguments for createCsvTable",
      );
    }
    mapping.push(target);
  }
  for (let i = 0; i < mapping.length; i++) {
    const key = mapping[i];
    if (key === undefined) {
      continue;
    }
    assertNoCsvKeyConflict(opts, key, positionals[i]);
    if (!hasPopulatedCsvKey(opts, CSV_FIELD_CONFLICT_SPECS[key]?.keys ?? [])) {
      defineProp(out, key, positionals[i]);
    }
  }
  return out;
}
