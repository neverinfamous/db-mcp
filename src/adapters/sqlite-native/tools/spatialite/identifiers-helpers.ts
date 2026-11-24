/**
 * SpatiaLite Spatial Identifier Parsing & Column Qualifier Helpers
 */

import { ValidationError } from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";

const IDENT_SEGMENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export interface ParsedSpatialIdentifier {
  unquoted: string;
  wasSingleQuoted: boolean;
  schema?: string;
  name: string;
}

export interface ResolvedSpatialTable {
  sqlExpr: string;
  canonicalKey: string;
  pragmaSchema: string;
  pragmaTable: string;
  hasExplicitSchema?: boolean;
}

function parseOuterQuotedSpatialIdentifier(
  raw: string,
  unquotedWhole: string,
): ParsedSpatialIdentifier {
  if (unquotedWhole.trim() === "" || unquotedWhole.length > 255) {
    throw new ValidationError(
      `Invalid identifier "${raw.slice(0, 50)}"`,
      "VALIDATION_ERROR",
    );
  }
  const checkStr = unquotedWhole.startsWith(".")
    ? unquotedWhole.slice(1)
    : unquotedWhole;
  const parts = checkStr.split(".");
  if (parts.length === 0 || parts.some((p) => !IDENT_SEGMENT_RE.test(p))) {
    throw new ValidationError(
      `Invalid identifier "${unquotedWhole.slice(0, 50)}"`,
      "VALIDATION_ERROR",
    );
  }
  return {
    unquoted: unquotedWhole,
    wasSingleQuoted: true,
    name: unquotedWhole,
  };
}

function parseSchemaQualifiedSpatialIdentifier(
  trimmed: string,
  schema: string,
  table: string,
): ParsedSpatialIdentifier {
  if (!IDENT_SEGMENT_RE.test(schema)) {
    throw new ValidationError(
      `Invalid identifier "${trimmed.slice(0, 50)}"`,
      "VALIDATION_ERROR",
    );
  }
  const dotIdx = trimmed.indexOf(".");
  const rawTablePart = dotIdx >= 0 ? trimmed.slice(dotIdx + 1).trim() : "";
  const tablePartWasQuoted =
    rawTablePart !== "" && unquoteIdentifier(rawTablePart) !== rawTablePart;
  if (tablePartWasQuoted) {
    const tableCheckStr = table.startsWith(".") ? table.slice(1) : table;
    const tableParts = tableCheckStr.split(".");
    if (
      tableParts.length === 0 ||
      tableParts.some((p) => !IDENT_SEGMENT_RE.test(p))
    ) {
      throw new ValidationError(
        `Invalid identifier "${trimmed.slice(0, 50)}"`,
        "VALIDATION_ERROR",
      );
    }
  } else if (!IDENT_SEGMENT_RE.test(table)) {
    throw new ValidationError(
      `Invalid identifier "${trimmed.slice(0, 50)}"`,
      "VALIDATION_ERROR",
    );
  }
  return {
    unquoted: `${schema}.${table}`,
    wasSingleQuoted: false,
    schema,
    name: table,
  };
}

/**
 * Validate a table or column identifier, supporting standard identifiers,
 * outer-quoted identifiers, schema-qualified tables, and dotted names (`dot.table`, `.lead_table`, `my.geom`).
 */
export function parseSpatialIdentifier(raw: string): ParsedSpatialIdentifier {
  if (typeof raw !== "string") {
    throw new ValidationError("Invalid identifier", "VALIDATION_ERROR");
  }
  const trimmed = raw.trim();
  if (trimmed === "" || raw.includes("\x00") || trimmed.length > 255) {
    throw new ValidationError(
      `Invalid identifier "${raw.slice(0, 50)}"`,
      "VALIDATION_ERROR",
    );
  }

  const parsedRef = parseTableReference(trimmed);
  const unquotedWhole = unquoteIdentifier(trimmed);
  const wasOuterQuoted =
    parsedRef.schema === undefined && unquotedWhole !== trimmed;

  if (wasOuterQuoted) {
    return parseOuterQuotedSpatialIdentifier(raw, unquotedWhole);
  }
  if (trimmed.startsWith(".")) {
    const rest = trimmed.slice(1);
    if (!IDENT_SEGMENT_RE.test(rest)) {
      throw new ValidationError(
        `Invalid identifier "${trimmed.slice(0, 50)}"`,
        "VALIDATION_ERROR",
      );
    }
    return { unquoted: trimmed, wasSingleQuoted: true, name: trimmed };
  }
  if (parsedRef.schema !== undefined) {
    return parseSchemaQualifiedSpatialIdentifier(
      trimmed,
      parsedRef.schema,
      parsedRef.table,
    );
  }
  if (!IDENT_SEGMENT_RE.test(unquotedWhole)) {
    throw new ValidationError(
      `Invalid identifier "${trimmed.slice(0, 50)}"`,
      "VALIDATION_ERROR",
    );
  }
  return {
    unquoted: unquotedWhole,
    wasSingleQuoted: false,
    name: unquotedWhole,
  };
}

function hasMatchingMasterRow(
  rows: Record<string, unknown>[] | undefined,
  target: string,
): boolean {
  return (
    Array.isArray(rows) &&
    rows.some(
      (r) =>
        typeof r["name"] === "string" &&
        r["name"].toLowerCase() === target.toLowerCase(),
    )
  );
}

export async function existsInTempOrMainCatalog(
  adapter: NativeSqliteAdapter,
  literalName: string,
): Promise<"temp" | "main" | null> {
  try {
    const tempCheck = await adapter.executeReadQuery(
      "SELECT name FROM sqlite_temp_master WHERE type IN ('table', 'view') AND LOWER(name) = LOWER(?)",
      [literalName],
    );
    if (hasMatchingMasterRow(tempCheck.rows, literalName)) {
      return "temp";
    }
    const mainCheck = await adapter.executeReadQuery(
      "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND LOWER(name) = LOWER(?)",
      [literalName],
    );
    if (hasMatchingMasterRow(mainCheck.rows, literalName)) {
      return "main";
    }
  } catch {
    // Ignore catalog check errors
  }
  return null;
}

function buildTableQualifierPrefixes(
  tableNameForQualifier: string,
  rawTableQualifier: string | undefined,
): string[] {
  const qualifierCandidates = [tableNameForQualifier.toLowerCase()];
  if (rawTableQualifier !== undefined && rawTableQualifier.trim() !== "") {
    const unquotedRawTbl = unquoteIdentifier(
      rawTableQualifier.trim(),
    ).toLowerCase();
    if (
      unquotedRawTbl !== "" &&
      !qualifierCandidates.includes(unquotedRawTbl)
    ) {
      qualifierCandidates.unshift(unquotedRawTbl);
    }
  }
  const tblPrefixes: string[] = [];
  for (const tblLower of qualifierCandidates) {
    tblPrefixes.push(
      `${tblLower}.`,
      `"${tblLower}".`,
      `'${tblLower}'.`,
      `\`${tblLower}\`.`,
      `[${tblLower}].`,
    );
  }
  return tblPrefixes;
}

function stripTableQualifierFromColumn(
  rawColumn: string,
  tableNameForQualifier: string,
  rawTableQualifier?: string,
): string {
  const trimmed = rawColumn.trim();
  const parsedRef = parseTableReference(trimmed);
  const unquotedWhole = unquoteIdentifier(trimmed);
  if (parsedRef.schema === undefined && unquotedWhole !== trimmed) {
    return rawColumn;
  }

  let candidate = trimmed;
  const tblPrefixes = buildTableQualifierPrefixes(
    tableNameForQualifier,
    rawTableQualifier,
  );
  const schemaMatch = /^(?:["'`[]?(main|temp)["'`\]]?)\s*\.\s*(.+)$/i.exec(
    candidate,
  );
  if (schemaMatch?.[2] !== undefined) {
    const afterSchema = schemaMatch[2];
    if (
      tblPrefixes.some((prefix) => afterSchema.toLowerCase().startsWith(prefix))
    ) {
      candidate = afterSchema;
    }
  }

  for (const prefix of tblPrefixes) {
    if (candidate.toLowerCase().startsWith(prefix)) {
      const rest = candidate.slice(prefix.length).trim();
      if (rest !== "") {
        return rest.includes(".") && unquoteIdentifier(rest) === rest
          ? `"${rest}"`
          : rest;
      }
      break;
    }
  }
  return rawColumn;
}

/**
 * Resolve column identifier into safe quoted SQL identifier and unquoted column name.
 */
export function resolveSpatialColumn(
  rawColumn: string,
  tableNameForQualifier?: string,
  rawTableQualifier?: string,
): { sqlIdent: string; colName: string } {
  const effectiveRaw =
    typeof rawColumn === "string" &&
    tableNameForQualifier !== undefined &&
    tableNameForQualifier !== ""
      ? stripTableQualifierFromColumn(
          rawColumn,
          tableNameForQualifier,
          rawTableQualifier,
        )
      : rawColumn;

  const parsed = parseSpatialIdentifier(effectiveRaw);
  if (
    parsed.schema !== undefined &&
    !parsed.wasSingleQuoted &&
    parsed.schema.toLowerCase() === tableNameForQualifier?.toLowerCase()
  ) {
    return {
      sqlIdent: quoteSingleIdentifier(parsed.name),
      colName: parsed.name,
    };
  }
  return {
    sqlIdent: quoteSingleIdentifier(parsed.unquoted),
    colName: parsed.unquoted,
  };
}
