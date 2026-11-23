import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  isAdminIntegrityCheckMethod,
  isAdminOptimizeMethod,
  normalizeAdminIntegrityCheckArgs,
  normalizeAdminOptimizeArgs,
} from "./integrity-optimize-helpers.js";
import { assertNoWalPositionalOptionsConflict } from "./reindex-wal-helpers.js";

export function normalizeAdminCheckAndWal(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  if (isAdminIntegrityCheckMethod(methodName, scopedKey)) {
    return normalizeAdminIntegrityCheckArgs(args);
  }
  if (isAdminOptimizeMethod(methodName, scopedKey)) {
    return normalizeAdminOptimizeArgs(args);
  }
  if (methodName === "wal" || scopedKey === "admin.wal") {
    if (
      args.length >= 2 &&
      isRecord(args[0]) &&
      typeof args[1] === "string"
    ) {
      args = [...args.slice(1), args[0]];
    }
    const stripQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const validActions = ["status", "enable", "disable", "checkpoint"];
    const actionArg =
      typeof args[0] === "string" ? stripQuotes(args[0]).toLowerCase() : "";
    const secondActionArg =
      args.length >= 2 && typeof args[1] === "string"
        ? stripQuotes(args[1]).toLowerCase()
        : "";
    const thirdActionArg =
      args.length >= 3 && typeof args[2] === "string"
        ? stripQuotes(args[2]).toLowerCase()
        : "";
    const validModes = ["PASSIVE", "FULL", "RESTART", "TRUNCATE"];
    const firstArgMode =
      typeof args[0] === "string" ? stripQuotes(args[0]).toUpperCase() : "";
    const secondArg =
      args.length >= 2 && typeof args[1] === "string"
        ? stripQuotes(args[1]).toUpperCase()
        : "";
    const thirdArg =
      args.length >= 3 && typeof args[2] === "string"
        ? stripQuotes(args[2]).toUpperCase()
        : "";
    const secondObj =
      args.length >= 2 && isRecord(args[1]) ? args[1] : undefined;
    const secondObjHasAction =
      secondObj !== undefined &&
      ("action" in secondObj || "operation" in secondObj);
    const secondObjHasActionWithoutSchema =
      secondObj !== undefined &&
      secondObjHasAction &&
      (args[0] === undefined ||
        args[0] === null ||
        !(
          "schema" in secondObj ||
          "database" in secondObj ||
          "db" in secondObj ||
          "alias" in secondObj
        ));
    const secondObjHasActionWithoutMode =
      secondObj !== undefined &&
      secondObjHasAction &&
      !(
        "checkpointMode" in secondObj ||
        "checkpoint_mode" in secondObj ||
        "mode" in secondObj
      );
    const thirdObj =
      args.length >= 3 && isRecord(args[2]) ? args[2] : undefined;
    const thirdObjHasAction =
      thirdObj !== undefined &&
      ("action" in thirdObj || "operation" in thirdObj);
    const thirdObjHasNoSchema =
      thirdObj !== undefined &&
      !(
        "schema" in thirdObj ||
        "database" in thirdObj ||
        "db" in thirdObj ||
        "alias" in thirdObj
      );
    if (
      validModes.includes(firstArgMode) &&
      (validActions.includes(secondActionArg) ||
        secondObjHasActionWithoutMode ||
        secondObjHasAction)
    ) {
      effectiveParamMapping = ["checkpointMode", "action", "schema"];
    } else if (
      validModes.includes(firstArgMode) &&
      (validActions.includes(thirdActionArg) || thirdObjHasAction)
    ) {
      effectiveParamMapping = ["checkpointMode", "schema", "action"];
    } else if (
      !validActions.includes(actionArg) &&
      (validActions.includes(secondActionArg) ||
        secondObjHasActionWithoutSchema ||
        (secondObjHasAction && !validModes.includes(firstArgMode)))
    ) {
      effectiveParamMapping = ["schema", "action", "checkpointMode"];
    } else if (
      !validActions.includes(actionArg) &&
      validModes.includes(secondArg) &&
      (validActions.includes(thirdActionArg) || thirdObjHasAction)
    ) {
      effectiveParamMapping = ["schema", "checkpointMode", "action"];
    } else if (
      actionArg === "status" ||
      actionArg === "enable" ||
      actionArg === "disable"
    ) {
      if (
        args.length >= 3 &&
        (args[1] === undefined || validModes.includes(secondArg))
      ) {
        effectiveParamMapping = ["action", "checkpointMode", "schema"];
      } else if (
        args.length >= 3 &&
        validModes.includes(thirdArg) &&
        !validModes.includes(secondArg)
      ) {
        effectiveParamMapping = ["action", "schema", "checkpointMode"];
      } else {
        effectiveParamMapping = ["action", "schema"];
      }
    } else if (actionArg === "checkpoint" && args.length >= 2) {
      if (
        !validModes.includes(secondArg) &&
        (validModes.includes(thirdArg) ||
          thirdObjHasNoSchema ||
          secondArg === "MAIN" ||
          secondArg === "TEMP")
      ) {
        effectiveParamMapping = ["action", "schema", "checkpointMode"];
      }
    }
    assertNoWalPositionalOptionsConflict(args, effectiveParamMapping);
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

export function normalizeAdminRestore(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  const isBoolLike = (v: unknown): boolean =>
    typeof v === "boolean" ||
    v === 1 ||
    v === 0 ||
    v === 1n ||
    v === 0n ||
    (typeof v === "string" &&
      ["true", "false", "1", "0", "yes", "no", "on", "off"].includes(
        v
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim()
          .toLowerCase(),
      ));
  const isBlankStr = (v: unknown): boolean =>
    typeof v === "string" &&
    v
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim() === "";

  if (methodName === "vacuum" || scopedKey === "admin.vacuum") {
    if (args.length >= 2) {
      if (
        (args[0] === undefined || args[0] === null) &&
        (typeof args[1] === "string" ||
          isBoolLike(args[1]) ||
          typeof args[1] === "number" ||
          typeof args[1] === "bigint")
      ) {
        args = [args[1], ...args.slice(2)];
      } else if (
        isRecord(args[0]) &&
        (typeof args[1] === "string" ||
          isBoolLike(args[1]) ||
          typeof args[1] === "number" ||
          typeof args[1] === "bigint")
      ) {
        args = [args[1], args[0], ...args.slice(2)];
      }
    }
    if (
      typeof args[0] === "number" ||
      typeof args[0] === "bigint" ||
      isBoolLike(args[0])
    ) {
      effectiveParamMapping = ["analyze", "schema"];
    }
  }

  if (
    (methodName === "restore" ||
      methodName === "load" ||
      methodName === "restoreBackup" ||
      scopedKey === "admin.restore" ||
      scopedKey === "admin.load" ||
      scopedKey === "admin.restoreBackup") &&
    args.length >= 2
  ) {
    const definedArgs = args.filter((a) => a !== undefined && a !== null);
    if (definedArgs.length > 0) {
      args = definedArgs;
    }
    while (
      args.length >= 2 &&
      isBlankStr(args[0]) &&
      ((typeof args[1] === "string" && !isBlankStr(args[1])) ||
        isRecord(args[1]))
    ) {
      args = args.slice(1);
    }
    if (args.length >= 2 && isRecord(args[0]) && isRecord(args[1])) {
      args = [{ ...args[0], ...args[1] }, ...args.slice(2)];
    } else if (
      args.length >= 2 &&
      isRecord(args[0]) &&
      ((typeof args[1] === "string" && !isBlankStr(args[1])) ||
        isBoolLike(args[1]))
    ) {
      args = [args[1], args[0], ...args.slice(2)];
    } else if (
      args.length >= 2 &&
      isRecord(args[0]) &&
      typeof args[1] === "string" &&
      isBlankStr(args[1])
    ) {
      args = [args[0], ...args.slice(2)];
    }
    if (
      args.length >= 2 &&
      isBoolLike(args[0]) &&
      (typeof args[1] === "string" || isRecord(args[1]))
    ) {
      effectiveParamMapping = ["allowTriggers", "sourcePath"];
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
