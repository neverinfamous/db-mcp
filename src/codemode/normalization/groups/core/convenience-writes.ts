import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";

const TRUNCATE_BOOL_STRINGS = [
  "true",
  "false",
  "1",
  "0",
  "yes",
  "no",
  "on",
  "off",
];

const cleanTruncateTokenLower = (s: string): string =>
  s
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim()
    .toLowerCase();

const isTruncateBoolArg = (v: unknown): boolean =>
  typeof v === "boolean" ||
  v === 1 ||
  v === 0 ||
  v === 1n ||
  v === 0n ||
  (typeof v === "string" &&
    TRUNCATE_BOOL_STRINGS.includes(cleanTruncateTokenLower(v)));

const resolveTruncateMapping = (
  args: readonly unknown[],
  effectiveParamMapping: string[],
): string[] => {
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
    return ["schema"];
  }
  if (isTruncateBoolArg(args[0]) && typeof args[1] === "string") {
    if (typeof args[2] === "string") {
      const secondLower = cleanTruncateTokenLower(args[1]);
      const thirdLower = cleanTruncateTokenLower(args[2]);
      if (
        (secondLower === "main" || secondLower === "temp") &&
        !["main", "temp"].includes(thirdLower)
      ) {
        return ["restartIdentity", "schema", "table"];
      }
    }
    return ["restartIdentity", "table", "schema"];
  }
  if (
    typeof args[0] === "string" &&
    isTruncateBoolArg(args[1]) &&
    typeof args[2] === "string"
  ) {
    const firstLower = cleanTruncateTokenLower(args[0]);
    const thirdLower = cleanTruncateTokenLower(args[2]);
    if (
      (firstLower === "main" || firstLower === "temp") &&
      !["main", "temp"].includes(thirdLower)
    ) {
      return ["schema", "restartIdentity", "table"];
    }
    return effectiveParamMapping;
  }
  if (typeof args[0] === "string" && typeof args[1] === "string") {
    const firstLower = cleanTruncateTokenLower(args[0]);
    const secondLower = cleanTruncateTokenLower(args[1]);
    if (
      (firstLower === "main" || firstLower === "temp") &&
      ![...TRUNCATE_BOOL_STRINGS, "main", "temp"].includes(secondLower)
    ) {
      return ["schema", "table", "restartIdentity"];
    }
    if (!TRUNCATE_BOOL_STRINGS.includes(secondLower)) {
      return ["table", "schema", "restartIdentity"];
    }
  }
  return effectiveParamMapping;
};

export function normalizeCoreTruncate(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (methodName === "truncate" || scopedKey === "core.truncate") {
    effectiveParamMapping = resolveTruncateMapping(args, effectiveParamMapping);
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

const stripQuotedTokenLower = (s: string): string =>
  s
    .trim()
    .replace(/^([`"'])(.*)\1$/, "$2")
    .trim()
    .toLowerCase();

const isJsonRowsStr = (v: unknown): boolean => {
  if (typeof v !== "string") return false;
  const t = v.trim();
  return (
    (t.startsWith("[") && t.endsWith("]")) ||
    (t.startsWith("{") && t.endsWith("}"))
  );
};

const isJsonRecordStr = (v: unknown): boolean => {
  if (typeof v !== "string") return false;
  const t = v.trim();
  return t.startsWith("{") && t.endsWith("}");
};

const isRowsArg = (v: unknown): boolean =>
  Array.isArray(v) ||
  isRecord(v) ||
  v instanceof Set ||
  Object.prototype.toString.call(v) === "[object Set]" ||
  v instanceof Map ||
  Object.prototype.toString.call(v) === "[object Map]" ||
  isJsonRowsStr(v);

const resolveLeadingSchemaPrefix = (
  args: readonly unknown[],
  hasThirdTargetArg: boolean,
): { hasLeadingSchema: boolean; prefix: string[] } => {
  if (
    !hasThirdTargetArg ||
    typeof args[0] !== "string" ||
    typeof args[1] !== "string"
  ) {
    return { hasLeadingSchema: false, prefix: ["table"] };
  }
  const s0 = stripQuotedTokenLower(args[0]);
  const s1 = stripQuotedTokenLower(args[1]);
  const isSwappedSchema =
    ["main", "temp"].includes(s1) && !["main", "temp"].includes(s0);
  return {
    hasLeadingSchema: true,
    prefix: isSwappedSchema ? ["table", "schema"] : ["schema", "table"],
  };
};

const resolveBatchInsertMapping = (
  args: readonly unknown[],
  effectiveParamMapping: string[],
): string[] => {
  const hasThirdTargetArg =
    args.length >= 3 && !isJsonRowsStr(args[1]) && isRowsArg(args[2]);
  const { hasLeadingSchema, prefix } = resolveLeadingSchemaPrefix(
    args,
    hasThirdTargetArg,
  );
  const thirdArg = hasLeadingSchema ? args[3] : args[2];
  if (
    typeof thirdArg === "string" &&
    /^(?:ABORT|FAIL|IGNORE|REPLACE|ROLLBACK)$/i.test(
      thirdArg
        .trim()
        .replace(/^([`"'])(.*)\1$/, "$2")
        .trim(),
    )
  ) {
    return [...prefix, "rows", "onConflict", "returning"];
  }
  if (hasLeadingSchema) {
    return [...prefix, "rows", "returning", "onConflict"];
  }
  return effectiveParamMapping;
};

const isUpsertBoolArg = (v: unknown): boolean => {
  if (typeof v === "boolean") return true;
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  const clean = stripQuotedTokenLower(trimmed);
  if (clean === "true" || clean === "false") return true;
  return (
    trimmed === "*" ||
    (trimmed.endsWith(".*") && !/["'`\]]\s*$/.test(trimmed))
  );
};

const resolveUpsertMapping = (
  args: readonly unknown[],
  effectiveParamMapping: string[],
): string[] => {
  const isNumOrBigInt = (v: unknown): boolean =>
    typeof v === "number" || typeof v === "bigint";
  const hasThirdTargetArg =
    args.length >= 3 &&
    !isJsonRecordStr(args[1]) &&
    (isRecord(args[2]) ||
      args[2] instanceof Map ||
      Object.prototype.toString.call(args[2]) === "[object Map]" ||
      isJsonRecordStr(args[2]));
  const { hasLeadingSchema, prefix } = resolveLeadingSchemaPrefix(
    args,
    hasThirdTargetArg,
  );
  const a2 = hasLeadingSchema ? args[3] : args[2];
  const a3 = hasLeadingSchema ? args[4] : args[3];
  const a4 = hasLeadingSchema ? args[5] : args[4];
  if (isUpsertBoolArg(a2)) {
    return [...prefix, "data", "returning", "expectedVersion"];
  }
  if (isNumOrBigInt(a2)) {
    return [...prefix, "data", "expectedVersion", "returning"];
  }
  if (isUpsertBoolArg(a3)) {
    return [...prefix, "data", "conflictColumns", "returning", "expectedVersion"];
  }
  if (isNumOrBigInt(a3)) {
    return [...prefix, "data", "conflictColumns", "expectedVersion", "returning"];
  }
  if (isNumOrBigInt(a4)) {
    return [
      ...prefix,
      "data",
      "conflictColumns",
      "updateColumns",
      "expectedVersion",
      "returning",
    ];
  }
  if (hasLeadingSchema) {
    return [
      ...prefix,
      "data",
      "conflictColumns",
      "updateColumns",
      "returning",
      "expectedVersion",
    ];
  }
  return effectiveParamMapping;
};

export function normalizeCoreBatchInsertAndUpsert(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (methodName === "batchInsert" || scopedKey === "core.batchInsert") {
    effectiveParamMapping = resolveBatchInsertMapping(
      args,
      effectiveParamMapping,
    );
  } else if (methodName === "upsert" || scopedKey === "core.upsert") {
    effectiveParamMapping = resolveUpsertMapping(args, effectiveParamMapping);
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
