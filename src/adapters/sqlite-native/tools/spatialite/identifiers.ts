/**
 * SpatiaLite Table & Column Identifier Resolution Helpers
 *
 * Supports standard identifiers, outer-quoted identifiers, schema-qualified
 * tables (`main.places`, `temp.places`), and dotted names (`dot.table`, `.lead_table`, `my.geom`).
 */

import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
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
    if (
      parts.length === 0 ||
      parts.some((p) => !IDENT_SEGMENT_RE.test(p))
    ) {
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

  if (trimmed.startsWith(".")) {
    const rest = trimmed.slice(1);
    if (!IDENT_SEGMENT_RE.test(rest)) {
      throw new ValidationError(
        `Invalid identifier "${trimmed.slice(0, 50)}"`,
        "VALIDATION_ERROR",
      );
    }
    return {
      unquoted: trimmed,
      wasSingleQuoted: true,
      name: trimmed,
    };
  }

  if (parsedRef.schema !== undefined) {
    if (!IDENT_SEGMENT_RE.test(parsedRef.schema)) {
      throw new ValidationError(
        `Invalid identifier "${trimmed.slice(0, 50)}"`,
        "VALIDATION_ERROR",
      );
    }
    const dotIdx = trimmed.indexOf(".");
    const rawTablePart = dotIdx >= 0 ? trimmed.slice(dotIdx + 1).trim() : "";
    const tablePartWasQuoted =
      rawTablePart !== "" &&
      unquoteIdentifier(rawTablePart) !== rawTablePart;
    if (tablePartWasQuoted) {
      const tableCheckStr = parsedRef.table.startsWith(".")
        ? parsedRef.table.slice(1)
        : parsedRef.table;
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
    } else if (!IDENT_SEGMENT_RE.test(parsedRef.table)) {
      throw new ValidationError(
        `Invalid identifier "${trimmed.slice(0, 50)}"`,
        "VALIDATION_ERROR",
      );
    }
    return {
      unquoted: `${parsedRef.schema}.${parsedRef.table}`,
      wasSingleQuoted: false,
      schema: parsedRef.schema,
      name: parsedRef.table,
    };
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

/**
 * Resolve table identifier into safe SQL expression and canonical comparison key.
 * Only executes a catalog lookup when an unquoted dot is present (e.g. `main.places` vs `dot.places`).
 */
export async function resolveSpatialTable(
  adapter: NativeSqliteAdapter,
  rawTable: string,
): Promise<ResolvedSpatialTable> {
  const hasMatchingName = (
    rows: Record<string, unknown>[] | undefined,
    target: string,
  ): boolean =>
    Array.isArray(rows) &&
    rows.some(
      (r) =>
        typeof r["name"] === "string" &&
        r["name"].toLowerCase() === target.toLowerCase(),
    );

  const parsed = parseSpatialIdentifier(rawTable);
  if (parsed.schema === undefined || parsed.wasSingleQuoted) {
    if (parsed.wasSingleQuoted) {
      const schemaPrefixMatch = /^(main|temp)\.(.+)$/i.exec(parsed.unquoted);
      if (
        schemaPrefixMatch?.[1] !== undefined &&
        schemaPrefixMatch[2] !== undefined
      ) {
        const schemaCandidate = schemaPrefixMatch[1];
        const tableCandidate = schemaPrefixMatch[2];
        let literalExists = false;
        try {
          const tempCheck = await adapter.executeReadQuery(
            "SELECT name FROM sqlite_temp_master WHERE type IN ('table', 'view') AND LOWER(name) = LOWER(?)",
            [parsed.unquoted],
          );
          if (hasMatchingName(tempCheck.rows, parsed.unquoted)) {
            literalExists = true;
          } else {
            const mainCheck = await adapter.executeReadQuery(
              "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND LOWER(name) = LOWER(?)",
              [parsed.unquoted],
            );
            if (hasMatchingName(mainCheck.rows, parsed.unquoted)) {
              literalExists = true;
            }
          }
        } catch {
          // Ignore catalog check errors
        }
        if (!literalExists) {
          return {
            sqlExpr: `${quoteSingleIdentifier(schemaCandidate)}.${quoteSingleIdentifier(tableCandidate)}`,
            canonicalKey: `${schemaCandidate.toLowerCase()}.${tableCandidate.toLowerCase()}`,
            pragmaSchema: schemaCandidate,
            pragmaTable: tableCandidate,
            hasExplicitSchema: true,
          };
        }
      }
    }
    return {
      sqlExpr: quoteSingleIdentifier(parsed.unquoted),
      canonicalKey: `main.${parsed.unquoted.toLowerCase()}`,
      pragmaSchema: "main",
      pragmaTable: parsed.unquoted,
      hasExplicitSchema: false,
    };
  }

  // Unquoted `prefix.name`: check if a literal table/view `prefix.name` exists in temp or main
  const literalName = parsed.unquoted;
  const prefixLower = parsed.schema.toLowerCase();
  if (prefixLower !== "main" && prefixLower !== "temp") {
    try {
      const tempCheck = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_temp_master WHERE type IN ('table', 'view') AND LOWER(name) = LOWER(?)",
        [literalName],
      );
      if (hasMatchingName(tempCheck.rows, literalName)) {
        return {
          sqlExpr: `"temp".${quoteSingleIdentifier(literalName)}`,
          canonicalKey: `temp.${literalName.toLowerCase()}`,
          pragmaSchema: "temp",
          pragmaTable: literalName,
          hasExplicitSchema: false,
        };
      }
      const mainCheck = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND LOWER(name) = LOWER(?)",
        [literalName],
      );
      if (hasMatchingName(mainCheck.rows, literalName)) {
        return {
          sqlExpr: quoteSingleIdentifier(literalName),
          canonicalKey: `main.${literalName.toLowerCase()}`,
          pragmaSchema: "main",
          pragmaTable: literalName,
          hasExplicitSchema: false,
        };
      }
    } catch {
      // Fall through to schema.table interpretation
    }
  }

  const sqlExpr = `${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(parsed.name)}`;
  return {
    sqlExpr,
    canonicalKey: `${prefixLower}.${parsed.name.toLowerCase()}`,
    pragmaSchema: parsed.schema,
    pragmaTable: parsed.name,
    hasExplicitSchema: true,
  };
}

/**
 * Resolve column identifier into safe quoted SQL identifier and unquoted column name.
 */
export function resolveSpatialColumn(
  rawColumn: string,
  tableNameForQualifier?: string,
  rawTableQualifier?: string,
): { sqlIdent: string; colName: string } {
  let effectiveRaw = rawColumn;
  if (
    typeof rawColumn === "string" &&
    tableNameForQualifier !== undefined &&
    tableNameForQualifier !== ""
  ) {
    const trimmed = rawColumn.trim();
    const parsedRef = parseTableReference(trimmed);
    const unquotedWhole = unquoteIdentifier(trimmed);
    const wasOuterQuoted =
      parsedRef.schema === undefined && unquotedWhole !== trimmed;
    if (!wasOuterQuoted) {
      let candidate = trimmed;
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
      const schemaMatch = /^(?:["'`[]?(main|temp)["'`\]]?)\s*\.\s*(.+)$/i.exec(
        candidate,
      );
      if (schemaMatch?.[2] !== undefined) {
        const afterSchema = schemaMatch[2];
        if (
          tblPrefixes.some((prefix) =>
            afterSchema.toLowerCase().startsWith(prefix),
          )
        ) {
          candidate = afterSchema;
        }
      }
      for (const prefix of tblPrefixes) {
        if (candidate.toLowerCase().startsWith(prefix)) {
          const rest = candidate.slice(prefix.length).trim();
          if (rest !== "") {
            effectiveRaw =
              rest.includes(".") && unquoteIdentifier(rest) === rest
                ? `"${rest}"`
                : rest;
          }
          break;
        }
      }
    }
  }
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

/**
 * Inspect `pragma_table_info` for a `WITHOUT ROWID` table or `VIEW` to validate geometry column
 * existence and build a row identifier expression (`s."id"`, `json_array(...)`, or `AsText(...)`).
 */
export async function resolveFallbackRowIdExpr(
  adapter: NativeSqliteAdapter,
  tableInfo: ResolvedSpatialTable,
  expectedGeomCol: string,
  allowRowidProbe = false,
  avoidShadowedRowid = false,
): Promise<{ exprForAlias: (a: string) => string }> {
  const pragmaRes = await adapter.executeReadQuery(
    "SELECT name, pk FROM pragma_table_info(?, ?)",
    [tableInfo.pragmaTable, tableInfo.pragmaSchema],
  );
  let rows = pragmaRes.rows ?? [];
  if (
    rows.length === 0 &&
    !tableInfo.hasExplicitSchema &&
    tableInfo.pragmaSchema === "main"
  ) {
    try {
      const tempPragmaRes = await adapter.executeReadQuery(
        "SELECT name, pk FROM pragma_table_info(?, 'temp')",
        [tableInfo.pragmaTable],
      );
      if ((tempPragmaRes.rows?.length ?? 0) > 0) {
        rows = tempPragmaRes.rows ?? [];
        tableInfo.pragmaSchema = "temp";
        tableInfo.canonicalKey = `temp.${tableInfo.pragmaTable.toLowerCase()}`;
      }
    } catch {
      // Ignore temp fallback failure
    }
  }

  const colNames: string[] = [];
  const pkCols: { name: string; pk: number }[] = [];

  for (const r of rows) {
    const cName = typeof r["name"] === "string" ? r["name"] : "";
    const pkVal = typeof r["pk"] === "number" ? r["pk"] : Number(r["pk"] ?? 0);
    if (cName !== "") {
      colNames.push(cName);
      if (pkVal > 0 && cName.toLowerCase() !== expectedGeomCol.toLowerCase()) {
        pkCols.push({ name: cName, pk: pkVal });
      }
    }
  }

  if (
    colNames.length > 0 &&
    (avoidShadowedRowid ||
      !colNames.some((c) => c.toLowerCase() === expectedGeomCol.toLowerCase()))
  ) {
    try {
      const xinfoRes = await adapter.executeReadQuery(
        "SELECT name, pk, hidden FROM pragma_table_xinfo(?, ?)",
        [tableInfo.pragmaTable, tableInfo.pragmaSchema],
      );
      for (const xr of xinfoRes.rows ?? []) {
        const xName = typeof xr["name"] === "string" ? xr["name"] : "";
        const hiddenVal =
          typeof xr["hidden"] === "number"
            ? xr["hidden"]
            : Number(xr["hidden"] ?? 0);
        if (
          xName !== "" &&
          hiddenVal !== 1 &&
          !colNames.some((c) => c.toLowerCase() === xName.toLowerCase())
        ) {
          colNames.push(xName);
        }
      }
    } catch {
      // Ignore pragma_table_xinfo fallback failure
    }
  }

  if (
    colNames.length > 0 &&
    !colNames.some((c) => c.toLowerCase() === expectedGeomCol.toLowerCase())
  ) {
    throw new ResourceNotFoundError(
      `Column '${expectedGeomCol}' not found`,
      "COLUMN_NOT_FOUND",
      {
        resourceType: "column",
        resourceName: expectedGeomCol,
        suggestion:
          "Column not found. Use sqlite_describe_table to see available columns.",
      },
    );
  }

  pkCols.sort((x, y) => x.pk - y.pk);

  if (pkCols.length === 1 && pkCols[0] !== undefined) {
    const quotedPk = quoteSingleIdentifier(pkCols[0].name);
    return {
      exprForAlias: (a: string) => `${a}.${quotedPk}`,
    };
  }
  if (pkCols.length > 1) {
    return {
      exprForAlias: (a: string) =>
        `json_array(${pkCols.map((p) => `${a}.${quoteSingleIdentifier(p.name)}`).join(", ")})`,
    };
  }

  if (avoidShadowedRowid) {
    for (const candidate of ["_rowid_", "oid"]) {
      if (!colNames.some((c) => c.toLowerCase() === candidate)) {
        try {
          await adapter.executeReadQuery(
            `SELECT ${candidate} FROM ${tableInfo.sqlExpr} LIMIT 0`,
          );
          return {
            exprForAlias: (a: string) => `${a}.${candidate}`,
          };
        } catch {
          // Candidate pseudocolumn not available
        }
      }
    }
  }

  const idCol = colNames.find(
    (c) =>
      c.toLowerCase() === "id" ||
      (!avoidShadowedRowid && c.toLowerCase() === "rowid"),
  );
  if (idCol !== undefined) {
    const quotedId = quoteSingleIdentifier(idCol);
    return {
      exprForAlias: (a: string) => `${a}.${quotedId}`,
    };
  }

  if (allowRowidProbe) {
    try {
      await adapter.executeReadQuery(
        `SELECT rowid FROM ${tableInfo.sqlExpr} LIMIT 0`,
      );
      return {
        exprForAlias: (a: string) => `${a}.rowid`,
      };
    } catch {
      // Table or view does not support .rowid pseudocolumn
    }
  }

  const nonGeomCols = colNames.filter(
    (c) =>
      c.toLowerCase() !== expectedGeomCol.toLowerCase() &&
      (!avoidShadowedRowid || c.toLowerCase() !== "rowid"),
  );
  if (nonGeomCols.length === 1 && nonGeomCols[0] !== undefined) {
    const quotedCol = quoteSingleIdentifier(nonGeomCols[0]);
    return {
      exprForAlias: (a: string) => `${a}.${quotedCol}`,
    };
  }
  const keyCol = nonGeomCols.find((c) =>
    /(?:^|_)(?:id|key|code|uuid|name|label)$/i.test(c),
  );
  if (keyCol !== undefined) {
    const quotedKey = quoteSingleIdentifier(keyCol);
    return {
      exprForAlias: (a: string) => `${a}.${quotedKey}`,
    };
  }
  if (nonGeomCols.length > 1) {
    return {
      exprForAlias: (a: string) =>
        `json_array(${nonGeomCols.map((c) => `${a}.${quoteSingleIdentifier(c)}`).join(", ")})`,
    };
  }

  const quotedGeom = quoteSingleIdentifier(expectedGeomCol);
  return {
    exprForAlias: (a: string) => `AsText(${a}.${quotedGeom})`,
  };
}
