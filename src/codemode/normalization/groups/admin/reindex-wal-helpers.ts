import { ValidationError } from "../../../../utils/errors/index.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";

const REINDEX_TARGET_KEYS = new Set([
  "target",
  "table",
  "tableName",
  "table_name",
  "tbl",
  "index",
  "indexName",
  "index_name",
  "name",
  "collation",
]);

const SCHEMA_KEYS = new Set(["schema", "database", "db", "alias"]);

const WAL_ACTION_KEYS = new Set(["action", "operation"]);
const WAL_MODE_KEYS = new Set(["checkpointMode", "checkpoint_mode", "mode"]);

const isBlankString = (val: unknown): boolean =>
  typeof val === "string" && val.trim() === "";

const normalizeTrimmed = (val: unknown): string | undefined =>
  typeof val === "string" ? val.trim() : undefined;

const normalizeIdentifierCmp = (val: unknown): string | undefined =>
  typeof val === "string"
    ? unquoteIdentifier(val.trim()).trim()
    : undefined;

const normalizeEnumCmp = (val: unknown, upper: boolean): string | undefined => {
  if (typeof val !== "string") {
    return undefined;
  }
  const clean = val
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim();
  return upper ? clean.toUpperCase() : clean.toLowerCase();
};

const assertGroupMatch = (
  canonKey: string,
  posVal: unknown,
  trailingOpts: Record<string, unknown>,
  groupKeys: ReadonlySet<string>,
  compare: (pos: unknown, opt: unknown) => boolean,
): void => {
  if (posVal === undefined || posVal === null || isBlankString(posVal)) {
    return;
  }
  for (const [optKey, optVal] of Object.entries(trailingOpts)) {
    if (
      !groupKeys.has(optKey) ||
      optVal === undefined ||
      optVal === null ||
      isBlankString(optVal)
    ) {
      continue;
    }
    if (compare(posVal, optVal)) {
      continue;
    }
    throw new ValidationError(
      `Conflicting positional and options '${canonKey}' values: specify only one ${canonKey} or ensure they match`,
    );
  }
};

const valuesTrimEqual = (pos: unknown, opt: unknown): boolean => {
  if (Object.is(pos, opt)) {
    return true;
  }
  const p = normalizeTrimmed(pos);
  const o = normalizeTrimmed(opt);
  return p !== undefined && o !== undefined && p === o;
};

const identifiersEqual = (pos: unknown, opt: unknown): boolean => {
  if (valuesTrimEqual(pos, opt)) {
    return true;
  }
  const p = normalizeIdentifierCmp(pos);
  const o = normalizeIdentifierCmp(opt);
  return p !== undefined && o !== undefined && p === o;
};

/**
 * Reject conflicting positional arguments and trailing options keys for `sqlite.admin.reindex`.
 */
export function assertNoReindexPositionalOptionsConflict(
  args: readonly unknown[],
  effectiveParamMapping: readonly string[],
): void {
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
    if (canonKey === "target") {
      assertGroupMatch(
        "target",
        posVal,
        trailingOpts,
        REINDEX_TARGET_KEYS,
        valuesTrimEqual,
      );
      if (
        typeof posVal === "string" &&
        ["main", "temp"].includes(
          normalizeEnumCmp(posVal, false) ?? "",
        )
      ) {
        assertGroupMatch(
          "schema",
          posVal,
          trailingOpts,
          SCHEMA_KEYS,
          identifiersEqual,
        );
      }
    } else if (canonKey === "schema") {
      assertGroupMatch(
        "schema",
        posVal,
        trailingOpts,
        SCHEMA_KEYS,
        identifiersEqual,
      );
    }
  }
}

/**
 * Reject conflicting positional arguments and trailing options keys for `sqlite.admin.wal`.
 */
export function assertNoWalPositionalOptionsConflict(
  args: readonly unknown[],
  effectiveParamMapping: readonly string[],
): void {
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
    if (canonKey === "action") {
      assertGroupMatch(
        "action",
        posVal,
        trailingOpts,
        WAL_ACTION_KEYS,
        (pos, opt) => {
          if (Object.is(pos, opt)) return true;
          const p = normalizeEnumCmp(pos, false);
          const o = normalizeEnumCmp(opt, false);
          return p !== undefined && o !== undefined && p === o;
        },
      );
    } else if (canonKey === "checkpointMode") {
      assertGroupMatch(
        "checkpointMode",
        posVal,
        trailingOpts,
        WAL_MODE_KEYS,
        (pos, opt) => {
          if (Object.is(pos, opt)) return true;
          const p = normalizeEnumCmp(pos, true);
          const o = normalizeEnumCmp(opt, true);
          return p !== undefined && o !== undefined && p === o;
        },
      );
    } else if (canonKey === "schema") {
      assertGroupMatch(
        "schema",
        posVal,
        trailingOpts,
        SCHEMA_KEYS,
        identifiersEqual,
      );
    }
  }
}
