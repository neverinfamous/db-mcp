/**
 * Text Validation & Phonetic Algorithm Resolution Helpers
 *
 * Resolves phonetic algorithms and table/column references for text validation,
 * regex, split, and formatting tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  VALID_PHONETIC_ALGORITHMS,
  splitUnquotedDots,
} from "./helpers-preprocess-core.js";
import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  getAttachedDatabaseNames,
  validateAdminSchemaIdentifier,
} from "../admin/helpers.js";
import {
  validateTableExists,
  validateColumnExists,
} from "./helpers-columns.js";
import { buildAttachedCandidateTable } from "./helpers-table-resolution.js";

export async function resolvePhoneticAlgorithm(
  adapter: SqliteAdapter,
  input: {
    table: string;
    column: string;
    search: string;
    algorithm: string;
  },
): Promise<string> {
  const algorithm = input.algorithm
    .trim()
    .replace(/^["'`]|["'`]$/g, "")
    .trim()
    .toLowerCase();
  if (
    !VALID_PHONETIC_ALGORITHMS.includes(
      algorithm as (typeof VALID_PHONETIC_ALGORITHMS)[number],
    ) &&
    parseTableReference(input.table).schema === undefined
  ) {
    const parsedCol = input.column.includes(".")
      ? parseTableReference(input.column)
      : undefined;
    const effectiveCol =
      parsedCol?.schema !== undefined &&
      parsedCol.table !== "" &&
      parsedCol.schema.toLowerCase() ===
        unquoteIdentifier(input.table.trim()).toLowerCase()
        ? parsedCol.table
        : input.column;
    try {
      const candidateTable = buildAttachedCandidateTable(
        input.table,
        effectiveCol,
      );
      const tableCheck = await validateTableExists(adapter, candidateTable);
      input.table = tableCheck.table.includes(".")
        ? tableCheck.schema !== "" &&
          !["main", "temp"].includes(tableCheck.schema.toLowerCase())
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table)
        : candidateTable;
      input.column = input.search;
      input.search = input.algorithm;
      input.algorithm = "soundex";
      return "soundex";
    } catch {
      try {
        const cleanColSchema = unquoteIdentifier(effectiveCol.trim());
        const dbListCol = await adapter.executeReadQuery(
          "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
          [cleanColSchema],
        );
        if ((dbListCol.rows ?? []).length > 0) {
          const swappedTable = buildAttachedCandidateTable(
            cleanColSchema,
            input.table,
          );
          await validateTableExists(adapter, swappedTable);
          input.table = swappedTable;
          input.column = input.search;
          input.search = input.algorithm;
          input.algorithm = "soundex";
          return "soundex";
        }
      } catch {
        // Keep original algorithm so ValidationError is thrown
      }
    }
  } else if (
    !VALID_PHONETIC_ALGORITHMS.includes(
      algorithm as (typeof VALID_PHONETIC_ALGORITHMS)[number],
    )
  ) {
    try {
      const multiDotName = `${unquoteIdentifier(input.table.trim())}.${unquoteIdentifier(input.column.trim())}`;
      const multiDotTable = quoteSingleIdentifier(multiDotName);
      const tableCheck = await validateTableExists(adapter, multiDotTable);
      input.table =
        tableCheck.schema !== "" &&
        !["main", "temp"].includes(tableCheck.schema.toLowerCase())
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table);
      input.column = input.search;
      input.search = input.algorithm;
      input.algorithm = "soundex";
      return "soundex";
    } catch {
      // Keep original algorithm so ValidationError is thrown
    }
  }
  return algorithm;
}

export async function resolveTextValidateTableExists(
  adapter: SqliteAdapter,
  input: {
    table: string;
    column: string;
    pattern?: string | undefined;
    flags?: string | undefined;
    delimiter?: string | undefined;
    whereClause?: string | undefined;
    trim?: boolean | undefined;
    limit?: number | undefined;
  },
): Promise<{ schema: string; table: string }> {
  try {
    return await validateTableExists(adapter, input.table);
  } catch (err: unknown) {
    let parsedTbl = parseTableReference(input.table);
    if (
      parsedTbl.schema === undefined &&
      input.table.includes(".") &&
      unquoteIdentifier(input.table.trim()) !== input.table.trim()
    ) {
      parsedTbl = parseTableReference(unquoteIdentifier(input.table.trim()));
    }
    if (parsedTbl.schema === undefined && input.column.includes(".")) {
      try {
        let parsedCol = parseTableReference(input.column);
        if (
          parsedCol.schema === undefined &&
          unquoteIdentifier(input.column.trim()) !== input.column.trim()
        ) {
          parsedCol = parseTableReference(
            unquoteIdentifier(input.column.trim()),
          );
        }
        if (parsedCol.schema !== undefined && parsedCol.table !== "") {
          const candidateTable = buildAttachedCandidateTable(
            input.table,
            parsedCol.schema,
          );
          const tableCheck = await validateTableExists(adapter, candidateTable);
          input.table = candidateTable;
          input.column = parsedCol.table;
          return tableCheck;
        }
      } catch {
        try {
          const cleanCol = unquoteIdentifier(input.column.trim());
          const colParts = splitUnquotedDots(cleanCol).filter((p) => p !== "");
          if (colParts.length >= 2) {
            const tablePart = colParts.slice(0, -1).join(".");
            const colPart = colParts[colParts.length - 1] ?? "";
            if (tablePart !== "" && colPart !== "") {
              const candidateTable = buildAttachedCandidateTable(
                input.table,
                tablePart,
              );
              const tableCheck = await validateTableExists(
                adapter,
                candidateTable,
              );
              input.table = candidateTable;
              input.column = colPart;
              return tableCheck;
            }
          }
        } catch {
          // Fall through
        }
      }
    } else if (
      parsedTbl.schema === undefined &&
      typeof input.pattern === "string" &&
      input.flags !== undefined
    ) {
      try {
        const candidateTable = buildAttachedCandidateTable(
          input.table,
          input.column,
        );
        const tableCheck = await validateTableExists(adapter, candidateTable);
        await validateColumnExists(adapter, candidateTable, input.pattern);
        const shiftedPattern = input.flags;
        input.table = candidateTable;
        input.column = input.pattern;
        input.pattern = shiftedPattern;
        delete input.flags;
        return tableCheck;
      } catch {
        // Fall through
      }
    } else if (
      parsedTbl.schema === undefined &&
      typeof input.delimiter === "string"
    ) {
      try {
        const candidateTable = buildAttachedCandidateTable(
          input.table,
          input.column,
        );
        const tableCheck = await validateTableExists(adapter, candidateTable);
        await validateColumnExists(adapter, candidateTable, input.delimiter);
        const shiftedCol = input.delimiter;
        if (typeof input.whereClause === "string") {
          input.delimiter = input.whereClause;
          delete input.whereClause;
        } else if (input.trim === true) {
          input.delimiter = "true";
          input.trim = false;
        } else if (input.limit !== undefined && input.limit !== 100) {
          input.delimiter = String(input.limit);
          input.limit = 100;
        }
        input.table = candidateTable;
        input.column = shiftedCol;
        return tableCheck;
      } catch {
        // Fall through
      }
    } else if (parsedTbl.schema !== undefined && parsedTbl.schema !== "") {
      try {
        const dbList = await adapter.executeReadQuery(
          "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
          [parsedTbl.table],
        );
        if ((dbList.rows ?? []).length > 0) {
          const swappedTable = buildAttachedCandidateTable(
            parsedTbl.table,
            parsedTbl.schema,
          );
          const tableCheck = await validateTableExists(adapter, swappedTable);
          input.table = swappedTable;
          return tableCheck;
        }
      } catch {
        // Fall through
      }
      try {
        const cleanColSchema = unquoteIdentifier(input.column.trim());
        const dbListCol = await adapter.executeReadQuery(
          "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
          [cleanColSchema],
        );
        if ((dbListCol.rows ?? []).length > 0) {
          try {
            const candidateTable = buildAttachedCandidateTable(
              cleanColSchema,
              parsedTbl.schema,
            );
            const tableCheck = await validateTableExists(
              adapter,
              candidateTable,
            );
            input.table = candidateTable;
            input.column = parsedTbl.table;
            return tableCheck;
          } catch {
            const cleanTbl = unquoteIdentifier(input.table.trim());
            const tblParts = splitUnquotedDots(cleanTbl).filter(
              (p) => p !== "",
            );
            if (tblParts.length >= 2) {
              const tablePart = tblParts.slice(0, -1).join(".");
              const colPart = tblParts[tblParts.length - 1] ?? "";
              if (tablePart !== "" && colPart !== "") {
                const candidateTable = buildAttachedCandidateTable(
                  cleanColSchema,
                  tablePart,
                );
                const tableCheck = await validateTableExists(
                  adapter,
                  candidateTable,
                );
                input.table = candidateTable;
                input.column = colPart;
                return tableCheck;
              }
            }
          }
        }
      } catch {
        // Fall through
      }
      if (typeof input.delimiter === "string") {
        const cleanedDelim = input.delimiter
          .trim()
          .replace(/^["'`]+|["'`]+$/g, "")
          .trim();
        const isNumStr = /^[+-]?\d+$/.test(cleanedDelim);
        const isBoolStr = /^(?:true|false|1|0|yes|no|on|off)$/i.test(
          cleanedDelim,
        );
        if (isNumStr || isBoolStr) {
          try {
            const tableCheck = await validateTableExists(
              adapter,
              parsedTbl.schema,
            );
            await validateColumnExists(
              adapter,
              parsedTbl.schema,
              parsedTbl.table,
            );
            if (isNumStr && (input.limit === undefined || input.limit === 100)) {
              const numVal = Number(cleanedDelim);
              if (numVal >= 1 && numVal <= 10000) {
                input.limit = numVal;
              }
            } else if (isBoolStr && !input.trim) {
              input.trim = /^(?:true|1|yes|on)$/i.test(cleanedDelim);
            }
            input.delimiter = input.column;
            input.table = parsedTbl.schema;
            input.column = parsedTbl.table;
            return tableCheck;
          } catch {
            // Fall through
          }
        }
      }
      if (typeof input.pattern === "string" && input.flags === undefined) {
        const cleanedFlags = input.pattern
          .trim()
          .replace(/^["'`]+|["'`]+$/g, "")
          .trim();
        if (
          /^[gimsuy]+$/.test(cleanedFlags) ||
          ("includeRowData" in input && cleanedFlags !== "")
        ) {
          try {
            const tableCheck = await validateTableExists(
              adapter,
              parsedTbl.schema,
            );
            await validateColumnExists(
              adapter,
              parsedTbl.schema,
              parsedTbl.table,
            );
            input.flags = cleanedFlags;
            input.pattern = input.column;
            input.table = parsedTbl.schema;
            input.column = parsedTbl.table;
            return tableCheck;
          } catch {
            // Fall through
          }
        }
      }
      const rawTblUnquoted = unquoteIdentifier(input.table.trim());
      const tblDotParts = splitUnquotedDots(rawTblUnquoted).filter(
        (p) => p !== "",
      );
      if (tblDotParts.length >= 2) {
        const cleanOrigCol = unquoteIdentifier(input.column.trim());
        const origColSuffix = cleanOrigCol
          .toLowerCase()
          .startsWith(`${rawTblUnquoted.toLowerCase()}.`)
          ? unquoteIdentifier(cleanOrigCol.slice(rawTblUnquoted.length + 1))
          : cleanOrigCol;
        for (let idx = tblDotParts.length - 1; idx >= 1; idx--) {
          const candidateTbl = tblDotParts.slice(0, idx).join(".");
          const colPrefix = tblDotParts
            .slice(idx)
            .map((p) => unquoteIdentifier(p))
            .join(".");
          const candidateCol = `${colPrefix}.${origColSuffix}`;
          try {
            const tableCheck = await validateTableExists(adapter, candidateTbl);
            await validateColumnExists(adapter, candidateTbl, candidateCol);
            input.table = candidateTbl;
            input.column = quoteSingleIdentifier(candidateCol);
            return tableCheck;
          } catch {
            // Try next split point
          }
        }
      }
    }
    throw err;
  }
}

/**
 * Validate an explicit `schema` alias against attached databases before
 * delegating table resolution, converting missing explicit schemas to
 * `DATABASE_NOT_FOUND` rather than falling back to `main` or swapping.
 */
export async function resolveTextSchemaTarget(
  adapter: SqliteAdapter,
  schema: string | undefined,
  resolveFallback: () => Promise<{ schema: string; table: string }>,
): Promise<{ schema: string; table: string }> {
  if (schema === undefined) {
    return await resolveFallback();
  }

  const rawSchema = validateAdminSchemaIdentifier(schema);
  const dbNames = await getAttachedDatabaseNames(adapter);
  const matchedDb = dbNames.find(
    (d) => d.toLowerCase() === rawSchema.toLowerCase(),
  );
  if (matchedDb !== undefined) {
    return await resolveFallback();
  }

  try {
    return await resolveFallback();
  } catch (err: unknown) {
    if (
      err instanceof ResourceNotFoundError &&
      err.code === "TABLE_NOT_FOUND"
    ) {
      throw new ResourceNotFoundError(
        `Database schema '${rawSchema}' does not exist`,
        "DATABASE_NOT_FOUND",
        {
          suggestion:
            "Use 'main', 'temp', or an attached database alias from PRAGMA database_list.",
          details: { resourceType: "database", resourceName: rawSchema },
        },
      );
    }
    throw err;
  }
}

/**
 * Validate explicit `schema` (if provided) and resolve table existence for
 * regex and split text tools.
 */
export async function resolveTextTableTarget(
  adapter: SqliteAdapter,
  input: Parameters<typeof resolveTextValidateTableExists>[1] & {
    schema?: string | undefined;
  },
): Promise<{ schema: string; table: string }> {
  return resolveTextSchemaTarget(adapter, input.schema, () =>
    resolveTextValidateTableExists(adapter, input),
  );
}
