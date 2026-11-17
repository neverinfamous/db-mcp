/**
 * Code Mode input preparation and table/schema/column recovery helpers for
 * `sqlite_stats_sample`.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { INVALID_STATS_INPUT } from "../../schemas/stats/basic-count-direct-preprocess.js";
import { isUnsetIdent } from "../../schemas/stats/percentile-corr-coercion.js";
import {
  StatsSampleCodeModePostPreprocessSchema,
  StatsSampleCodeModeValidationSchema,
  preprocessSampleInput,
  preprocessSamplePreSplit,
  type StatsSampleInput,
} from "../../schemas/stats.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "./basic-count-target.js";
import {
  splitDottedTableColumn,
  validateColumnExists,
  validateTableExists,
} from "./helpers.js";

export function fmtSampleIdentifierPart(raw: string): string {
  const clean = unquoteIdentifier(raw.trim());
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(clean)
    ? clean
    : quoteSingleIdentifier(clean);
}

export function splitSampleTargetWithOuterUnwrap(
  val: string,
): { table: string; column: string } | null {
  const direct =
    splitDottedTableColumn(val) ??
    splitDottedTableColumn(unquoteIdentifier(val));
  if (
    direct !== null &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(direct.table.trim()) &&
    /^["'`[].*["'`\]]$/.test(direct.column.trim())
  ) {
    const inner = splitDottedTableColumn(unquoteIdentifier(direct.column));
    if (inner !== null) {
      return {
        table: `${direct.table}.${inner.table}`,
        column: inner.column,
      };
    }
  }
  return direct;
}

/**
 * Prepare and validate Code Mode inputs for `sqlite_stats_sample`.
 */
export async function prepareCodeModeSampleCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  input: StatsSampleInput;
  unsplitTableCandidate: string | undefined;
}> {
  const pre = preprocessSamplePreSplit(params);
  if (pre === INVALID_STATS_INPUT) {
    throw new ValidationError(
      "Invalid statsSample parameters: expected plain object with valid values",
      "VALIDATION_ERROR",
    );
  }
  if (!isRecord(pre)) {
    StatsSampleCodeModeValidationSchema.parse(params);
    throw new ValidationError(
      "Invalid statsSample parameters",
      "VALIDATION_ERROR",
    );
  }

  const rec: Record<string, unknown> = { ...pre };
  let unsplitTableCandidate: string | undefined;
  const isMissingTbl = isUnsetIdent(rec["table"]);
  const rawTblStr = typeof rec["table"] === "string" ? rec["table"] : "";
  const isSchemaOnlyTbl =
    rawTblStr !== "" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(rawTblStr.trim()).trim());

  if (
    (isMissingTbl || isSchemaOnlyTbl) &&
    typeof rec["strataColumn"] === "string"
  ) {
    const schemaHint = isSchemaOnlyTbl ? rawTblStr : rec["schema"];
    const dbSplit = await resolveDottedWithOptionalSchema(
      adapter,
      rec["strataColumn"],
      schemaHint,
      true,
    );
    const split =
      dbSplit ?? splitSampleTargetWithOuterUnwrap(rec["strataColumn"]);
    if (
      split !== null &&
      (!isSchemaOnlyTbl ||
        !/^(?:main|temp)$/i.test(unquoteIdentifier(split.table.trim()).trim()))
    ) {
      if (isMissingTbl) {
        unsplitTableCandidate = rec["strataColumn"];
      }
      if (isSchemaOnlyTbl && isUnsetIdent(rec["schema"])) {
        rec["schema"] = rawTblStr;
      }
      rec["table"] = split.table;
      rec["strataColumn"] = split.column;
    }
  }

  const expanded = preprocessSampleInput(rec);
  if (expanded === INVALID_STATS_INPUT) {
    throw new ValidationError(
      "Invalid statsSample parameters: expected plain object with valid values",
      "VALIDATION_ERROR",
    );
  }
  const input = StatsSampleCodeModePostPreprocessSchema.parse(expanded);
  return { input, unsplitTableCandidate };
}

/**
 * Recover explicit-schema lookup errors in Code Mode when `strataColumn` was split.
 */
export async function recoverSampleExplicitSchemaErr(
  adapter: SqliteAdapter,
  schemaInput: string,
  unsplitTableCandidate: string | undefined,
  schemaErr: unknown,
): Promise<never> {
  if (
    unsplitTableCandidate !== undefined &&
    schemaErr instanceof ResourceNotFoundError &&
    schemaErr.code === "TABLE_NOT_FOUND"
  ) {
    let unsplitExists = false;
    try {
      await resolveExplicitStatsSchemaTarget(
        adapter,
        schemaInput,
        unsplitTableCandidate,
        "*",
        true,
      );
      unsplitExists = true;
    } catch {
      // ignore
    }
    if (unsplitExists) {
      throw new ValidationError(
        "table: Invalid input: expected string, received undefined",
        "VALIDATION_ERROR",
      );
    }
  }
  throw schemaErr;
}

/**
 * Recover table lookup failures in Code Mode for dotted / swapped / attached DB targets.
 */
export async function recoverSampleTableLookup(
  adapter: SqliteAdapter,
  input: StatsSampleInput,
  unsplitTableCandidate: string | undefined,
  err: unknown,
): Promise<{ schema: string; table: string }> {
  if (unsplitTableCandidate !== undefined) {
    let unsplitExists = false;
    try {
      await validateTableExists(adapter, unsplitTableCandidate, true);
      unsplitExists = true;
    } catch {
      // ignore
    }
    if (unsplitExists) {
      throw new ValidationError(
        "table: Invalid input: expected string, received undefined",
        "VALIDATION_ERROR",
      );
    }
  }

  let tableCheck: { schema: string; table: string } | undefined;
  const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());

  if (input.table.includes(".")) {
    const parsedFailed = parseTableReference(input.table);
    let recoveredCheck: { schema: string; table: string } | undefined;
    if (
      parsedFailed.schema !== undefined &&
      parsedFailed.schema !== "" &&
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(parsedFailed.table)
    ) {
      const swappedTablePart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
        parsedFailed.schema,
      )
        ? parsedFailed.schema
        : quoteSingleIdentifier(parsedFailed.schema);
      const swappedSchemaTable = `${parsedFailed.table}.${swappedTablePart}`;
      try {
        recoveredCheck = await validateTableExists(
          adapter,
          swappedSchemaTable,
          true,
        );
        input.table = swappedSchemaTable;
      } catch {
        // fall through
      }
    }
    if (!recoveredCheck) {
      const split = splitSampleTargetWithOuterUnwrap(input.table);
      if (split !== null) {
        if (input.strataColumn === undefined && input.method === "stratified") {
          try {
            recoveredCheck = await validateTableExists(
              adapter,
              split.table,
              true,
            );
            input.table = split.table;
            input.strataColumn = split.column;
          } catch {
            // fall through
          }
        }
        if (
          !recoveredCheck &&
          input.strataColumn !== undefined &&
          input.strataColumn.trim() !== ""
        ) {
          const cleanStrataSchema = unquoteIdentifier(
            input.strataColumn.trim(),
          );
          if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanStrataSchema)) {
            const schemaTableCandidate = `${cleanStrataSchema}.${split.table}`;
            try {
              recoveredCheck = await validateTableExists(
                adapter,
                schemaTableCandidate,
                true,
              );
              input.table = schemaTableCandidate;
              input.strataColumn = split.column;
            } catch {
              // fall through
            }
          }
        }
        if (!recoveredCheck && split.table.includes(".")) {
          const innerSplit = splitSampleTargetWithOuterUnwrap(split.table);
          const cleanTrailingSchema = unquoteIdentifier(split.column.trim());
          if (
            innerSplit !== null &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTrailingSchema)
          ) {
            const schemaTableCandidate = `${cleanTrailingSchema}.${innerSplit.table}`;
            try {
              recoveredCheck = await validateTableExists(
                adapter,
                schemaTableCandidate,
                true,
              );
              input.table = schemaTableCandidate;
              input.strataColumn ??= innerSplit.column;
            } catch {
              // fall through
            }
          }
          if (!recoveredCheck && innerSplit !== null) {
            const dottedColCandidate = `${unquoteIdentifier(innerSplit.column)}.${unquoteIdentifier(split.column)}`;
            try {
              const tblCheck = await validateTableExists(
                adapter,
                innerSplit.table,
                true,
              );
              await validateColumnExists(
                adapter,
                innerSplit.table,
                dottedColCandidate,
              );
              recoveredCheck = tblCheck;
              input.table = innerSplit.table;
              if (
                input.strataColumn === undefined &&
                input.method === "stratified"
              ) {
                input.strataColumn = dottedColCandidate;
              }
            } catch {
              // fall through
            }
          }
        }
      }
    }
    if (!recoveredCheck) {
      throw err;
    }
    tableCheck = recoveredCheck;
  } else if (
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
    input.strataColumn !== undefined &&
    input.strataColumn.trim() !== ""
  ) {
    const rawStrata = input.strataColumn;
    if (input.method !== "stratified") {
      const candidateTable = `${cleanSchemaCandidate}.${rawStrata.trim()}`;
      try {
        tableCheck = await validateTableExists(adapter, candidateTable, true);
        input.table = candidateTable;
        Reflect.deleteProperty(input, "strataColumn");
      } catch {
        const swappedTable = `${unquoteIdentifier(rawStrata.trim())}.${input.table.trim()}`;
        try {
          tableCheck = await validateTableExists(adapter, swappedTable, true);
          input.table = swappedTable;
          Reflect.deleteProperty(input, "strataColumn");
        } catch {
          throw err;
        }
      }
    } else {
      const splitStrata = splitSampleTargetWithOuterUnwrap(rawStrata);
      if (splitStrata !== null) {
        const candidateTable = `${cleanSchemaCandidate}.${splitStrata.table.trim()}`;
        try {
          tableCheck = await validateTableExists(adapter, candidateTable, true);
          input.table = candidateTable;
          input.strataColumn = splitStrata.column;
        } catch {
          throw err;
        }
      } else if (input.selectColumns?.length === 1) {
        const singleSelect = input.selectColumns[0] ?? "";
        const candidateTable = `${cleanSchemaCandidate}.${rawStrata.trim()}`;
        try {
          tableCheck = await validateTableExists(adapter, candidateTable, true);
          input.table = candidateTable;
          input.strataColumn = singleSelect;
          Reflect.deleteProperty(input, "selectColumns");
        } catch {
          const swappedTable = `${unquoteIdentifier(rawStrata.trim())}.${input.table.trim()}`;
          try {
            tableCheck = await validateTableExists(adapter, swappedTable, true);
            input.table = swappedTable;
            input.strataColumn = singleSelect;
            Reflect.deleteProperty(input, "selectColumns");
          } catch {
            throw err;
          }
        }
      } else {
        throw err;
      }
    }
  } else if (
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
    input.selectColumns?.length === 1
  ) {
    const singleSelect = (input.selectColumns[0] ?? "").trim();
    const candidateTable = `${cleanSchemaCandidate}.${singleSelect}`;
    try {
      tableCheck = await validateTableExists(adapter, candidateTable, true);
      input.table = candidateTable;
      Reflect.deleteProperty(input, "selectColumns");
    } catch {
      const swappedTable = `${unquoteIdentifier(singleSelect)}.${input.table.trim()}`;
      try {
        tableCheck = await validateTableExists(adapter, swappedTable, true);
        input.table = swappedTable;
        Reflect.deleteProperty(input, "selectColumns");
      } catch {
        throw err;
      }
    }
  } else {
    throw err;
  }

  return tableCheck;
}

/**
 * Recover Code Mode stratified `strataColumn` lookup failure via swapped schema.table.
 */
export async function recoverSampleStrataErr(
  adapter: SqliteAdapter,
  input: StatsSampleInput,
  tableCheck: { schema: string; table: string },
  strataColumn: string,
  strataErr: unknown,
): Promise<{
  tableCheck: { schema: string; table: string };
  outputTableName: string;
  resolvedStrataCol: string;
}> {
  const cleanStrataSchema = unquoteIdentifier(strataColumn.trim());
  if (
    input.schema === undefined &&
    input.selectColumns?.length === 1 &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanStrataSchema)
  ) {
    const swappedTable = `${cleanStrataSchema}.${tableCheck.table}`;
    try {
      const swappedCheck = await validateTableExists(
        adapter,
        swappedTable,
        true,
      );
      input.table = swappedTable;
      const nextStrata = input.selectColumns[0] ?? "";
      input.strataColumn = nextStrata;
      Reflect.deleteProperty(input, "selectColumns");
      const resolvedStrataCol = await validateColumnExists(
        adapter,
        input.table,
        nextStrata,
      );
      return {
        tableCheck: swappedCheck,
        outputTableName: swappedTable,
        resolvedStrataCol,
      };
    } catch {
      throw strataErr;
    }
  }
  throw strataErr;
}
