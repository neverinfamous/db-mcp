import {
  validateColumnExists,
  validateNumericColumn,
  validateTableExists,
} from "../helpers.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../basic-count-target.js";
import {
  prepareOutlierCodeModeCandidate,
  recoverOutlierCodeModeTableTarget,
} from "./outlier-recovery.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import {
  OutlierCodeModeValidationSchema,
  OutlierValidationSchema,
  preprocessOutlierDirectBase,
  type OutlierInput,
} from "../../../schemas/stats.js";

export type { OutlierInput };

export function computePowerOf2Scale(maxAbs: number): number {
  if (
    !Number.isFinite(maxAbs) ||
    maxAbs === 0 ||
    (maxAbs >= 1e-100 && maxAbs <= 1e100)
  ) {
    return 1;
  }
  const exp = Math.max(-1022, Math.min(1023, Math.floor(Math.log2(maxAbs))));
  return Math.pow(2, exp);
}

export async function resolveUnshadowedRowidExpr(
  adapter: SqliteAdapter,
  tableCheck: { schema: string; table: string },
): Promise<string | null> {
  const pragmaQuery = tableCheck.schema
    ? "SELECT name, type, pk FROM pragma_table_xinfo(?, ?)"
    : "SELECT name, type, pk FROM pragma_table_xinfo(?)";
  const pragmaParams: unknown[] = tableCheck.schema
    ? [tableCheck.table, tableCheck.schema]
    : [tableCheck.table];
  const nonRowidCols = new Set<string>();
  let intPkCol: string | null = null;
  try {
    const res = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
    const rows = res.rows ?? [];
    const pkCount = rows.filter((r) => Number(r["pk"] ?? 0) > 0).length;
    for (const r of rows) {
      if (typeof r["name"] === "string") {
        const isIntPk =
          pkCount === 1 &&
          Number(r["pk"] ?? 0) === 1 &&
          typeof r["type"] === "string" &&
          r["type"].trim().toLowerCase() === "integer";
        if (isIntPk) {
          intPkCol = r["name"];
        } else {
          nonRowidCols.add(r["name"].toLowerCase());
        }
      }
    }
  } catch {
    // Fallback to default candidates
  }
  for (const candidate of ["rowid", "_rowid_", "oid"]) {
    if (!nonRowidCols.has(candidate)) {
      return quoteSingleIdentifier(candidate);
    }
  }
  return intPkCol !== null ? quoteSingleIdentifier(intPkCol) : null;
}

export async function fetchOutliersWithRowid(
  adapter: SqliteAdapter,
  safeTable: string,
  safeColumn: string,
  valExpr: string,
  conditions: string,
  whereParams: unknown[],
  lowerBound: number,
  upperBound: number,
  queryLimit: number,
  tableCheck: { schema: string; table: string },
): Promise<{ value: number; rowid?: number | string }[]> {
  let outlierRows: Record<string, unknown>[];
  const rowidExpr = await resolveUnshadowedRowidExpr(adapter, tableCheck);
  if (rowidExpr !== null) {
    try {
      const outlierResult = await adapter.executeReadQuery(
        `SELECT CASE WHEN typeof(${rowidExpr}) = 'integer' AND (${rowidExpr} > 9007199254740991 OR ${rowidExpr} < -9007199254740991) THEN CAST(${rowidExpr} AS TEXT) ELSE ${rowidExpr} END AS __mcp_rowid__, ${safeColumn} AS value FROM ${safeTable}
         WHERE ${safeColumn} IS NOT NULL${conditions}
           AND (${valExpr} < ? OR ${valExpr} > ?)
         LIMIT ${queryLimit}`,
        [...whereParams, lowerBound, upperBound],
      );
      outlierRows = outlierResult.rows ?? [];
    } catch {
      const outlierResult = await adapter.executeReadQuery(
        `SELECT ${safeColumn} AS value FROM ${safeTable}
         WHERE ${safeColumn} IS NOT NULL${conditions}
           AND (${valExpr} < ? OR ${valExpr} > ?)
         LIMIT ${queryLimit}`,
        [...whereParams, lowerBound, upperBound],
      );
      outlierRows = outlierResult.rows ?? [];
    }
  } else {
    const outlierResult = await adapter.executeReadQuery(
      `SELECT ${safeColumn} AS value FROM ${safeTable}
       WHERE ${safeColumn} IS NOT NULL${conditions}
         AND (${valExpr} < ? OR ${valExpr} > ?)
       LIMIT ${queryLimit}`,
      [...whereParams, lowerBound, upperBound],
    );
    outlierRows = outlierResult.rows ?? [];
  }

  return outlierRows.map((row) => {
    const rowid = row["__mcp_rowid__"];
    return {
      value: Number(row["value"]) === 0 ? 0 : Number(row["value"]),
      ...((typeof rowid === "number" && Number.isFinite(rowid)) ||
      (typeof rowid === "string" && /^-?\d+$/.test(rowid))
        ? { rowid }
        : {}),
    };
  });
}

interface OutlierResolvedTarget {
  effectiveTable: string;
  effectiveColumn: string;
  tableCheck: { schema: string; table: string };
}

interface ParsedOutlierCandidate {
  input: OutlierInput;
  rec: Record<string, unknown>;
  unsplitTableCandidate: string | undefined;
  hasExplicitLimit: boolean;
  hasExplicitMaxOutliers: boolean;
}

async function parseDirectOutlierCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<ParsedOutlierCandidate> {
  const directPre = preprocessOutlierDirectBase(params);
  let candidateParams: unknown = params;
  let hasExplicitLimit = false;
  let hasExplicitMaxOutliers = false;

  if (isRecord(directPre)) {
    hasExplicitLimit =
      directPre["limit"] !== undefined && directPre["limit"] !== null;
    hasExplicitMaxOutliers =
      directPre["maxOutliers"] !== undefined &&
      directPre["maxOutliers"] !== null;
    if (
      directPre["table"] === undefined &&
      typeof directPre["column"] === "string" &&
      directPre["column"].includes(".")
    ) {
      const schemaHint =
        typeof directPre["schema"] === "string" &&
        directPre["schema"].trim() !== ""
          ? directPre["schema"]
          : undefined;
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        directPre["column"],
        schemaHint,
        false,
      );
      if (split !== null) {
        candidateParams = {
          ...directPre,
          table: split.table,
          column: split.column,
        };
      }
    }
  }

  return {
    input: OutlierValidationSchema.parse(candidateParams),
    rec: {},
    unsplitTableCandidate: undefined,
    hasExplicitLimit,
    hasExplicitMaxOutliers,
  };
}

async function resolveExplicitOutlierSchemaTarget(
  adapter: SqliteAdapter,
  schema: string,
  effectiveTable: string,
  effectiveColumn: string,
  isCodeMode: boolean,
  unsplitTableCandidate: string | undefined,
): Promise<OutlierResolvedTarget> {
  try {
    const explicitTarget = await resolveExplicitStatsSchemaTarget(
      adapter,
      schema,
      effectiveTable,
      effectiveColumn,
      isCodeMode,
    );
    return {
      effectiveTable: explicitTarget.effectiveTable,
      effectiveColumn: explicitTarget.effectiveColumn ?? effectiveColumn,
      tableCheck: explicitTarget.tableCheck,
    };
  } catch (schemaErr: unknown) {
    if (
      !isCodeMode ||
      unsplitTableCandidate === undefined ||
      !(schemaErr instanceof ResourceNotFoundError) ||
      schemaErr.code !== "TABLE_NOT_FOUND"
    ) {
      throw schemaErr;
    }
    let unsplitExists = false;
    try {
      await resolveExplicitStatsSchemaTarget(
        adapter,
        schema,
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
        "column: Invalid input: expected string, received undefined",
        "VALIDATION_ERROR",
      );
    }
    throw schemaErr;
  }
}

async function resolveOutlierTableTarget(
  adapter: SqliteAdapter,
  input: OutlierInput,
  rec: Record<string, unknown>,
  isCodeMode: boolean,
  unsplitTableCandidate: string | undefined,
): Promise<OutlierResolvedTarget> {
  if (input.schema !== undefined) {
    return resolveExplicitOutlierSchemaTarget(
      adapter,
      input.schema,
      input.table,
      input.column,
      isCodeMode,
      unsplitTableCandidate,
    );
  }
  try {
    const tableCheck = await validateTableExists(
      adapter,
      input.table,
      isCodeMode,
    );
    return {
      effectiveTable: input.table,
      effectiveColumn: input.column,
      tableCheck,
    };
  } catch (tableErr: unknown) {
    if (!isCodeMode) {
      throw tableErr;
    }
    return recoverOutlierCodeModeTableTarget(
      adapter,
      rec,
      input.table,
      input.column,
      unsplitTableCandidate,
      tableErr,
    );
  }
}

export async function resolveOutlierInputAndTarget(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<{
  input: OutlierInput;
  effectiveTable: string;
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
  hasExplicitLimit: boolean;
  hasExplicitMaxOutliers: boolean;
}> {
  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
  let parsed: ParsedOutlierCandidate;
  if (isCodeMode) {
    const prepared = await prepareOutlierCodeModeCandidate(adapter, params);
    parsed = {
      input: OutlierCodeModeValidationSchema.parse(prepared.rec),
      rec: prepared.rec,
      unsplitTableCandidate: prepared.unsplitTableCandidate,
      hasExplicitLimit: prepared.hasExplicitLimit,
      hasExplicitMaxOutliers: prepared.hasExplicitMaxOutliers,
    };
  } else {
    parsed = await parseDirectOutlierCandidate(adapter, params);
  }

  const target = await resolveOutlierTableTarget(
    adapter,
    parsed.input,
    parsed.rec,
    isCodeMode,
    parsed.unsplitTableCandidate,
  );

  parsed.input.table = target.effectiveTable;
  parsed.input.column = target.effectiveColumn;

  const resolvedCol = await validateColumnExists(
    adapter,
    target.effectiveTable,
    target.effectiveColumn,
    isCodeMode,
  );
  await validateNumericColumn(
    adapter,
    target.effectiveTable,
    target.effectiveColumn,
    isCodeMode,
  );

  return {
    input: parsed.input,
    effectiveTable: target.effectiveTable,
    tableCheck: target.tableCheck,
    resolvedCol,
    hasExplicitLimit: parsed.hasExplicitLimit,
    hasExplicitMaxOutliers: parsed.hasExplicitMaxOutliers,
  };
}
