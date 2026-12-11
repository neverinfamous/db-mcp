/**
 * Text Trim Tool Helpers
 *
 * Mode normalization, Code Mode schema/table/column shifting, and
 * result value formatting for `sqlite_text_trim`.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { extractDirectReplaceTrimDottedContext } from "../../schemas/text.js";
import { resolveDirectSingleColumnTarget } from "./regex-target.js";
import {
  VALID_TRIM_MODES,
  isOneOf,
  validateTableExists,
  resolveTextTableTarget,
  validateColumnExists,
  truncateSurrogateSafe,
  buildAttachedCandidateTable,
} from "./helpers.js";

export interface TrimMutableState {
  effectiveTable: string;
  effectiveColumn: string;
  effectiveCharacters: string | undefined;
  normalizedMode: string;
  schema: string | undefined;
  rawModeArg: string | undefined;
  rawOriginalModeInput: string | undefined;
}

export function normalizeTrimModeString(modeStr: string | undefined): string {
  const rawMode =
    modeStr !== undefined
      ? modeStr
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim()
          .toLowerCase()
          .replace(/[\s-]+/g, "_")
      : "both";
  return rawMode === "ltrim" ||
    rawMode === "start" ||
    rawMode === "leading" ||
    rawMode === "trim_start" ||
    rawMode === "trimstart" ||
    rawMode === "trim_left" ||
    rawMode === "trimleft"
    ? "left"
    : rawMode === "rtrim" ||
        rawMode === "end" ||
        rawMode === "trailing" ||
        rawMode === "trim_end" ||
        rawMode === "trimend" ||
        rawMode === "trim_right" ||
        rawMode === "trimright"
      ? "right"
      : rawMode === "trim" || rawMode === "all" || rawMode === "sides"
        ? "both"
        : rawMode;
}

async function tryShiftParsedTrimTable(
  adapter: SqliteAdapter,
  parsedTable: { schema: string; table: string },
  state: TrimMutableState,
): Promise<{ schema: string; table: string } | undefined> {
  const candidateMode = normalizeTrimModeString(state.effectiveColumn);
  if (!isOneOf(candidateMode, VALID_TRIM_MODES)) {
    return undefined;
  }

  let resolved: { schema: string; table: string } | undefined;
  let nextTable = parsedTable.schema;
  let nextCol = parsedTable.table;
  try {
    resolved = await validateTableExists(adapter, parsedTable.schema);
  } catch {
    const innerCol = parseTableReference(parsedTable.table);
    if (
      innerCol.schema === undefined ||
      innerCol.schema === "" ||
      innerCol.table === ""
    ) {
      return undefined;
    }
    try {
      nextTable = buildAttachedCandidateTable(
        parsedTable.schema,
        innerCol.schema,
      );
      nextCol = innerCol.table;
      resolved = await validateTableExists(adapter, nextTable);
    } catch {
      return undefined;
    }
  }

  state.effectiveTable = nextTable;
  state.effectiveColumn = nextCol;
  state.normalizedMode = candidateMode;
  if (
    state.rawOriginalModeInput !== undefined &&
    state.effectiveCharacters === undefined &&
    !isOneOf(
      normalizeTrimModeString(state.rawOriginalModeInput),
      VALID_TRIM_MODES,
    )
  ) {
    state.effectiveCharacters = state.rawOriginalModeInput;
  }
  return resolved;
}

async function tryShiftTrimSchemaTable(
  adapter: SqliteAdapter,
  state: TrimMutableState,
): Promise<{ schema: string; table: string } | undefined> {
  // [INVARIANT] Explicit `schema` forbids table.column shifting so
  // unknown schemas surface DATABASE_NOT_FOUND rather than TABLE_NOT_FOUND.
  if (state.schema !== undefined) {
    return undefined;
  }
  let parsedTable = parseTableReference(state.effectiveTable);
  if (
    parsedTable.schema === undefined &&
    unquoteIdentifier(state.effectiveTable.trim()) !== state.effectiveTable.trim()
  ) {
    const innerTbl = parseTableReference(
      unquoteIdentifier(state.effectiveTable.trim()),
    );
    if (innerTbl.schema !== undefined && innerTbl.schema !== "") {
      parsedTable = innerTbl;
    }
  }
  if (parsedTable.schema !== undefined) {
    return tryShiftParsedTrimTable(
      adapter,
      { schema: parsedTable.schema, table: parsedTable.table },
      state,
    );
  }
  if (state.rawOriginalModeInput === undefined) {
    return undefined;
  }

  const candidateTable = buildAttachedCandidateTable(
    state.effectiveTable,
    state.effectiveColumn,
  );
  let resolved: { schema: string; table: string } | undefined;
  let nextTable = candidateTable;
  try {
    resolved = await validateTableExists(adapter, candidateTable);
  } catch {
    try {
      const dbList = await adapter.executeReadQuery(
        "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
        [
          state.effectiveColumn
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim(),
        ],
      );
      if ((dbList.rows ?? []).length > 0) {
        nextTable = buildAttachedCandidateTable(
          state.effectiveColumn,
          state.effectiveTable,
        );
        resolved = await validateTableExists(adapter, nextTable);
      }
    } catch {
      return undefined;
    }
  }

  if (resolved === undefined) {
    return undefined;
  }
  state.effectiveTable = nextTable;
  state.effectiveColumn = state.rawOriginalModeInput;
  if (state.effectiveCharacters !== undefined) {
    const candidateMode = normalizeTrimModeString(state.effectiveCharacters);
    if (isOneOf(candidateMode, VALID_TRIM_MODES)) {
      state.normalizedMode = candidateMode;
      state.effectiveCharacters = undefined;
    } else {
      state.normalizedMode = "both";
    }
  } else {
    state.normalizedMode = "both";
  }
  return resolved;
}

export async function resolveTrimTarget(
  adapter: SqliteAdapter,
  params: unknown,
  state: TrimMutableState,
  isCodeMode: boolean,
): Promise<{ tableCheck: { schema: string; table: string }; resolvedCol: string }> {
  if (!isCodeMode) {
    if (!isOneOf(state.normalizedMode, VALID_TRIM_MODES)) {
      throw new ValidationError(
        `Invalid mode '${state.rawModeArg ?? ""}'. Must be one of: ${VALID_TRIM_MODES.join(", ")}`,
      );
    }
    const resolved = await resolveDirectSingleColumnTarget(
      adapter,
      params,
      {
        table: state.effectiveTable,
        column: state.effectiveColumn,
        schema: state.schema,
      },
      extractDirectReplaceTrimDottedContext,
      true,
    );
    state.effectiveTable = resolved.table;
    state.effectiveColumn = resolved.column;
    return { tableCheck: resolved.tableCheck, resolvedCol: resolved.resolvedCol };
  }

  let preValidatedTableCheck: { schema: string; table: string } | undefined;
  if (!isOneOf(state.normalizedMode, VALID_TRIM_MODES)) {
    preValidatedTableCheck = await tryShiftTrimSchemaTable(adapter, state);
  }
  if (!isOneOf(state.normalizedMode, VALID_TRIM_MODES)) {
    throw new ValidationError(
      `Invalid mode '${state.rawModeArg ?? ""}'. Must be one of: ${VALID_TRIM_MODES.join(", ")}`,
    );
  }

  let tableCheck: { schema: string; table: string };
  if (preValidatedTableCheck !== undefined) {
    tableCheck = preValidatedTableCheck;
  } else {
    const resolvedTarget = {
      table: state.effectiveTable,
      column: state.effectiveColumn,
      schema: state.schema,
    };
    try {
      tableCheck = await resolveTextTableTarget(adapter, resolvedTarget);
      state.effectiveTable = resolvedTarget.table;
      state.effectiveColumn = resolvedTarget.column;
    } catch (err: unknown) {
      const shifted = await tryShiftTrimSchemaTable(adapter, state);
      if (shifted === undefined) {
        throw err;
      }
      tableCheck = shifted;
    }
  }

  try {
    const resolvedCol = await validateColumnExists(
      adapter,
      state.effectiveTable,
      state.effectiveColumn,
    );
    return { tableCheck, resolvedCol };
  } catch (colErr: unknown) {
    const shifted = await tryShiftTrimSchemaTable(adapter, state);
    if (shifted === undefined) {
      throw colErr;
    }
    const resolvedCol = await validateColumnExists(
      adapter,
      state.effectiveTable,
      state.effectiveColumn,
    );
    return { tableCheck: shifted, resolvedCol };
  }
}

const UTF8_DECODER = new TextDecoder();

export function formatTrimmedValue(
  rawTrimmed: unknown,
  normalizedMode: string,
  effectiveCharacters: string | undefined,
): unknown {
  let trimmed = rawTrimmed;
  if (trimmed instanceof Uint8Array) {
    const slice =
      trimmed.length > 300000 ? trimmed.subarray(0, 300000) : trimmed;
    trimmed = UTF8_DECODER.decode(slice);
  }
  if (typeof trimmed !== "string") {
    return trimmed;
  }
  let trimmedStr = trimmed;
  if (effectiveCharacters === undefined) {
    trimmedStr =
      normalizedMode === "left"
        ? trimmedStr.trimStart()
        : normalizedMode === "right"
          ? trimmedStr.trimEnd()
          : trimmedStr.trim();
  }
  return trimmedStr.length > 10000
    ? truncateSurrogateSafe(trimmedStr, 10000)
    : trimmedStr;
}
