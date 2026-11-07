import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";

export function normalizeCoreTruncate(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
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
          ["true", "false", "1", "0"].includes(
            args[0]
              .trim()
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim()
              .toLowerCase(),
          ))) &&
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
          ["true", "false", "1", "0"].includes(
            args[1]
              .trim()
              .replace(/^["'`[]|["'`\]]$/g, "")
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
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

export function normalizeCoreBatchInsertAndUpsert(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (methodName === "batchInsert" || scopedKey === "core.batchInsert") {
    const isJsonRowsStr = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const t = v.trim();
      return (
        (t.startsWith("[") && t.endsWith("]")) ||
        (t.startsWith("{") && t.endsWith("}"))
      );
    };
    const isRowsArg = (v: unknown): boolean =>
      Array.isArray(v) ||
      isRecord(v) ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]" ||
      v instanceof Map ||
      Object.prototype.toString.call(v) === "[object Map]" ||
      isJsonRowsStr(v);
    const hasLeadingSchema =
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isJsonRowsStr(args[1]) &&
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
    const isJsonRecordStr = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const t = v.trim();
      return t.startsWith("{") && t.endsWith("}");
    };
    const hasLeadingSchema =
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isJsonRecordStr(args[1]) &&
      (isRecord(args[2]) ||
        args[2] instanceof Map ||
        Object.prototype.toString.call(args[2]) === "[object Map]" ||
        isJsonRecordStr(args[2]));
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
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
