import type { PositionalNormalizationState } from "../../types.js";
import { isBinaryOrDateValue, isSetLikeValue } from "../../primitives.js";
import { isRecord } from "../../../../utils/type-guards.js";

const stripOuterQuotes = (s: string): string =>
  s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();

const isTimingStr = (v: unknown): boolean =>
  typeof v === "string" && /^(BEFORE|AFTER|INSTEAD[\s_-]+OF)$/i.test(stripOuterQuotes(v));

const isEventStr = (v: unknown): boolean =>
  typeof v === "string" && /^(INSERT|UPDATE|DELETE)$/i.test(stripOuterQuotes(v));

const BOOL_WORDS_TRIGGER = new Set(["true", "false", "1", "0", "yes", "no", "on", "off"]);

const isBoolLikeTrigger = (v: unknown): boolean =>
  typeof v === "boolean" || v === 1 || v === 0 || v === 1n || v === 0n ||
  (typeof v === "string" && BOOL_WORDS_TRIGGER.has(stripOuterQuotes(v).toLowerCase()));

const isWhenLikeStr = (s: string): boolean =>
  /[=<>!]|\b(?:NEW|OLD)\s*\.|\b(?:WHEN|IS|IN|LIKE|GLOB|BETWEEN|AND|OR|NOT)\b/i.test(s.trim());

interface TriggerTrailingFlags {
  hasSchemaKey: boolean;
  hasTriggerKey: boolean;
  hasTableKey: boolean;
  hasEventKey: boolean;
  hasBodyKey: boolean;
}

function getTriggerTrailingFlags(opts: Record<string, unknown> | undefined): TriggerTrailingFlags {
  if (opts === undefined) {
    return {
      hasSchemaKey: false,
      hasTriggerKey: false,
      hasTableKey: false,
      hasEventKey: false,
      hasBodyKey: false,
    };
  }
  return {
    hasSchemaKey: "schema" in opts || "database" in opts || "db" in opts || "alias" in opts,
    hasTriggerKey: "name" in opts || "triggerName" in opts || "trigger_name" in opts || "trigger" in opts,
    hasTableKey: "table" in opts || "tableName" in opts || "table_name" in opts || "tbl" in opts,
    hasEventKey: "event" in opts,
    hasBodyKey: "body" in opts || "sql" in opts || "statement" in opts || "statements" in opts,
  };
}

function getTriggerTwoKeyPrefix(flags: TriggerTrailingFlags, secondIsSchema: boolean): string[] {
  if (!flags.hasSchemaKey && flags.hasTriggerKey && !flags.hasTableKey) {
    return secondIsSchema ? ["table", "schema"] : ["schema", "table"];
  }
  if (!flags.hasSchemaKey && !flags.hasTriggerKey && flags.hasTableKey) {
    return secondIsSchema ? ["name", "schema"] : ["schema", "name"];
  }
  return ["name", "table"];
}

function resolveTriggerBaseMapping(
  posArgs: unknown[],
  trailingOpts: Record<string, unknown> | undefined,
  flags: TriggerTrailingFlags,
): string[] {
  const firstClean = typeof posArgs[0] === "string" ? stripOuterQuotes(posArgs[0]).toLowerCase() : "";
  const secondClean = typeof posArgs[1] === "string" ? stripOuterQuotes(posArgs[1]).toLowerCase() : "";
  const isSecondBuiltInSchema =
    (secondClean === "main" || secondClean === "temp") &&
    firstClean !== "main" &&
    firstClean !== "temp";

  if (trailingOpts !== undefined && posArgs.length === 1) {
    if (
      typeof posArgs[0] === "string" &&
      !flags.hasSchemaKey &&
      ((flags.hasTriggerKey && flags.hasTableKey) || firstClean === "main" || firstClean === "temp")
    ) {
      return ["schema"];
    }
    return typeof posArgs[0] === "string" && flags.hasTriggerKey && !flags.hasTableKey
      ? ["table"]
      : ["name"];
  }
  if (trailingOpts !== undefined && posArgs.length === 2) {
    if (typeof posArgs[0] === "string" && typeof posArgs[1] === "string" && !flags.hasSchemaKey && flags.hasTriggerKey && !flags.hasTableKey) {
      return isSecondBuiltInSchema ? ["table", "schema"] : ["schema", "table"];
    }
    if (
      typeof posArgs[0] === "string" &&
      typeof posArgs[1] === "string" &&
      !flags.hasSchemaKey &&
      !flags.hasTriggerKey &&
      (flags.hasTableKey ||
        ((firstClean === "main" || firstClean === "temp") && secondClean !== "main" && secondClean !== "temp") ||
        isSecondBuiltInSchema)
    ) {
      return isSecondBuiltInSchema ? ["name", "schema"] : ["schema", "name"];
    }
    return ["name", "table"];
  }
  if (trailingOpts !== undefined && (posArgs.length === 3 || posArgs.length === 4)) {
    const twoKeyPrefix = getTriggerTwoKeyPrefix(flags, isSecondBuiltInSchema);
    if (posArgs.length === 3) {
      if (
        typeof posArgs[0] === "string" && typeof posArgs[1] === "string" && typeof posArgs[2] === "string" &&
        !flags.hasSchemaKey && !flags.hasTableKey && flags.hasEventKey &&
        !isTimingStr(posArgs[2]) && !isEventStr(posArgs[2])
      ) {
        return isSecondBuiltInSchema ? ["name", "schema", "table"] : ["schema", "name", "table"];
      }
      return isTimingStr(posArgs[2]) && flags.hasEventKey
        ? [...twoKeyPrefix, "timing"]
        : [...twoKeyPrefix, "event"];
    }
    if (!flags.hasSchemaKey && isTimingStr(posArgs[3]) && flags.hasEventKey) {
      return isSecondBuiltInSchema
        ? ["name", "schema", "table", "timing"]
        : ["schema", "name", "table", "timing"];
    }
    if (!flags.hasSchemaKey && isEventStr(posArgs[3]) && !isTimingStr(posArgs[2]) && flags.hasBodyKey) {
      return isSecondBuiltInSchema
        ? ["name", "schema", "table", "event"]
        : ["schema", "name", "table", "event"];
    }
    return isTimingStr(posArgs[2]) && isEventStr(posArgs[3])
      ? [...twoKeyPrefix, "timing", "event"]
      : [...twoKeyPrefix, "event", "body"];
  }
  return resolveTriggerFullBaseMapping(posArgs, trailingOpts, flags, firstClean, isSecondBuiltInSchema);
}

function resolveTriggerFullBaseMapping(
  posArgs: unknown[],
  trailingOpts: Record<string, unknown> | undefined,
  flags: TriggerTrailingFlags,
  firstClean: string,
  isSecondBuiltInSchema: boolean,
): string[] {
  const isSchemaFirst =
    posArgs.length >= 5 &&
    firstClean !== "" &&
    !isTimingStr(posArgs[0]) &&
    !isEventStr(posArgs[0]) &&
    !isBoolLikeTrigger(posArgs[0]) &&
    ((isEventStr(posArgs[3]) && typeof posArgs[2] === "string" && !isTimingStr(posArgs[2]) && !isEventStr(posArgs[2])) ||
      ((posArgs.length >= 6 || (trailingOpts !== undefined && flags.hasBodyKey)) &&
        isTimingStr(posArgs[3]) &&
        isEventStr(posArgs[4])));
  const isSwappedNameSchema = isSchemaFirst && isSecondBuiltInSchema;
  const isTimingThird = !isSchemaFirst && posArgs.length >= 5 && isTimingStr(posArgs[2]);
  const isSchemaFirstTimingFourth =
    isSchemaFirst &&
    (posArgs.length >= 6 || (trailingOpts !== undefined && flags.hasBodyKey)) &&
    isTimingStr(posArgs[3]);
  if (isSchemaFirstTimingFourth) {
    return isSwappedNameSchema
      ? ["name", "schema", "table", "timing", "event", "body"]
      : ["schema", "name", "table", "timing", "event", "body"];
  }
  if (isSchemaFirst) {
    return isSwappedNameSchema
      ? ["name", "schema", "table", "event", "body"]
      : ["schema", "name", "table", "event", "body"];
  }
  return isTimingThird
    ? ["name", "table", "timing", "event", "body"]
    : ["name", "table", "event", "body"];
}

function assignTriggerExtraArg(
  dynamicMapping: string[],
  posArgs: unknown[],
  idx: number,
  isUpdateEvent: boolean,
): void {
  const arg = posArgs[idx];
  const boolKeys = ["ifNotExists", "temporary", "forEachRow"];
  const restKeys = ["timing", "whenClause", "ifNotExists", "temporary", "schema", "forEachRow", "columns"];
  const cleanStr = typeof arg === "string" ? stripOuterQuotes(arg).toLowerCase() : "";
  const hasLaterWhenLikeStr = posArgs.slice(idx + 1).some((later) => typeof later === "string" && isWhenLikeStr(later));

  if (isBoolLikeTrigger(arg)) {
    const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
    if (nextBool !== undefined) dynamicMapping.push(nextBool);
    return;
  }
  if ((Array.isArray(arg) || isSetLikeValue(arg)) && !dynamicMapping.includes("columns")) {
    dynamicMapping.push("columns");
    return;
  }
  if (typeof arg === "string" && !dynamicMapping.includes("timing") && isTimingStr(arg)) {
    dynamicMapping.push("timing");
    return;
  }
  if (typeof arg === "string" && (cleanStr === "main" || cleanStr === "temp") && !dynamicMapping.includes("schema")) {
    dynamicMapping.push("schema");
    return;
  }
  if (
    typeof arg === "string" &&
    isUpdateEvent &&
    !dynamicMapping.includes("columns") &&
    !isWhenLikeStr(arg) &&
    ((arg.trim().startsWith("[") && arg.trim().endsWith("]")) || arg.includes(",") || hasLaterWhenLikeStr)
  ) {
    dynamicMapping.push("columns");
    return;
  }
  if (typeof arg === "string" && !dynamicMapping.includes("whenClause")) {
    dynamicMapping.push("whenClause");
    return;
  }
  if (typeof arg === "string" && !dynamicMapping.includes("schema")) {
    dynamicMapping.push("schema");
    return;
  }
  if ((arg === undefined || arg === null) && hasLaterWhenLikeStr && !dynamicMapping.includes("columns")) {
    dynamicMapping.push("columns");
    return;
  }
  const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
  if (fallback !== undefined) dynamicMapping.push(fallback);
}

function resolveCreateTriggerMapping(args: unknown[]): string[] {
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
  const flags = getTriggerTrailingFlags(trailingOpts);
  const baseTriggerMapping = resolveTriggerBaseMapping(posArgs, trailingOpts, flags);
  if (posArgs.length <= baseTriggerMapping.length) {
    return baseTriggerMapping;
  }
  const dynamicMapping = [...baseTriggerMapping];
  const eventIdx = baseTriggerMapping.indexOf("event");
  const rawEvent =
    eventIdx >= 0 && typeof posArgs[eventIdx] === "string"
      ? stripOuterQuotes(posArgs[eventIdx]).toUpperCase()
      : typeof trailingOpts?.["event"] === "string"
        ? stripOuterQuotes(trailingOpts["event"]).toUpperCase()
        : "";
  const isUpdateEvent = rawEvent === "UPDATE";
  for (let i = baseTriggerMapping.length; i < posArgs.length; i++) {
    assignTriggerExtraArg(dynamicMapping, posArgs, i, isUpdateEvent);
  }
  return dynamicMapping;
}

const VALID_ALTER_OPS = new Set([
  "add_column", "add", "add_col", "addcolumn",
  "rename_table", "rename", "rename_tbl", "renametable",
  "rename_column", "rename_col", "renamecolumn",
  "drop_column", "drop", "drop_col", "dropcolumn",
]);

const normalizeAlterOp = (v: unknown): string =>
  typeof v === "string"
    ? v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase().replace(/[\s-]+/g, "_")
    : "";

function resolveAlterTableMapping(
  args: unknown[],
  currentMapping: string[],
): string[] {
  const opAt0 = normalizeAlterOp(args[0]);
  const opAt1 = normalizeAlterOp(args[1]);
  const opAt2 = normalizeAlterOp(args[2]);
  const isOpFirst = !VALID_ALTER_OPS.has(opAt1) && !VALID_ALTER_OPS.has(opAt2) && VALID_ALTER_OPS.has(opAt0);
  const hasTrailingOpObj =
    args.length === 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    !VALID_ALTER_OPS.has(opAt1) &&
    isRecord(args[2]) &&
    !Array.isArray(args[2]) &&
    !ArrayBuffer.isView(args[2]) &&
    !isBinaryOrDateValue(args[2]) &&
    ("operation" in args[2] || "op" in args[2] || "action" in args[2]);
  const isSchemaAndTable = !isOpFirst && !VALID_ALTER_OPS.has(opAt1) && VALID_ALTER_OPS.has(opAt2);
  const rawOp = isOpFirst ? opAt0 : isSchemaAndTable ? opAt2 : opAt1;
  const cleanFirst = typeof args[0] === "string" ? stripOuterQuotes(args[0]).toLowerCase() : "";
  const cleanSecond = typeof args[1] === "string" ? stripOuterQuotes(args[1]).toLowerCase() : "";
  const isSwappedTableSchema =
    (isSchemaAndTable || hasTrailingOpObj) &&
    (cleanSecond === "main" || cleanSecond === "temp") &&
    cleanFirst !== "main" &&
    cleanFirst !== "temp";

  if (hasTrailingOpObj) {
    return isSwappedTableSchema ? ["table", "schema"] : ["schema", "table"];
  }
  const prefix = isOpFirst
    ? ["operation", "table"]
    : isSchemaAndTable
      ? isSwappedTableSchema
        ? ["table", "schema", "operation"]
        : ["schema", "table", "operation"]
      : ["table", "operation"];
  const trailingSchema = isSchemaAndTable ? [] : ["schema"];
  const opArgsStart = isSchemaAndTable ? 3 : 2;

  if (rawOp === "add_column" || rawOp === "add" || rawOp === "add_col" || rawOp === "addcolumn") {
    const fourthArg = args[opArgsStart + 2];
    const fifthArg = args[opArgsStart + 3];
    const cleanFourth =
      typeof fourthArg === "string"
        ? fourthArg.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase()
        : "";
    const isFourthBool =
      typeof fourthArg === "boolean" ||
      cleanFourth === "true" ||
      cleanFourth === "false" ||
      (fifthArg !== undefined &&
        (fourthArg === 1 || fourthArg === 0 || fourthArg === 1n || fourthArg === 0n ||
          ["1", "0", "yes", "no", "on", "off"].includes(cleanFourth)));
    return fourthArg !== undefined && !isFourthBool
      ? [...prefix, "column", "type", "defaultValue", ...trailingSchema]
      : [...prefix, "column", "type", "nullable", "defaultValue", ...trailingSchema];
  }
  if (rawOp === "rename_table" || rawOp === "rename" || rawOp === "rename_tbl" || rawOp === "renametable") {
    return [...prefix, "newName", ...trailingSchema];
  }
  if (rawOp === "rename_column" || rawOp === "rename_col" || rawOp === "renamecolumn") {
    return [...prefix, "column", "newName", ...trailingSchema];
  }
  if (rawOp === "drop_column" || rawOp === "drop" || rawOp === "drop_col" || rawOp === "dropcolumn") {
    return [...prefix, "column", ...trailingSchema];
  }
  return currentMapping;
}

export function normalizeSchemaTriggerAndAlter(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (methodName === "createTrigger" || scopedKey === "schema.createTrigger") {
    effectiveParamMapping = resolveCreateTriggerMapping(args);
  }
  if (
    methodName === "alterTable" || methodName === "alter" ||
    scopedKey === "schema.alterTable" || scopedKey === "schema.alter"
  ) {
    effectiveParamMapping = resolveAlterTableMapping(args, effectiveParamMapping);
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
