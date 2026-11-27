/**
 * JSON Operations Mutation Shared Helpers
 *
 * Target validation, STRICT affinity checks, OCC version enforcement, and Map
 * conversion helpers shared across json_set, json_remove, and json_array_append.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { quoteTableColumn } from "../core/convenience.js";
import { assertMutableTableTarget } from "../table-validation.js";
import { resolveValidatedColumnAndConditions } from "./helpers.js";
import {
  resolveExpectedVersionWhere,
  supportsJsonValidMode9,
} from "../json-helpers/write-helpers.js";

export { resolveExpectedVersionWhere, supportsJsonValidMode9 };

export function mapEntriesToRecord(
  mapVal: Map<unknown, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of mapVal) {
    Object.defineProperty(out, String(k), {
      value: v,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return out;
}

async function checkMutationTableAndStrictColumn(
  adapter: SqliteAdapter,
  resolvedTarget: { table: string; schema: string },
  safeColumn: string,
  tableTypeVerb: "modify" | "remove",
): Promise<boolean> {
  const tableTypeInfo = await adapter.executeReadQuery(
    "SELECT type, strict FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
    [resolvedTarget.table, resolvedTarget.schema],
  );
  const resolvedTableRow = tableTypeInfo.rows?.[0];
  const tableType = resolvedTableRow?.["type"];
  if (tableType === "virtual" || tableType === "shadow") {
    const prep = tableTypeVerb === "remove" ? "from" : "in";
    throw new ValidationError(
      `Cannot ${tableTypeVerb} JSON ${prep} a ${tableType} table`,
      "VALIDATION_ERROR",
    );
  }

  const isStrict = Number(resolvedTableRow?.["strict"] ?? 0) === 1;
  const colXInfo = await adapter.executeReadQuery(
    "SELECT type, hidden FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?)",
    [resolvedTarget.table, resolvedTarget.schema, unquoteIdentifier(safeColumn)],
  );
  const colInfoRow = colXInfo.rows?.[0];
  const colHidden = Number(colInfoRow?.["hidden"] ?? 0);
  if (colHidden === 2 || colHidden === 3) {
    throw new ValidationError(
      `Cannot update generated column '${unquoteIdentifier(safeColumn)}'`,
      "VALIDATION_ERROR",
    );
  }

  const colDeclaredType =
    isStrict && typeof colInfoRow?.["type"] === "string"
      ? colInfoRow["type"].trim().toUpperCase()
      : "";
  if (isStrict && colDeclaredType !== "") {
    if (
      colDeclaredType === "INT" ||
      colDeclaredType === "INTEGER" ||
      colDeclaredType === "REAL"
    ) {
      throw new ValidationError(
        `Cannot modify JSON in '${unquoteIdentifier(safeColumn)}' (${colDeclaredType}) in STRICT table '${resolvedTarget.table}'. STRICT numeric columns cannot store TEXT or BLOB JSON values.`,
        "VALIDATION_ERROR",
      );
    }
    if (colDeclaredType === "BLOB") {
      return true;
    }
  }
  return false;
}

/**
 * Validate column existence, OCC _version protection, virtual/shadow table restrictions,
 * generated column protection, and STRICT numeric/BLOB constraints for json-operations write tools.
 */
export async function resolveAndValidateJsonMutationTarget<
  T extends { column: string; isExpression?: boolean | undefined },
>(
  adapter: SqliteAdapter,
  rawTable: string,
  resolvedTarget: { table: string; safeTable: string; schema: string },
  rawColumn: string,
  conditions: T[] | undefined,
  tableTypeVerb: "modify" | "remove",
  isCodeMode = false,
): Promise<{
  safeColumn: string;
  normalizedConditions: T[] | undefined;
  isStrictBlobColumn: boolean;
}> {
  if (
    unquoteIdentifier(
      quoteTableColumn(rawColumn, resolvedTarget.table, resolvedTarget.schema),
    ).toLowerCase() === "_version"
  ) {
    throw new ValidationError(
      "Cannot manually update _version column. It is managed automatically by OCC triggers.",
      "VALIDATION_ERROR",
    );
  }

  await assertMutableTableTarget(
    adapter,
    resolvedTarget.schema,
    resolvedTarget.table,
    rawTable,
    tableTypeVerb,
  );

  const { safeColumn, normalizedConditions } =
    await resolveValidatedColumnAndConditions(
      adapter,
      rawTable,
      resolvedTarget,
      rawColumn,
      conditions,
      isCodeMode,
    );
  if (unquoteIdentifier(safeColumn).toLowerCase() === "_version") {
    throw new ValidationError(
      "Cannot manually update _version column. It is managed automatically by OCC triggers.",
      "VALIDATION_ERROR",
    );
  }

  const isStrictBlobColumn = await checkMutationTableAndStrictColumn(
    adapter,
    resolvedTarget,
    safeColumn,
    tableTypeVerb,
  );

  return { safeColumn, normalizedConditions, isStrictBlobColumn };
}
