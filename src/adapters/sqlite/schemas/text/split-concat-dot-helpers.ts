import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { parseTableReference } from "../../../../utils/index.js";
import { splitUnquotedBySep } from "./regex-codemode-helpers.js";

function splitDotPartsWithUnquote(raw: string, filterEmpty: boolean): string[] {
  let parts = splitUnquotedBySep(raw, ".");
  if (filterEmpty) parts = parts.filter((p) => p !== "");
  if (parts.length === 1 && unquoteIdentifier(raw) !== raw) {
    parts = splitUnquotedBySep(unquoteIdentifier(raw), ".");
    if (filterEmpty) parts = parts.filter((p) => p !== "");
  }
  return parts;
}

function resolveOmittedSplitTableRef(
  normalized: Record<string, unknown>,
  extractCandidateColRef: (obj: Record<string, unknown>) => string | undefined,
): void {
  if (normalized["table"] !== undefined && normalized["table"] !== null) {
    return;
  }
  const candidateColRef = extractCandidateColRef(normalized);
  if (!candidateColRef?.includes(".")) {
    return;
  }
  const dotParts = splitDotPartsWithUnquote(candidateColRef, false);
  const wasOuterQuotedCol =
    splitUnquotedBySep(candidateColRef, ".").length === 1 &&
    unquoteIdentifier(candidateColRef) !== candidateColRef;
  if (dotParts.length === 2 && dotParts[0] && dotParts[1]) {
    normalized["table"] = dotParts[0];
    if (wasOuterQuotedCol && typeof normalized["column"] === "string") {
      normalized["column"] = dotParts[1];
    }
    return;
  }
  if (dotParts.length >= 3 && dotParts.every((p) => p !== "")) {
    normalized["table"] = dotParts.slice(0, -1).join(".");
    if (
      (wasOuterQuotedCol || dotParts.length >= 4) &&
      typeof normalized["column"] === "string"
    ) {
      normalized["column"] = dotParts[dotParts.length - 1];
    }
  }
}

function splitQualifiedSplitModeTable(normalized: Record<string, unknown>): void {
  if (
    typeof normalized["table"] !== "string" ||
    !normalized["table"].includes(".")
  ) {
    return;
  }
  const dotParts = splitDotPartsWithUnquote(normalized["table"].trim(), true);
  const isQualifiedTableCol =
    (dotParts.length === 2 &&
      dotParts[0] !== undefined &&
      dotParts[1] !== undefined &&
      !["main", "temp"].includes(
        unquoteIdentifier(dotParts[0]).toLowerCase(),
      )) ||
    (dotParts.length === 3 &&
      dotParts[0] !== undefined &&
      dotParts[1] !== undefined &&
      dotParts[2] !== undefined);
  if (!isQualifiedTableCol || !dotParts[0] || !dotParts[1]) {
    return;
  }
  const resolvedTable =
    dotParts.length === 2 ? dotParts[0] : `${dotParts[0]}.${dotParts[1]}`;
  const resolvedCol =
    dotParts.length === 2 ? dotParts[1] : (dotParts[2] ?? "");
  if (normalized["column"] === undefined || normalized["column"] === null) {
    normalized["table"] = resolvedTable;
    normalized["column"] = resolvedCol;
  } else if (
    typeof normalized["column"] === "string" &&
    (normalized["delimiter"] === undefined || normalized["delimiter"] === null)
  ) {
    normalized["delimiter"] = normalized["column"];
    normalized["table"] = resolvedTable;
    normalized["column"] = resolvedCol;
  }
}

function qualifyExplicitSplitConcatSchema(
  normalized: Record<string, unknown>,
): void {
  if (
    typeof normalized["schema"] !== "string" ||
    typeof normalized["table"] !== "string" ||
    normalized["table"].trim() === ""
  ) {
    return;
  }
  const rawSchemaTrimmed = normalized["schema"].trim();
  const rawTableTrimmed = normalized["table"].trim();
  const rawSchema = unquoteIdentifier(rawSchemaTrimmed);
  const rawTable = unquoteIdentifier(rawTableTrimmed);
  if (rawSchemaTrimmed === "" || rawSchema.trim() === "") {
    if (!/^""\s*\./.test(rawTableTrimmed)) {
      normalized["table"] = `"".${rawTableTrimmed}`;
    }
    return;
  }
  const parsed = parseTableReference(rawTableTrimmed);
  if (parsed.schema === undefined) {
    const isSimple =
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawSchema) &&
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTable);
    normalized["table"] = isSimple
      ? `${rawSchema}.${rawTable}`
      : `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
  } else if (
    parsed.schema === "" ||
    parsed.schema.toLowerCase() !== rawSchema.toLowerCase()
  ) {
    normalized["table"] =
      `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
  }
}

export function applySplitConcatTableAndSchemaShifting(
  normalized: Record<string, unknown>,
  mode: "split" | "concat",
  extractCandidateColRef: (obj: Record<string, unknown>) => string | undefined,
): void {
  resolveOmittedSplitTableRef(normalized, extractCandidateColRef);
  if (mode === "split") {
    splitQualifiedSplitModeTable(normalized);
  }
  qualifyExplicitSplitConcatSchema(normalized);
}
