/**
 * Explicit Schema Target Resolution for sqlite_stats_summary
 *
 * Validates explicit `schema`/`database`/`db`/`alias` parameters (`DATABASE_NOT_FOUND`,
 * `INVALID_IDENTIFIER`, cross-schema `TABLE_NOT_FOUND`) and resolves dotted `table.column`
 * column lists against the requested SQLite database schema.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  getAttachedDatabaseNames,
  validateAdminSchemaIdentifier,
} from "../admin/helpers.js";
import { checkTableExistsInSchema } from "../performance/indexes.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "./basic-count-target.js";
import { splitDottedTableColumn } from "./helpers.js";

export function fmtIdentifierPart(raw: string): string {
  const clean = unquoteIdentifier(raw.trim());
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(clean)
    ? clean
    : quoteSingleIdentifier(clean);
}

export async function resolveSummaryExplicitSchemaTarget(
  adapter: SqliteAdapter,
  schemaInput: string,
  initialTable: string,
  initialColumns: string[] | undefined,
): Promise<{
  tableName: string;
  outputTableName: string;
  tableCheck: { schema: string; table: string };
  effectiveColumns: string[] | undefined;
}> {
  const rawSchema = validateAdminSchemaIdentifier(schemaInput);
  const parsedTbl = parseTableReference(initialTable);
  if (
    parsedTbl.schema !== undefined &&
    parsedTbl.schema !== "" &&
    parsedTbl.schema.toLowerCase() !== rawSchema.toLowerCase()
  ) {
    const dbNames = await getAttachedDatabaseNames(adapter);
    const tblPrefixDb = dbNames.find(
      (d) => d.toLowerCase() === parsedTbl.schema?.toLowerCase(),
    );
    const explicitDb = dbNames.find(
      (d) => d.toLowerCase() === rawSchema.toLowerCase(),
    );
    if (tblPrefixDb !== undefined && explicitDb === undefined) {
      const existsInPrefixDb = await checkTableExistsInSchema(
        adapter,
        tblPrefixDb,
        parsedTbl.table,
      );
      if (existsInPrefixDb !== undefined) {
        throw new ResourceNotFoundError(
          `Table '${initialTable}' does not exist in schema '${rawSchema}'`,
          "TABLE_NOT_FOUND",
        );
      }
    }
  }

  let tableName = initialTable;
  let effectiveColumns = initialColumns;
  let tableCheck: { schema: string; table: string };

  try {
    const explicitTarget = await resolveExplicitStatsSchemaTarget(
      adapter,
      schemaInput,
      tableName,
      effectiveColumns === undefined ? undefined : "__has_cols__",
    );
    tableName = explicitTarget.effectiveTable;
    tableCheck = explicitTarget.tableCheck;
    if (
      effectiveColumns === undefined &&
      explicitTarget.effectiveColumn !== undefined
    ) {
      effectiveColumns = [explicitTarget.effectiveColumn];
    }
  } catch (schemaErr: unknown) {
    if (
      effectiveColumns !== undefined &&
      tableName.includes(".") &&
      schemaErr instanceof ResourceNotFoundError &&
      schemaErr.code === "TABLE_NOT_FOUND"
    ) {
      const split =
        (await resolveDottedWithOptionalSchema(
          adapter,
          tableName,
          schemaInput,
        )) ??
        splitDottedTableColumn(tableName) ??
        splitDottedTableColumn(unquoteIdentifier(tableName));
      if (split !== null) {
        const splitTarget = await resolveExplicitStatsSchemaTarget(
          adapter,
          schemaInput,
          split.table,
          split.column,
        );
        tableName = splitTarget.effectiveTable;
        tableCheck = splitTarget.tableCheck;
        effectiveColumns = [split.column, ...effectiveColumns];
      } else {
        throw schemaErr;
      }
    } else {
      throw schemaErr;
    }
  }

  const outputTableName =
    tableCheck.schema.toLowerCase() === "main"
      ? tableCheck.table
      : `${fmtIdentifierPart(tableCheck.schema)}.${fmtIdentifierPart(tableCheck.table)}`;
  return { tableName, outputTableName, tableCheck, effectiveColumns };
}
