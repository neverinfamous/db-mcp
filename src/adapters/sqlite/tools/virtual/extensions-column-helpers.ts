import {
  InvalidIdentifierError,
  quoteSingleIdentifier,
  unquoteIdentifier,
  parseTableReference,
} from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";

/** Split an identifier string at the first unquoted dot and return the trimmed remainder. */
export function splitFirstUnquotedDot(ref: string): string | undefined {
  let inQuote: string | null = null;
  for (let i = 0; i < ref.length; i++) {
    const ch = ref[i];
    if (inQuote !== null) {
      if (ch === inQuote) {
        if (i + 1 < ref.length && ref[i + 1] === inQuote) {
          i++;
        } else {
          inQuote = null;
        }
      } else if (inQuote === "[" && ch === "]") {
        inQuote = null;
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
    } else if (ch === ".") {
      return ref.slice(i + 1).trim();
    }
  }
  return undefined;
}

const hasLeadingQuote = (s: string): boolean =>
  s.startsWith('"') ||
  s.startsWith("'") ||
  s.startsWith("`") ||
  s.startsWith("[");

/** Validate and quote a single column identifier, stripping matching table/schema prefixes. */
export function validateSingleColumnIdentifier(
  rawInput: string,
  tableCtx?: { actualTableName: string; effectiveSchema: string },
): {
  rawColumnName: string;
  safeColumnName: string;
} {
  const trimmed = rawInput.trim();
  if (
    trimmed === "" ||
    trimmed === "." ||
    trimmed.endsWith(".") ||
    /^(""|''|``|\[\])\s*\./.test(trimmed) ||
    /\.\s*(""|''|``|\[\])$/.test(trimmed)
  ) {
    throw new InvalidIdentifierError(
      rawInput,
      "Column name must be a non-empty string",
    );
  }
  let rawColumnName = unquoteIdentifier(trimmed);
  const startsWithQuote = hasLeadingQuote(trimmed);
  if (tableCtx !== undefined) {
    const tableLower = tableCtx.actualTableName.toLowerCase();
    const schemaLower = tableCtx.effectiveSchema.toLowerCase();
    const tablePrefix = `${tableLower}.`;
    const schemaTablePrefix = `${schemaLower}.${tableLower}.`;
    const colParsed = parseTableReference(trimmed);
    if (colParsed.schema !== undefined && colParsed.schema !== "") {
      const rawPrefix = colParsed.schema.trim();
      const unquotedPrefix = unquoteIdentifier(rawPrefix);
      const rawRest = splitFirstUnquotedDot(trimmed) ?? colParsed.table;
      if (
        unquotedPrefix.toLowerCase() === tableLower &&
        parseTableReference(rawRest).schema === undefined
      ) {
        rawColumnName = unquoteIdentifier(rawRest.trim());
      } else if (unquotedPrefix.toLowerCase() === schemaLower) {
        const innerParsed = parseTableReference(rawRest);
        if (
          innerParsed.schema !== undefined &&
          unquoteIdentifier(innerParsed.schema.trim()).toLowerCase() ===
            tableLower
        ) {
          const innerRest =
            splitFirstUnquotedDot(rawRest.trim()) ?? innerParsed.table;
          if (parseTableReference(innerRest).schema !== undefined) {
            throw new ValidationError(
              `Column qualifier in '${rawInput}' does not match table '${tableCtx.actualTableName}'`,
              "VALIDATION_ERROR",
            );
          }
          if (innerParsed.table.trim() === "") {
            throw new InvalidIdentifierError(
              rawInput,
              "Column name must be a non-empty string",
            );
          }
          rawColumnName = unquoteIdentifier(innerParsed.table.trim());
        } else {
          const innerUnquoted = unquoteIdentifier(rawRest.trim());
          if (
            innerUnquoted.toLowerCase().startsWith(tablePrefix) &&
            innerUnquoted.length > tablePrefix.length
          ) {
            rawColumnName = unquoteIdentifier(
              innerUnquoted.slice(tablePrefix.length).trim(),
            );
          } else if (startsWithQuote || hasLeadingQuote(rawRest.trim())) {
            throw new ValidationError(
              `Column qualifier in '${rawInput}' does not match table '${tableCtx.actualTableName}'`,
              "VALIDATION_ERROR",
            );
          }
        }
      } else if (
        !startsWithQuote &&
        rawColumnName.toLowerCase().startsWith(tablePrefix) &&
        rawColumnName.length > tablePrefix.length
      ) {
        rawColumnName = unquoteIdentifier(
          rawColumnName.slice(tablePrefix.length).trim(),
        );
      } else if (startsWithQuote) {
        throw new ValidationError(
          `Column qualifier in '${rawInput}' does not match table '${tableCtx.actualTableName}'`,
          "VALIDATION_ERROR",
        );
      }
    } else if (
      rawColumnName.toLowerCase().startsWith(schemaTablePrefix) &&
      rawColumnName.length > schemaTablePrefix.length
    ) {
      rawColumnName = unquoteIdentifier(
        rawColumnName.slice(schemaTablePrefix.length).trim(),
      );
    } else if (
      rawColumnName.toLowerCase().startsWith(tablePrefix) &&
      rawColumnName.length > tablePrefix.length
    ) {
      rawColumnName = unquoteIdentifier(
        rawColumnName.slice(tablePrefix.length).trim(),
      );
    }
  }
  if (rawColumnName.trim() === "") {
    throw new InvalidIdentifierError(
      rawInput,
      "Column name must be a non-empty string",
    );
  }
  const safeColumnName = quoteSingleIdentifier(rawColumnName);
  return { rawColumnName, safeColumnName };
}
