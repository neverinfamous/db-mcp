import type { PositionalNormalizationState } from "../../types.js";
import { isBinaryOrDateValue } from "../../primitives.js";
import { isRecord } from "../../../../utils/type-guards.js";

export function normalizeSchemaTriggerAndAlter(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (
    methodName === "createTrigger" ||
    scopedKey === "schema.createTrigger"
  ) {
    const stripOuterQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const isTimingStr = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(BEFORE|AFTER|INSTEAD[\s_-]+OF)$/i.test(stripOuterQuotes(v));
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
          clean === "0" ||
          clean === "yes" ||
          clean === "no" ||
          clean === "on" ||
          clean === "off"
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
        ((hasTriggerKey && hasTableKey) ||
          firstClean === "main" ||
          firstClean === "temp")
          ? ["schema"]
          : typeof posArgs[0] === "string" && hasTriggerKey && !hasTableKey
            ? ["table"]
            : ["name"];
    } else if (trailingOpts !== undefined && posArgs.length === 2) {
      const isSecondBuiltInSchema =
        (secondClean === "main" || secondClean === "temp") &&
        firstClean !== "main" &&
        firstClean !== "temp";
      if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        !hasSchemaKey &&
        hasTriggerKey &&
        !hasTableKey
      ) {
        baseTriggerMapping = isSecondBuiltInSchema
          ? ["table", "schema"]
          : ["schema", "table"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        !hasSchemaKey &&
        !hasTriggerKey &&
        (hasTableKey ||
          ((firstClean === "main" || firstClean === "temp") &&
            secondClean !== "main" &&
            secondClean !== "temp") ||
          isSecondBuiltInSchema)
      ) {
        baseTriggerMapping = isSecondBuiltInSchema
          ? ["name", "schema"]
          : ["schema", "name"];
      } else {
        baseTriggerMapping = ["name", "table"];
      }
    } else if (trailingOpts !== undefined && posArgs.length === 3) {
      const isSecondBuiltInSchema =
        (secondClean === "main" || secondClean === "temp") &&
        firstClean !== "main" &&
        firstClean !== "temp";
      const twoKeyPrefix =
        !hasSchemaKey && hasTriggerKey && !hasTableKey
          ? isSecondBuiltInSchema
            ? ["table", "schema"]
            : ["schema", "table"]
          : !hasSchemaKey && !hasTriggerKey && hasTableKey
            ? isSecondBuiltInSchema
              ? ["name", "schema"]
              : ["schema", "name"]
            : ["name", "table"];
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
        baseTriggerMapping = isSecondBuiltInSchema
          ? ["name", "schema", "table"]
          : ["schema", "name", "table"];
      } else if (isTimingStr(posArgs[2]) && hasEventKey) {
        baseTriggerMapping = [...twoKeyPrefix, "timing"];
      } else {
        baseTriggerMapping = [...twoKeyPrefix, "event"];
      }
    } else if (trailingOpts !== undefined && posArgs.length === 4) {
      const isSecondBuiltInSchema =
        (secondClean === "main" || secondClean === "temp") &&
        firstClean !== "main" &&
        firstClean !== "temp";
      const twoKeyPrefix =
        !hasSchemaKey && hasTriggerKey && !hasTableKey
          ? isSecondBuiltInSchema
            ? ["table", "schema"]
            : ["schema", "table"]
          : !hasSchemaKey && !hasTriggerKey && hasTableKey
            ? isSecondBuiltInSchema
              ? ["name", "schema"]
              : ["schema", "name"]
            : ["name", "table"];
      if (!hasSchemaKey && isTimingStr(posArgs[3]) && hasEventKey) {
        baseTriggerMapping = isSecondBuiltInSchema
          ? ["name", "schema", "table", "timing"]
          : ["schema", "name", "table", "timing"];
      } else if (
        !hasSchemaKey &&
        isEventStr(posArgs[3]) &&
        !isTimingStr(posArgs[2]) &&
        hasBodyKey
      ) {
        baseTriggerMapping = isSecondBuiltInSchema
          ? ["name", "schema", "table", "event"]
          : ["schema", "name", "table", "event"];
      } else if (isTimingStr(posArgs[2]) && isEventStr(posArgs[3])) {
        baseTriggerMapping = [...twoKeyPrefix, "timing", "event"];
      } else {
        baseTriggerMapping = [...twoKeyPrefix, "event", "body"];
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
          ((posArgs.length >= 6 || (trailingOpts !== undefined && hasBodyKey)) &&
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
        isSchemaFirst &&
        (posArgs.length >= 6 || (trailingOpts !== undefined && hasBodyKey)) &&
        isTimingStr(posArgs[3]);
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
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
            .replace(/[\s-]+/g, "_")
        : "";
    const opAt0 = normalizeOp(args[0]);
    const opAt1 = normalizeOp(args[1]);
    const opAt2 = normalizeOp(args[2]);
    const isOpFirst =
      !validOps.has(opAt1) && !validOps.has(opAt2) && validOps.has(opAt0);
    const hasTrailingOpObj =
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !validOps.has(opAt1) &&
      isRecord(args[2]) &&
      !Array.isArray(args[2]) &&
      !ArrayBuffer.isView(args[2]) &&
      !isBinaryOrDateValue(args[2]) &&
      ("operation" in args[2] || "op" in args[2] || "action" in args[2]);
    const isSchemaAndTable =
      !isOpFirst && !validOps.has(opAt1) && validOps.has(opAt2);
    const rawOp = isOpFirst ? opAt0 : isSchemaAndTable ? opAt2 : opAt1;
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
      (isSchemaAndTable || hasTrailingOpObj) &&
      (cleanSecond === "main" || cleanSecond === "temp") &&
      cleanFirst !== "main" &&
      cleanFirst !== "temp";
    const prefix = isOpFirst
      ? ["operation", "table"]
      : isSchemaAndTable
        ? isSwappedTableSchema
          ? ["table", "schema", "operation"]
          : ["schema", "table", "operation"]
        : ["table", "operation"];
    const trailingSchema = isSchemaAndTable ? [] : ["schema"];
    const opArgsStart = isSchemaAndTable ? 3 : 2;

    if (hasTrailingOpObj) {
      effectiveParamMapping = isSwappedTableSchema
        ? ["table", "schema"]
        : ["schema", "table"];
    } else if (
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
            cleanFourth === "0" ||
            cleanFourth === "yes" ||
            cleanFourth === "no" ||
            cleanFourth === "on" ||
            cleanFourth === "off"));
      effectiveParamMapping =
        fourthArg !== undefined && !isFourthBool
          ? [...prefix, "column", "type", "defaultValue", ...trailingSchema]
          : [
              ...prefix,
              "column",
              "type",
              "nullable",
              "defaultValue",
              ...trailingSchema,
            ];
    } else if (
      rawOp === "rename_table" ||
      rawOp === "rename" ||
      rawOp === "rename_tbl" ||
      rawOp === "renametable"
    ) {
      effectiveParamMapping = [...prefix, "newName", ...trailingSchema];
    } else if (
      rawOp === "rename_column" ||
      rawOp === "rename_col" ||
      rawOp === "renamecolumn"
    ) {
      effectiveParamMapping = [...prefix, "column", "newName", ...trailingSchema];
    } else if (
      rawOp === "drop_column" ||
      rawOp === "drop" ||
      rawOp === "drop_col" ||
      rawOp === "dropcolumn"
    ) {
      effectiveParamMapping = [...prefix, "column", ...trailingSchema];
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
