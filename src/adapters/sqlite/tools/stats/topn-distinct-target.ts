/**
 * Target & Schema Resolution Helpers for sqlite_stats_top_n and sqlite_stats_distinct
 *
 * Pre-splits multi-dot `table.column` shorthands against live SQLite metadata,
 * validates explicit `schema`/`database`/`db`/`alias` parameters (`DATABASE_NOT_FOUND`,
 * `INVALID_IDENTIFIER`, cross-schema `TABLE_NOT_FOUND`), and delegates unqualified
 * target resolution to `resolveSingleColumnStatTarget`.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { unwrapSingleStatsValue } from "../../schemas/stats/basic-count-preprocess.js";
import {
  getAttachedDatabaseNames,
  validateAdminSchemaIdentifier,
} from "../admin/helpers.js";
import { checkTableExistsInSchema } from "../performance/indexes.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "./basic-count-target.js";
import { unwrapStatsTupleOrMapParams } from "./helpers.js";
import { resolveSingleColumnStatTarget } from "./single-column-target.js";

const TABLE_LOOKUP_KEYS = [
  "table",
  "tableName",
  "tbl",
  "name",
  "table_name",
] as const;

const COLUMN_LOOKUP_KEYS = [
  "column",
  "columnName",
  "col",
  "field",
  "valueColumn",
  "targetColumn",
  "column_name",
  "value_column",
  "target_column",
] as const;

const SCHEMA_LOOKUP_KEYS = ["schema", "database", "db", "alias"] as const;

const isSetVal = (v: unknown): v is Iterable<unknown> =>
  v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";

const isUnsetIdentStr = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" &&
    v
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim() === "");

function pickFirstNonBlankSingleCol(
  unwrappedRaw: Record<string, unknown>,
  keys: readonly string[],
): unknown {
  for (const k of keys) {
    const val = unwrapSingleStatsValue(unwrappedRaw[k]);
    if (!isUnsetIdentStr(val)) return val;
  }
  return undefined;
}

function normalizeTupleTableCandidate(rawTableVal: unknown): unknown {
  const maybeArr = isSetVal(rawTableVal)
    ? Array.from(rawTableVal)
    : rawTableVal;
  if (
    !Array.isArray(maybeArr) ||
    maybeArr.length !== 2 ||
    typeof maybeArr[0] !== "string" ||
    typeof maybeArr[1] !== "string"
  ) {
    return rawTableVal;
  }
  const t0 = maybeArr[0].trim();
  const t1 = maybeArr[1].trim();
  const u0 = unquoteIdentifier(t0).trim().toLowerCase();
  const u1 = unquoteIdentifier(t1).trim().toLowerCase();
  return ["main", "temp"].includes(u1) && !["main", "temp"].includes(u0)
    ? `${t1}.${t0}`
    : `${t0}.${t1}`;
}

export async function prepareSingleColumnCandidateParams(
  adapter: SqliteAdapter,
  params: unknown,
  methodName: "statsTopN" | "statsDistinct" | "statsFrequency",
  preprocessFn: (raw: unknown) => unknown,
): Promise<{
  unwrappedRaw: unknown;
  candidateParams: unknown;
  unsplitTableOrColumnInput: string | undefined;
}> {
  const unwrappedRaw = unwrapStatsTupleOrMapParams(params, methodName);
  let unsplitTableOrColumnInput: string | undefined;
  let candidateParams: unknown =
    isRecord(unwrappedRaw) && unwrappedRaw !== params ? unwrappedRaw : params;

  if (isRecord(unwrappedRaw)) {
    const rawTableVal = pickFirstNonBlankSingleCol(unwrappedRaw, TABLE_LOOKUP_KEYS);
    const rawCol = pickFirstNonBlankSingleCol(unwrappedRaw, COLUMN_LOOKUP_KEYS);
    const rawSchema = pickFirstNonBlankSingleCol(unwrappedRaw, SCHEMA_LOOKUP_KEYS);

    const effectiveRawTable =
      rawCol === undefined
        ? normalizeTupleTableCandidate(rawTableVal)
        : rawTableVal;
    const dottedRef =
      typeof effectiveRawTable === "string" &&
      rawCol === undefined &&
      effectiveRawTable.includes(".")
        ? effectiveRawTable
        : typeof rawCol === "string" &&
            effectiveRawTable === undefined &&
            rawCol.includes(".")
          ? rawCol
          : undefined;
    if (dottedRef !== undefined) {
      unsplitTableOrColumnInput = dottedRef;
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        dottedRef,
        rawSchema,
      );
      if (split !== null) {
        const pre = preprocessFn(candidateParams);
        if (isRecord(pre)) {
          candidateParams = { ...pre, table: split.table, column: split.column };
        }
      }
    }
  }

  return { unwrappedRaw, candidateParams, unsplitTableOrColumnInput };
}

function assertExplicitSchemaIdentifierSyntax(schemaInput: string): string {
  return validateAdminSchemaIdentifier(schemaInput);
}

async function resolveExplicitSingleColSchemaTarget(
  adapter: SqliteAdapter,
  initialTable: string,
  initialColumn: string,
  explicitSchema: string,
  unsplitTableOrColumnInput: string | undefined,
): Promise<{
  tableName: string;
  columnName: string;
  tableCheck: { schema: string; table: string };
}> {
  const rawSchema = assertExplicitSchemaIdentifierSyntax(explicitSchema);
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

  try {
    const explicitTarget = await resolveExplicitStatsSchemaTarget(
      adapter,
      explicitSchema,
      initialTable,
      initialColumn,
      true,
    );
    return {
      tableName: explicitTarget.effectiveTable,
      columnName: explicitTarget.effectiveColumn ?? initialColumn,
      tableCheck: explicitTarget.tableCheck,
    };
  } catch (schemaErr: unknown) {
    if (
      unsplitTableOrColumnInput !== undefined &&
      schemaErr instanceof ResourceNotFoundError &&
      schemaErr.code === "TABLE_NOT_FOUND"
    ) {
      let unsplitExists = false;
      try {
        await resolveExplicitStatsSchemaTarget(
          adapter,
          explicitSchema,
          unsplitTableOrColumnInput,
          "*",
          true,
        );
        unsplitExists = true;
      } catch {
        /* ignore */
      }
      if (unsplitExists) {
        throw new ValidationError(
          "column: Invalid input: expected string, received undefined",
        );
      }
    }
    throw schemaErr;
  }
}

export async function resolveValidatedSingleColumnTarget(
  adapter: SqliteAdapter,
  unwrappedRaw: unknown,
  parsedInput: Record<string, unknown>,
  initialTable: string,
  initialColumn: string,
  explicitSchema: string | undefined,
  unsplitTableOrColumnInput: string | undefined,
  limitKey: "n" | "limit",
  reparsePostPreprocess: (overrides: Record<string, unknown>) => void,
): Promise<{
  tableName: string;
  columnName: string;
  tableCheck: { schema: string; table: string };
  recoveredOrderDirection?: "asc" | "desc";
}> {
  if (explicitSchema !== undefined) {
    return resolveExplicitSingleColSchemaTarget(
      adapter,
      initialTable,
      initialColumn,
      explicitSchema,
      unsplitTableOrColumnInput,
    );
  }

  return resolveSingleColumnStatTarget(
    adapter,
    unwrappedRaw,
    parsedInput,
    initialTable,
    initialColumn,
    unsplitTableOrColumnInput,
    limitKey,
    reparsePostPreprocess,
  );
}
