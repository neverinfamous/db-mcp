/**
 * Preprocessing & Hardened Container/Alias Normalization for Attach/Detach Tools
 *
 * Isolates container unwrapping, prototype-safe record cloning, quote/whitespace
 * normalization, and alias resolution for `sqlite_attach_database` and
 * `sqlite_detach_database`, paired with pure `.strict()` MCP registration
 * schemas in `./backup.ts`.
 */

import { z } from "zod";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  hasDirtyAdminValue,
  isDisallowedAdminPrimitive,
} from "./admin-input-guards.js";
import {
  copySafePlainRecord,
  extractSafeMapRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isNonBlankAdminVal,
  isSetValue,
  isUnknownArray,
  stripNullAliasFields,
  unwrapAdminPathQuotes,
  unwrapScalarFieldOrRejectObject,
} from "./backup-analyze-preprocess.js";

export const ATTACH_PATH_ALIASES = [
  "filePath",
  "file_path",
  "path",
  "file",
  "targetPath",
  "target_path",
  "sourcePath",
  "source_path",
] as const;

export const ATTACH_SCHEMA_ALIASES = [
  "schema",
  "database",
  "db",
  "name",
  "target",
] as const;

const ATTACH_ALIAS_MAP: Record<string, string> = {
  ...Object.fromEntries(ATTACH_PATH_ALIASES.map((k) => [k, "filepath"])),
  ...Object.fromEntries(ATTACH_SCHEMA_ALIASES.map((k) => [k, "alias"])),
};

const DETACH_ALIAS_MAP: Record<string, string> = Object.fromEntries(
  ATTACH_SCHEMA_ALIASES.map((k) => [k, "alias"]),
);

const normalizeAliasCandidate = (raw: string): string =>
  unquoteIdentifier(String(unwrapAdminPathQuotes(raw)).trim()).trim();

const isAttachPathLike = (s: string): boolean => {
  const u = String(unwrapAdminPathQuotes(s));
  return (
    s.trim() === "" ||
    u === "" ||
    u.toLowerCase() === ":memory:" ||
    /[\\/.:]/.test(s)
  );
};

const hasResolvedAliasKey = (obj: Record<string, unknown>): boolean =>
  ["alias", ...ATTACH_SCHEMA_ALIASES].some((k) => isNonBlankAdminVal(obj[k]));

const isSafeScalarOrContainer = (val: unknown): boolean =>
  typeof val !== "object" ||
  val === null ||
  isUnknownArray(val) ||
  isSetValue(val);

const preprocessAttachPathField = (rawVal: unknown): unknown => {
  const val = unwrapScalarFieldOrRejectObject(rawVal, false);
  if (val === INVALID_ADMIN_INPUT) {
    return INVALID_ADMIN_INPUT;
  }
  if (typeof val === "object" && val !== null) {
    return INVALID_ADMIN_INPUT;
  }
  if (typeof val === "string") {
    if (val === "") {
      return "";
    }
    const trimmed = val.trim();
    if (trimmed === "") {
      return " ";
    }
    const unquoted = String(unwrapAdminPathQuotes(trimmed));
    if (
      unquoted === "" &&
      (trimmed === '""' || trimmed === "''" || trimmed === "``")
    ) {
      return "";
    }
    if (unquoted === "") {
      return " ";
    }
    if (unquoted.toLowerCase() === ":memory:") {
      return ":memory:";
    }
    return unquoted;
  }
  return val;
};

export const attachPathFieldSchema = buildValidatedPreprocessSchema(
  preprocessAttachPathField,
  INVALID_ADMIN_INPUT,
  z
    .string()
    .max(1024, "Path exceeds maximum allowed length of 1024 characters")
    .refine(
      (s) => s === "" || s.trim().length > 0,
      "Database filepath cannot be whitespace-only (use '' for an unnamed temporary database or ':memory:' for in-memory)",
    )
    .transform((s) => s.trim()),
  "Invalid filepath: expected a string",
);

const preprocessAttachedAliasField = (rawVal: unknown): unknown => {
  const val = unwrapScalarFieldOrRejectObject(rawVal, false);
  if (val === INVALID_ADMIN_INPUT) {
    return INVALID_ADMIN_INPUT;
  }
  if (typeof val === "object" && val !== null) {
    return INVALID_ADMIN_INPUT;
  }
  return typeof val === "string" ? normalizeAliasCandidate(val) : val;
};

export const attachedAliasFieldSchema = buildValidatedPreprocessSchema(
  preprocessAttachedAliasField,
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .max(64, "Alias exceeds maximum allowed length of 64 characters")
    .regex(
      /^[a-zA-Z_]\w*$/,
      "Alias must start with a letter or underscore and contain only alphanumeric characters",
    ),
  "Invalid alias: expected a non-empty string",
);

const normalizeQuotedEmptyAlias = (
  val: Record<string, unknown>,
): Record<string, unknown> => {
  const copy: Record<string, unknown> = { ...val };
  if (
    typeof copy["alias"] === "string" &&
    !isNonBlankAdminVal(copy["alias"]) &&
    ATTACH_SCHEMA_ALIASES.some((k) => isNonBlankAdminVal(copy[k]))
  ) {
    copy["alias"] = "";
  }
  const fp = copy["filepath"];
  if (
    typeof fp === "string" &&
    fp.length > 0 &&
    String(unwrapAdminPathQuotes(fp)).length === 0 &&
    !['""', "''", "``"].includes(fp.trim()) &&
    ATTACH_PATH_ALIASES.some((k) => {
      const aliasVal = copy[k];
      return (
        typeof aliasVal === "string" &&
        (aliasVal === "" ||
          String(unwrapAdminPathQuotes(aliasVal)).length > 0 ||
          ['""', "''", "``"].includes(aliasVal.trim()))
      );
    })
  ) {
    Reflect.deleteProperty(copy, "filepath");
  }
  return copy;
};

const extractCleanContainerItems = (
  rawVal: unknown,
): unknown[] | symbol | undefined => {
  if (!isUnknownArray(rawVal) && !isSetValue(rawVal)) {
    return undefined;
  }
  if (hasExtraContainerProperties(rawVal, isUnknownArray(rawVal))) {
    return INVALID_ADMIN_INPUT;
  }
  const rawList = isUnknownArray(rawVal) ? rawVal : Array.from(rawVal);
  return rawList.some((x) => x !== null && x !== undefined)
    ? rawList.filter((x) => x !== null && x !== undefined)
    : rawList;
};

const resolveTwoStringTuple = (
  first: string,
  second: string,
  safeThird: Record<string, unknown> | undefined,
  isAttach: boolean,
): Record<string, unknown> => {
  const c0 = normalizeAliasCandidate(first);
  if (isAttach) {
    if (/^[a-zA-Z_]\w*$/.test(c0) && isAttachPathLike(second)) {
      return { alias: first, filepath: second, ...(safeThird ?? {}) };
    }
    return { filepath: first, alias: second, ...(safeThird ?? {}) };
  }
  const c1 = normalizeAliasCandidate(second);
  const chosen =
    !/^[a-zA-Z_]\w*$/.test(c0) && /^[a-zA-Z_]\w*$/.test(c1) ? second : first;
  return { alias: chosen, ...(safeThird ?? {}) };
};

const unwrapAttachDetachContainer = (
  rawVal: unknown,
  isAttach: boolean,
): unknown => {
  if (isMapValue(rawVal)) {
    if (hasExtraContainerProperties(rawVal, false)) {
      return INVALID_ADMIN_INPUT;
    }
    return extractSafeMapRecord(rawVal);
  }
  const listVal = extractCleanContainerItems(rawVal);
  if (typeof listVal === "symbol") {
    return listVal;
  }
  if (listVal === undefined) {
    if (!isPlainZeroArgObject(rawVal)) {
      return INVALID_ADMIN_INPUT;
    }
    return copySafePlainRecord(rawVal);
  }
  if (listVal.length === 0) {
    return {};
  }
  if (listVal.length === 1) {
    const first = listVal[0];
    if (isPlainZeroArgObject(first)) {
      return copySafePlainRecord(first);
    }
    if (!isSafeScalarOrContainer(first)) {
      return INVALID_ADMIN_INPUT;
    }
    return isAttach ? { filepath: first } : { alias: first };
  }
  if (listVal.length !== 2 && listVal.length !== 3) {
    return INVALID_ADMIN_INPUT;
  }
  let safeThird: Record<string, unknown> | undefined;
  if (listVal.length === 3) {
    if (
      typeof listVal[0] !== "string" ||
      typeof listVal[1] !== "string" ||
      !isPlainZeroArgObject(listVal[2])
    ) {
      return INVALID_ADMIN_INPUT;
    }
    const clonedThird = copySafePlainRecord(listVal[2]);
    if (typeof clonedThird === "symbol") {
      return clonedThird;
    }
    safeThird = clonedThird;
  }
  const [first, second] = listVal;
  if (typeof first === "string" && typeof second === "string") {
    return resolveTwoStringTuple(first, second, safeThird, isAttach);
  }
  if (isPlainZeroArgObject(first)) {
    const safeFirst = copySafePlainRecord(first);
    if (typeof safeFirst === "symbol") {
      return safeFirst;
    }
    if (!isSafeScalarOrContainer(second)) {
      return INVALID_ADMIN_INPUT;
    }
    const hasAlias = hasResolvedAliasKey(safeFirst);
    if (isAttach) {
      return hasAlias
        ? { ...safeFirst, filepath: second }
        : { ...safeFirst, alias: second };
    }
    return {
      ...safeFirst,
      ...(typeof second === "string" && !hasAlias ? { alias: second } : {}),
    };
  }
  if (isPlainZeroArgObject(second)) {
    const safeSecond = copySafePlainRecord(second);
    if (typeof safeSecond === "symbol") {
      return safeSecond;
    }
    if (!isSafeScalarOrContainer(first)) {
      return INVALID_ADMIN_INPUT;
    }
    if (isAttach) {
      if (typeof first === "string") {
        const c0 = normalizeAliasCandidate(first);
        if (/^[a-zA-Z_]\w*$/.test(c0) && !hasResolvedAliasKey(safeSecond)) {
          return { alias: first, ...safeSecond };
        }
      }
      return { filepath: first, ...safeSecond };
    }
    return { alias: first, ...safeSecond };
  }
  if (!isSafeScalarOrContainer(first) || !isSafeScalarOrContainer(second)) {
    return INVALID_ADMIN_INPUT;
  }
  return isAttach ? { filepath: first, alias: second } : { alias: first };
};

/** Collapse equivalent Code Mode container/quoted/case-normalized aliases onto canonical keys. */
const deduplicateCodeModeAttachAliases = (
  val: unknown,
  includeFilepath: boolean,
): unknown => {
  if (!isRecord(val)) {
    return val;
  }
  if (includeFilepath && val["filepath"] !== undefined) {
    const canonPath = preprocessAttachPathField(val["filepath"]);
    if (
      typeof canonPath === "string" &&
      (canonPath === "" || canonPath.trim() !== "")
    ) {
      for (const k of ATTACH_PATH_ALIASES) {
        if (!(k in val)) {
          continue;
        }
        const aliasPath = preprocessAttachPathField(val[k]);
        if (
          typeof aliasPath === "string" &&
          (canonPath === ""
            ? aliasPath === ""
            : aliasPath.trim() !== "" &&
              aliasPath.trim() === canonPath.trim())
        ) {
          Reflect.deleteProperty(val, k);
        }
      }
    }
  }
  if (val["alias"] !== undefined) {
    const canonAlias = preprocessAttachedAliasField(val["alias"]);
    if (typeof canonAlias === "string" && canonAlias.trim() !== "") {
      for (const k of ATTACH_SCHEMA_ALIASES) {
        if (!(k in val)) {
          continue;
        }
        const aliasVal = preprocessAttachedAliasField(val[k]);
        if (
          typeof aliasVal === "string" &&
          aliasVal.trim() === canonAlias.trim()
        ) {
          Reflect.deleteProperty(val, k);
        }
      }
    }
  }
  return val;
};

/** Normalize containers, nullish fields, quotes, and aliases for `sqlite_attach_database`. */
export const preprocessAttachDatabaseInput = (rawVal: unknown): unknown => {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === null || rawVal === undefined || typeof rawVal !== "object") {
    return rawVal;
  }
  if (hasDirtyAdminValue(rawVal, new WeakSet(), true)) {
    return INVALID_ADMIN_INPUT;
  }
  const candidate = unwrapAttachDetachContainer(rawVal, true);
  if (!isRecord(candidate)) {
    return candidate;
  }
  const resolved = stripNullAliasFields(
    resolveAliasesMoved(normalizeQuotedEmptyAlias(candidate), ATTACH_ALIAS_MAP),
    [...ATTACH_PATH_ALIASES],
    "filepath",
  );
  return deduplicateCodeModeAttachAliases(
    stripNullAliasFields(resolved, [...ATTACH_SCHEMA_ALIASES], "alias"),
    true,
  );
};

/** Normalize containers, nullish fields, quotes, and aliases for `sqlite_detach_database`. */
export const preprocessDetachDatabaseInput = (rawVal: unknown): unknown => {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === null || rawVal === undefined || typeof rawVal !== "object") {
    return rawVal;
  }
  if (hasDirtyAdminValue(rawVal, new WeakSet(), true)) {
    return INVALID_ADMIN_INPUT;
  }
  const candidate = unwrapAttachDetachContainer(rawVal, false);
  if (!isRecord(candidate)) {
    return candidate;
  }
  const resolved = stripNullAliasFields(
    resolveAliasesMoved(normalizeQuotedEmptyAlias(candidate), DETACH_ALIAS_MAP),
    [...ATTACH_SCHEMA_ALIASES],
    "alias",
  );
  if (!isRecord(resolved)) {
    return resolved;
  }
  const copy: Record<string, unknown> = { ...resolved };
  for (const k of ["filepath", ...ATTACH_PATH_ALIASES]) {
    if (
      copy["alias"] !== undefined ||
      copy[k] === null ||
      copy[k] === undefined
    ) {
      Reflect.deleteProperty(copy, k);
    }
  }
  return deduplicateCodeModeAttachAliases(copy, false);
};
