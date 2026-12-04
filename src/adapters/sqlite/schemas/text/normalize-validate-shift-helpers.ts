import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  isRegExpValue,
  splitUnquotedBySep,
} from "./regex-codemode-helpers.js";

function splitShiftTableDotParts(rawTblTrimmed: string): string[] {
  let dotParts = splitUnquotedBySep(rawTblTrimmed, ".").filter(
    (p) => p !== "",
  );
  if (
    dotParts.length === 1 &&
    unquoteIdentifier(rawTblTrimmed) !== rawTblTrimmed
  ) {
    dotParts = splitUnquotedBySep(
      unquoteIdentifier(rawTblTrimmed),
      ".",
    ).filter((p) => p !== "");
  }
  return dotParts;
}

/**
 * Resolve Code Mode dotted `table.column` -> `mode`/`pattern` & numeric `limit`
 * shorthands when `mode`/`pattern` is omitted or numeric.
 */
export function applyNormalizeValidateTableShift(
  out: Record<string, unknown>,
  targetField: "mode" | "pattern",
): void {
  const isTargetMissingOrNumeric =
    out[targetField] === undefined ||
    out[targetField] === null ||
    (typeof out[targetField] === "string" &&
      out[targetField].trim() === "") ||
    typeof out[targetField] === "number" ||
    typeof out[targetField] === "bigint";
  const isCustomMissing =
    targetField === "mode" ||
    out["customPattern"] === undefined ||
    out["customPattern"] === null ||
    (typeof out["customPattern"] === "string" &&
      out["customPattern"].trim() === "");

  if (
    !isTargetMissingOrNumeric ||
    !isCustomMissing ||
    typeof out["table"] !== "string" ||
    out["column"] === undefined ||
    out["column"] === null
  ) {
    return;
  }

  const dotParts = splitShiftTableDotParts(out["table"].trim());
  const isQualifiedTableCol =
    (dotParts.length === 2 &&
      dotParts[0] !== undefined &&
      dotParts[1] !== undefined &&
      !["main", "temp"].includes(
        unquoteIdentifier(dotParts[0]).toLowerCase(),
      )) ||
    (dotParts.length >= 3 && dotParts.every((p) => p !== ""));
  if (!isQualifiedTableCol || !dotParts[0] || !dotParts[1]) {
    return;
  }

  if (
    (typeof out[targetField] === "number" ||
      typeof out[targetField] === "bigint") &&
    (out["limit"] === undefined || out["limit"] === null)
  ) {
    out["limit"] = out[targetField];
  }

  const shiftedVal = out["column"];
  out["table"] =
    dotParts.length === 2 ? dotParts[0] : dotParts.slice(0, -1).join(".");
  out["column"] =
    dotParts.length === 2
      ? dotParts[1]
      : (dotParts[dotParts.length - 1] ?? "");

  if (targetField === "pattern" && isRegExpValue(shiftedVal)) {
    out["pattern"] = "custom";
    out["customPattern"] = shiftedVal.source;
    const rxFlags = shiftedVal.flags;
    if (
      rxFlags !== "" &&
      (out["customFlags"] === undefined ||
        out["customFlags"] === null ||
        (typeof out["customFlags"] === "string" &&
          out["customFlags"].trim() === ""))
    ) {
      out["customFlags"] = rxFlags;
    }
  } else {
    out[targetField] = shiftedVal;
  }
}
