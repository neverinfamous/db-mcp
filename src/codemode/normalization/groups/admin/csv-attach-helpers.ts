import { isRecord } from "../../../../utils/type-guards.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";

const stripOuterQuotesAndTrim = (val: string): string => {
  const t = val.trim();
  const q = t.slice(0, 1);
  if (
    t.length >= 2 &&
    (q === '"' || q === "'" || q === "`") &&
    t.endsWith(q) &&
    !t.slice(1, -1).includes(q)
  ) {
    return t.slice(1, -1).trim();
  }
  return t;
};

export const unwrapCsvArgs = (rawArgs: unknown[]): unknown[] => {
  let args = rawArgs.map((a): unknown => {
    if (
      a instanceof Set ||
      Object.prototype.toString.call(a) === "[object Set]"
    ) {
      const setArr = Array.from(a as Iterable<unknown>);
      return setArr.length === 1 ? setArr[0] : a;
    }
    if (Array.isArray(a) && a.length === 1) {
      return (a as unknown[])[0];
    }
    if (
      a instanceof Map ||
      Object.prototype.toString.call(a) === "[object Map]"
    ) {
      return Object.fromEntries(a as Iterable<[PropertyKey, unknown]>);
    }
    return a;
  });
  if (args.some((a) => a !== undefined && a !== null)) {
    args = args.filter((a) => a !== undefined && a !== null);
  }
  if (
    args.length >= 2 &&
    isRecord(args[0]) &&
    !isRecord(args[args.length - 1])
  ) {
    args = [...args.slice(1), args[0]];
  }
  return args;
};

export const assertNoCsvPositionalOptionsConflict = (
  args: unknown[],
  effectiveParamMapping: readonly string[],
): void => {
  if (args.length < 2) return;
  const trailingOpts = args[args.length - 1];
  if (!isRecord(trailingOpts)) return;
  const posCount = Math.min(args.length - 1, effectiveParamMapping.length);
  for (let i = 0; i < posCount; i++) {
    const canonKey = effectiveParamMapping[i];
    const posVal = args[i];
    if (canonKey === undefined || posVal === undefined || posVal === null) {
      continue;
    }
    for (const [optKey, optVal] of Object.entries(trailingOpts)) {
      const camelOpt = optKey.replace(/_([a-z])/g, (_, l: string) =>
        l.toUpperCase(),
      );
      if (camelOpt !== canonKey || optVal === undefined || optVal === null) {
        continue;
      }
      if (Object.is(posVal, optVal)) continue;
      if (
        typeof posVal === "string" &&
        typeof optVal === "string" &&
        stripOuterQuotesAndTrim(posVal) === stripOuterQuotesAndTrim(optVal)
      ) {
        continue;
      }
      throw new ValidationError(
        `Conflicting positional and options '${canonKey}' values: specify only one ${canonKey} or ensure they match`,
      );
    }
  }
};

const ATTACH_FILEPATH_KEYS = new Set([
  "filepath",
  "filePath",
  "file_path",
  "path",
  "file",
  "targetPath",
  "target_path",
  "sourcePath",
  "source_path",
]);

const ATTACH_ALIAS_KEYS = new Set([
  "alias",
  "schema",
  "database",
  "db",
  "name",
  "target",
]);

const normalizeAttachPathCmp = (val: unknown): string | undefined => {
  if (typeof val !== "string") {
    return undefined;
  }
  if (val === "") {
    return "";
  }
  const trimmed = val.trim();
  if (trimmed === "") {
    return " ";
  }
  const unquoted = stripOuterQuotesAndTrim(trimmed);
  if (
    unquoted === "" &&
    (trimmed === '""' || trimmed === "''" || trimmed === "``")
  ) {
    return "";
  }
  if (unquoted === "") {
    return " ";
  }
  return unquoted.toLowerCase() === ":memory:" ? ":memory:" : unquoted;
};

const normalizeAttachAliasCmp = (val: unknown): string | undefined => {
  if (typeof val !== "string") {
    return undefined;
  }
  return unquoteIdentifier(stripOuterQuotesAndTrim(val).trim()).trim();
};

export const assertNoDetachPositionalOptionsConflict = (
  positionalAlias: unknown,
  options: Record<string, unknown>,
): void => {
  if (positionalAlias === undefined || positionalAlias === null) {
    return;
  }
  const posNorm = normalizeAttachAliasCmp(positionalAlias);
  if (posNorm === "") {
    return;
  }
  for (const [optKey, optVal] of Object.entries(options)) {
    if (!ATTACH_ALIAS_KEYS.has(optKey) || optVal === undefined || optVal === null) {
      continue;
    }
    const optNorm = normalizeAttachAliasCmp(optVal);
    if (optNorm === "") {
      continue;
    }
    if (
      Object.is(positionalAlias, optVal) ||
      (posNorm !== undefined && optNorm !== undefined && posNorm === optNorm)
    ) {
      continue;
    }
    throw new ValidationError(
      "Conflicting positional and options 'alias' values: specify only one alias or ensure they match",
    );
  }
};

export const assertNoAttachPositionalOptionsConflict = (
  args: unknown[],
  effectiveParamMapping: readonly string[],
): void => {
  if (args.length < 2) {
    return;
  }
  const trailingOpts = args[args.length - 1];
  if (!isRecord(trailingOpts)) {
    return;
  }
  const posCount = Math.min(args.length - 1, effectiveParamMapping.length);
  for (let i = 0; i < posCount; i++) {
    const canonKey = effectiveParamMapping[i];
    const posVal = args[i];
    if (posVal === undefined || posVal === null) {
      continue;
    }
    if (canonKey === "alias") {
      assertNoDetachPositionalOptionsConflict(posVal, trailingOpts);
      continue;
    }
    if (canonKey !== "filepath") {
      continue;
    }
    const posNorm = normalizeAttachPathCmp(posVal);
    if (posNorm === " ") {
      continue;
    }
    for (const [optKey, optVal] of Object.entries(trailingOpts)) {
      if (
        !ATTACH_FILEPATH_KEYS.has(optKey) ||
        optVal === undefined ||
        optVal === null
      ) {
        continue;
      }
      const optNorm = normalizeAttachPathCmp(optVal);
      if (optNorm === " ") {
        continue;
      }
      if (
        Object.is(posVal, optVal) ||
        (posNorm !== undefined && optNorm !== undefined && posNorm === optNorm)
      ) {
        continue;
      }
      throw new ValidationError(
        "Conflicting positional and options 'filepath' values: specify only one filepath or ensure they match",
      );
    }
  }
};

const VACUUM_DUMP_PATH_KEYS = new Set([
  "outputPath",
  "output_path",
  "targetPath",
  "target_path",
  "backupPath",
  "backup_path",
  "dumpPath",
  "dump_path",
  "sqlPath",
  "sql_path",
  "exportPath",
  "export_path",
  "filePath",
  "file_path",
  "filepath",
  "path",
  "file",
  "destination",
  "dest",
]);

const VACUUM_DUMP_SCHEMA_KEYS = new Set(["schema", "database", "db", "alias"]);

export const assertNoVacuumDumpPositionalOptionsConflict = (
  args: unknown[],
  effectiveParamMapping: readonly string[],
): void => {
  if (args.length < 2) {
    return;
  }
  const trailingOpts = args[args.length - 1];
  if (!isRecord(trailingOpts)) {
    return;
  }
  const posCount = Math.min(args.length - 1, effectiveParamMapping.length);
  for (let i = 0; i < posCount; i++) {
    const canonKey = effectiveParamMapping[i];
    const posVal = args[i];
    if (
      posVal === undefined ||
      posVal === null ||
      (typeof posVal === "string" && posVal.trim() === "")
    ) {
      continue;
    }
    if (canonKey === "outputPath") {
      const posNorm =
        typeof posVal === "string" ? stripOuterQuotesAndTrim(posVal) : undefined;
      for (const [optKey, optVal] of Object.entries(trailingOpts)) {
        if (
          !VACUUM_DUMP_PATH_KEYS.has(optKey) ||
          optVal === undefined ||
          optVal === null ||
          (typeof optVal === "string" && optVal.trim() === "")
        ) {
          continue;
        }
        const optNorm =
          typeof optVal === "string" ? stripOuterQuotesAndTrim(optVal) : undefined;
        if (
          Object.is(posVal, optVal) ||
          (posNorm !== undefined && optNorm !== undefined && posNorm === optNorm)
        ) {
          continue;
        }
        throw new ValidationError(
          "Conflicting positional and options 'outputPath' values: specify only one outputPath or ensure they match",
        );
      }
    } else if (canonKey === "schema") {
      const posTrim = typeof posVal === "string" ? posVal.trim() : undefined;
      for (const [optKey, optVal] of Object.entries(trailingOpts)) {
        if (
          !VACUUM_DUMP_SCHEMA_KEYS.has(optKey) ||
          optVal === undefined ||
          optVal === null ||
          (typeof optVal === "string" && optVal.trim() === "")
        ) {
          continue;
        }
        const optTrim = typeof optVal === "string" ? optVal.trim() : undefined;
        if (
          Object.is(posVal, optVal) ||
          (posTrim !== undefined && optTrim !== undefined && posTrim === optTrim)
        ) {
          continue;
        }
        throw new ValidationError(
          "Conflicting positional and options 'schema' values: specify only one schema or ensure they match",
        );
      }
    }
  }
};

const isBlankOrQuotedBlank = (v: unknown): boolean =>
  typeof v === "string" &&
  v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim() === "";

const preserveConflictingSnakeCaseKeys = (
  arg: Record<string, unknown>,
  canonicalKey: string,
  canonicalValue: unknown,
  normalized: Record<string, unknown>,
): void => {
  for (const [rawK, rawV] of Object.entries(arg)) {
    const rawCamel = rawK.replace(/_([a-z])/g, (_, l: string) =>
      l.toUpperCase(),
    );
    if (
      rawK !== canonicalKey &&
      rawCamel === canonicalKey &&
      rawV !== null &&
      rawV !== undefined &&
      !isBlankOrQuotedBlank(rawV) &&
      !Object.is(rawV, canonicalValue)
    ) {
      Object.defineProperty(normalized, rawK, {
        value: rawV,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
};

export const normalizeVacuumDumpObjectArg = (
  arg: Record<string, unknown>,
): Record<string, unknown> => {
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(arg)) {
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    const existing = normalized[camelKey];
    const existingIsBlank = isBlankOrQuotedBlank(existing);
    const valueIsBlank = isBlankOrQuotedBlank(value);
    const shouldAssign =
      existing === undefined ||
      ((existing === null || existingIsBlank) &&
        value !== null &&
        value !== undefined &&
        !valueIsBlank) ||
      (key === camelKey &&
        value !== null &&
        value !== undefined &&
        (!valueIsBlank || existing === null || existingIsBlank));
    if (shouldAssign) {
      if (
        key === camelKey &&
        existing !== undefined &&
        existing !== null &&
        !existingIsBlank &&
        !valueIsBlank
      ) {
        preserveConflictingSnakeCaseKeys(arg, key, value, normalized);
      }
      Object.defineProperty(normalized, camelKey, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else if (
      key !== camelKey &&
      existing !== null &&
      !existingIsBlank &&
      value !== null &&
      value !== undefined &&
      !valueIsBlank &&
      !Object.is(existing, value)
    ) {
      Object.defineProperty(normalized, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return normalized;
};
