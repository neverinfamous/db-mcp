/**
 * Input & Target Resolution for sqlite_stats_sample
 *
 * Validates inputs via `StatsSampleValidationSchema`, enforces explicit `schema`
 * validation (`DATABASE_NOT_FOUND` / `INVALID_IDENTIFIER` / cross-schema
 * `TABLE_NOT_FOUND`), handles DB-aware dotted `table.column` splitting and
 * attached-DB / swapped positional recovery, and validates `strataColumn`.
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
import { INVALID_STATS_INPUT } from "../../schemas/stats/basic-count-preprocess.js";
import { isUnsetIdent } from "../../schemas/stats/percentile-corr-coercion.js";
import {
  StatsSampleValidationSchema,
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

function fmtSampleIdentifierPart(raw: string): string {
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

export async function resolveSampleInputAndTarget(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  input: StatsSampleInput;
  outputTableName: string;
  tableCheck: { schema: string; table: string };
  resolvedStrataCol: string | undefined;
}> {
  const pre = preprocessSamplePreSplit(params);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    StatsSampleValidationSchema.parse(params);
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

  const input = StatsSampleValidationSchema.parse(rec);
  let tableCheck: { schema: string; table: string };
  let outputTableName: string;

  if (input.schema !== undefined) {
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        adapter,
        input.schema,
        input.table,
        input.strataColumn,
      );
      input.table = explicitTarget.effectiveTable;
      tableCheck = explicitTarget.tableCheck;
      if (explicitTarget.effectiveColumn !== undefined) {
        if (
          input.strataColumn === undefined &&
          input.method !== "stratified" &&
          input.selectColumns === undefined
        ) {
          input.selectColumns = [explicitTarget.effectiveColumn];
        } else {
          input.strataColumn = explicitTarget.effectiveColumn;
        }
      }
      outputTableName =
        tableCheck.schema.toLowerCase() === "main"
          ? tableCheck.table
          : `${fmtSampleIdentifierPart(tableCheck.schema)}.${fmtSampleIdentifierPart(tableCheck.table)}`;
    } catch (schemaErr: unknown) {
      if (
        unsplitTableCandidate !== undefined &&
        schemaErr instanceof ResourceNotFoundError &&
        schemaErr.code === "TABLE_NOT_FOUND"
      ) {
        let unsplitExists = false;
        try {
          await resolveExplicitStatsSchemaTarget(
            adapter,
            input.schema,
            unsplitTableCandidate,
            "*",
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
  } else {
    try {
      tableCheck = await validateTableExists(adapter, input.table);
    } catch (err: unknown) {
      if (unsplitTableCandidate !== undefined) {
        let unsplitExists = false;
        try {
          await validateTableExists(adapter, unsplitTableCandidate);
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
            );
            input.table = swappedSchemaTable;
          } catch {
            // fall through
          }
        }
        if (!recoveredCheck) {
          const split = splitSampleTargetWithOuterUnwrap(input.table);
          if (split !== null) {
            if (
              input.strataColumn === undefined &&
              input.method === "stratified"
            ) {
              try {
                recoveredCheck = await validateTableExists(
                  adapter,
                  split.table,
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
              const cleanTrailingSchema = unquoteIdentifier(
                split.column.trim(),
              );
              if (
                innerSplit !== null &&
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTrailingSchema)
              ) {
                const schemaTableCandidate = `${cleanTrailingSchema}.${innerSplit.table}`;
                try {
                  recoveredCheck = await validateTableExists(
                    adapter,
                    schemaTableCandidate,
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
            tableCheck = await validateTableExists(adapter, candidateTable);
            input.table = candidateTable;
            Reflect.deleteProperty(input, "strataColumn");
          } catch {
            const swappedTable = `${unquoteIdentifier(rawStrata.trim())}.${input.table.trim()}`;
            try {
              tableCheck = await validateTableExists(adapter, swappedTable);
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
              tableCheck = await validateTableExists(adapter, candidateTable);
              input.table = candidateTable;
              input.strataColumn = splitStrata.column;
            } catch {
              throw err;
            }
          } else if (input.selectColumns?.length === 1) {
            const singleSelect = input.selectColumns[0] ?? "";
            const candidateTable = `${cleanSchemaCandidate}.${rawStrata.trim()}`;
            try {
              tableCheck = await validateTableExists(adapter, candidateTable);
              input.table = candidateTable;
              input.strataColumn = singleSelect;
              Reflect.deleteProperty(input, "selectColumns");
            } catch {
              const swappedTable = `${unquoteIdentifier(rawStrata.trim())}.${input.table.trim()}`;
              try {
                tableCheck = await validateTableExists(adapter, swappedTable);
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
          tableCheck = await validateTableExists(adapter, candidateTable);
          input.table = candidateTable;
          Reflect.deleteProperty(input, "selectColumns");
        } catch {
          const swappedTable = `${unquoteIdentifier(singleSelect)}.${input.table.trim()}`;
          try {
            tableCheck = await validateTableExists(adapter, swappedTable);
            input.table = swappedTable;
            Reflect.deleteProperty(input, "selectColumns");
          } catch {
            throw err;
          }
        }
      } else {
        throw err;
      }
    }
    outputTableName = input.table;
  }

  let resolvedStrataCol: string | undefined;
  if (input.method === "stratified") {
    if (input.strataColumn === undefined || input.strataColumn === "") {
      throw new ValidationError(
        "strataColumn is required when method is 'stratified'",
        "VALIDATION_ERROR",
      );
    }
    try {
      resolvedStrataCol = await validateColumnExists(
        adapter,
        input.table,
        input.strataColumn,
      );
    } catch (strataErr: unknown) {
      const cleanStrataSchema = unquoteIdentifier(input.strataColumn.trim());
      if (
        input.schema === undefined &&
        input.selectColumns?.length === 1 &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanStrataSchema)
      ) {
        const swappedTable = `${cleanStrataSchema}.${tableCheck.table}`;
        try {
          tableCheck = await validateTableExists(adapter, swappedTable);
          input.table = swappedTable;
          outputTableName = swappedTable;
          const nextStrata = input.selectColumns[0] ?? "";
          input.strataColumn = nextStrata;
          Reflect.deleteProperty(input, "selectColumns");
          resolvedStrataCol = await validateColumnExists(
            adapter,
            input.table,
            nextStrata,
          );
        } catch {
          throw strataErr;
        }
      } else {
        throw strataErr;
      }
    }
  }

  return { input, outputTableName, tableCheck, resolvedStrataCol };
}
