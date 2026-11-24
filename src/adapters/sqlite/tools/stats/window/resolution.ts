import { validateTableExists } from "../helpers.js";
import { resolveDottedWithOptionalSchema } from "../basic-count-target.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import { isBlankIdentifierValue } from "../../../../../utils/zod-helpers.js";
import { preprocessWindowNtileDirectBase } from "../../../schemas/stats/window-ntile-direct-preprocess.js";
import {
  WindowNtileValidationSchema,
  type WindowNtileInput,
} from "../../../schemas/stats/window-ntile.js";
import { preprocessWindowRankDirectBase } from "../../../schemas/stats/window-rank-direct-preprocess.js";
import {
  WindowRankValidationSchema,
  type WindowRankInput,
} from "../../../schemas/stats/window-rank.js";

export { resolveOrderOnlyWindowClauses } from "./order-only-recovery.js";

const ORDER_MODIFIER_RE =
  /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i;

async function resolveDirectOrderOnlyCandidate(
  adapter: SqliteAdapter,
  params: unknown,
  preprocessBase: (raw: unknown) => unknown,
): Promise<unknown> {
  let candidateParams: unknown = params;
  const directPre = preprocessBase(params);

  if (
    isRecord(directPre) &&
    directPre["table"] === undefined &&
    typeof directPre["orderBy"] === "string" &&
    directPre["orderBy"].includes(".") &&
    !directPre["orderBy"].includes(",") &&
    !isBlankIdentifierValue(directPre["orderBy"])
  ) {
    const trimmed = directPre["orderBy"].trim();
    const modMatch = ORDER_MODIFIER_RE.exec(trimmed);
    const modSuffix = modMatch?.[1];
    const baseRef = modMatch
      ? trimmed.slice(0, modMatch.index).trim()
      : trimmed;
    const schemaHint =
      typeof directPre["schema"] === "string" &&
      directPre["schema"].trim() !== ""
        ? directPre["schema"]
        : undefined;
    const split = await resolveDottedWithOptionalSchema(
      adapter,
      baseRef,
      schemaHint,
      false,
    );
    if (split !== null) {
      candidateParams = {
        ...directPre,
        table: split.table,
        orderBy: modSuffix ? `${split.column} ${modSuffix}` : split.column,
      };
    }
  }

  return candidateParams;
}

/**
 * Resolve omitted-`table` dotted `orderBy` references for Direct MCP
 * `sqlite_window_rank` / `sqlite_stats_windowRank` after alias normalization
 * without overwriting blank canonical overrides.
 */
export async function prepareDirectStatsRankCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<WindowRankInput> {
  const candidateParams = await resolveDirectOrderOnlyCandidate(
    adapter,
    params,
    preprocessWindowRankDirectBase,
  );
  return WindowRankValidationSchema.parse(candidateParams);
}

/**
 * Resolve omitted-`table` dotted `orderBy` references for Direct MCP
 * `sqlite_window_ntile` / `sqlite_stats_windowNtile` after alias normalization
 * without overwriting blank canonical overrides.
 */
export async function prepareDirectStatsNtileCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<WindowNtileInput> {
  const candidateParams = await resolveDirectOrderOnlyCandidate(
    adapter,
    params,
    preprocessWindowNtileDirectBase,
  );
  return WindowNtileValidationSchema.parse(candidateParams);
}

export interface OrderOnlyWindowInput {
  table: string;
  orderBy: string;
  partitionBy?: string | undefined;
}

export interface ValueColumnWindowInput {
  table: string;
  column: string;
  orderBy: string;
  partitionBy?: string | undefined;
  selectColumns?: string[] | undefined;
}

const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export async function tryValidateTable(
  adapter: SqliteAdapter,
  candidate: string,
): Promise<{ schema: string; table: string } | undefined> {
  try {
    return await validateTableExists(adapter, candidate);
  } catch {
    return undefined;
  }
}

async function stepFirstExistingTable(
  adapter: SqliteAdapter,
  candidates: readonly string[],
  index: number,
): Promise<
  | { resolvedTable: string; tableCheck: { schema: string; table: string } }
  | undefined
> {
  const cand = candidates[index];
  if (cand === undefined) return undefined;
  const check = await tryValidateTable(adapter, cand);
  if (check) return { resolvedTable: cand, tableCheck: check };
  return stepFirstExistingTable(adapter, candidates, index + 1);
}

export async function resolveFirstExistingTable(
  adapter: SqliteAdapter,
  candidates: string[],
): Promise<
  | { resolvedTable: string; tableCheck: { schema: string; table: string } }
  | undefined
> {
  return stepFirstExistingTable(adapter, candidates, 0);
}

export async function resolveSplitTableOrSwapped(
  adapter: SqliteAdapter,
  tableRef: string,
): Promise<
  | { resolvedTable: string; tableCheck: { schema: string; table: string } }
  | undefined
> {
  const direct = await tryValidateTable(adapter, tableRef);
  if (direct) return { resolvedTable: tableRef, tableCheck: direct };
  if (tableRef.includes(".")) {
    const parsedSub = parseTableReference(tableRef);
    if (
      parsedSub.schema !== undefined &&
      parsedSub.schema !== "" &&
      IDENT_RE.test(parsedSub.table)
    ) {
      const swappedSubPart = IDENT_RE.test(parsedSub.schema)
        ? parsedSub.schema
        : quoteSingleIdentifier(parsedSub.schema);
      const swappedSub = `${parsedSub.table}.${swappedSubPart}`;
      const swappedCheck = await tryValidateTable(adapter, swappedSub);
      if (swappedCheck) {
        return { resolvedTable: swappedSub, tableCheck: swappedCheck };
      }
    }
  }
  return undefined;
}

export async function tryResolveDottedSwappedOrSchemaCol(
  adapter: SqliteAdapter,
  rawTable: string,
  otherCol: string,
): Promise<
  | {
      tableCheck: { schema: string; table: string };
      resolvedTable: string;
      swappedCol?: string;
    }
  | undefined
> {
  const parsedFailed = parseTableReference(rawTable);
  if (
    parsedFailed.schema === undefined ||
    parsedFailed.schema === "" ||
    !IDENT_RE.test(parsedFailed.table)
  ) {
    return undefined;
  }
  const swappedTablePart = IDENT_RE.test(parsedFailed.schema)
    ? parsedFailed.schema
    : quoteSingleIdentifier(parsedFailed.schema);
  const swappedSchemaTable = `${parsedFailed.table}.${swappedTablePart}`;
  const swappedCheck = await tryValidateTable(adapter, swappedSchemaTable);
  if (swappedCheck) {
    return { tableCheck: swappedCheck, resolvedTable: swappedSchemaTable };
  }
  const cleanOtherSchema = unquoteIdentifier(otherCol.trim());
  if (IDENT_RE.test(cleanOtherSchema)) {
    const otherSchemaTable = `${cleanOtherSchema}.${swappedTablePart}`;
    const otherCheck = await tryValidateTable(adapter, otherSchemaTable);
    if (otherCheck) {
      return {
        tableCheck: otherCheck,
        resolvedTable: otherSchemaTable,
        swappedCol: parsedFailed.table,
      };
    }
  }
  return undefined;
}

export function hasOrderModifier(expr: string): boolean {
  const trimmed = expr.trim();
  if (
    /^(?:(?:asc|desc)(?:\s+nulls\s+(?:first|last))?|nulls\s+(?:first|last))$/i.test(
      trimmed,
    )
  ) {
    return false;
  }
  const masked = trimmed.replace(
    /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
    "col",
  );
  return /\S+\s+(?:asc|desc|nulls)\b/i.test(masked);
}
