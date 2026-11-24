/**
 * Direct MCP vs Code Mode Input & Target Resolution for sqlite_stats_top_n and sqlite_stats_distinct
 *
 * Gates Code Mode positional, container, snake_case, and table-splitting/argument-swapping
 * heuristics behind `context.isCodeMode === true` so Direct MCP calls validate literal
 * inputs deterministically.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import { parseTableReference } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  hasDeepDirtyStatsValue,
} from "../../schemas/stats/basic-count-direct-preprocess.js";
import {
  getAttachedDatabaseNames,
  validateAdminSchemaIdentifier,
} from "../admin/helpers.js";
import { checkTableExistsInSchema } from "../performance/indexes.js";
import { validateTableExists } from "./helpers.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "./basic-count-target.js";
import {
  prepareSingleColumnCandidateParams,
  resolveValidatedSingleColumnTarget,
} from "./topn-distinct-target.js";

export interface TopNDistinctResolutionConfig<T> {
  methodName: "statsTopN" | "statsDistinct" | "statsFrequency";
  limitKey: "n" | "limit";
  directPreprocess: (raw: unknown) => unknown;
  extractDirectDotted: (raw: unknown) => {
    hasTable: boolean;
    schemaHint: string | undefined;
    dottedCol: string | undefined;
  };
  parseDirect: (raw: unknown) => T;
  codeModePreprocess: (raw: unknown) => unknown;
  parseCodeMode: (raw: unknown) => T;
  reparsePostPreprocess: (overrides: Record<string, unknown>) => void;
}

export interface TopNDistinctResolvedTarget<T> {
  input: T;
  tableName: string;
  columnName: string;
  tableCheck: { schema: string; table: string };
  recoveredOrderDirection?: "asc" | "desc";
}

async function assertDirectNoCrossSchemaTableConflict(
  adapter: SqliteAdapter,
  initialTable: string,
  rawSchema: string,
): Promise<void> {
  const parsedTbl = parseTableReference(initialTable);
  if (
    parsedTbl.schema === undefined ||
    parsedTbl.schema === "" ||
    parsedTbl.schema.toLowerCase() === rawSchema.toLowerCase()
  ) {
    return;
  }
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

async function resolveDirectTopNDistinctTarget<
  T extends {
    table: string;
    column: string;
    schema?: string | undefined;
  },
>(
  adapter: SqliteAdapter,
  params: unknown,
  config: TopNDistinctResolutionConfig<T>,
): Promise<TopNDistinctResolvedTarget<T>> {
  let candidateParams: unknown = params;
  const { hasTable, schemaHint, dottedCol } = config.extractDirectDotted(params);
  if (!hasTable && dottedCol !== undefined) {
    const directPre = config.directPreprocess(params);
    if (isRecord(directPre)) {
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        dottedCol,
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

  const input = config.parseDirect(candidateParams);
  if (input.schema !== undefined) {
    const rawSchema = validateAdminSchemaIdentifier(input.schema);
    await assertDirectNoCrossSchemaTableConflict(
      adapter,
      input.table,
      rawSchema,
    );
    const explicitTarget = await resolveExplicitStatsSchemaTarget(
      adapter,
      input.schema,
      input.table,
      input.column,
      false,
    );
    return {
      input,
      tableName: explicitTarget.effectiveTable,
      columnName: explicitTarget.effectiveColumn ?? input.column,
      tableCheck: explicitTarget.tableCheck,
    };
  }

  const tableCheck = await validateTableExists(adapter, input.table, false);
  return {
    input,
    tableName: input.table,
    columnName: input.column,
    tableCheck,
  };
}

/**
 * Resolve validated input and target table/column for `sqlite_stats_top_n`
 * and `sqlite_stats_distinct`, enforcing `isCodeMode === true` gating.
 */
export async function resolveTopNDistinctInputAndTarget<
  T extends {
    table: string;
    column: string;
    schema?: string | undefined;
  },
>(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
  config: TopNDistinctResolutionConfig<T>,
): Promise<TopNDistinctResolvedTarget<T>> {
  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
  if (!isCodeMode) {
    return resolveDirectTopNDistinctTarget(adapter, params, config);
  }

  if (hasDeepDirtyStatsValue(params, true)) {
    config.parseCodeMode(INVALID_STATS_INPUT);
  }
  const { unwrappedRaw, candidateParams, unsplitTableOrColumnInput } =
    await prepareSingleColumnCandidateParams(
      adapter,
      params,
      config.methodName,
      config.codeModePreprocess,
    );
  const input = config.parseCodeMode(candidateParams);
  const target = await resolveValidatedSingleColumnTarget(
    adapter,
    unwrappedRaw,
    input,
    input.table,
    input.column,
    input.schema,
    unsplitTableOrColumnInput,
    config.limitKey,
    config.reparsePostPreprocess,
  );
  const res: TopNDistinctResolvedTarget<T> = {
    input,
    tableName: target.tableName,
    columnName: target.columnName,
    tableCheck: target.tableCheck,
  };
  if (target.recoveredOrderDirection !== undefined) {
    res.recoveredOrderDirection = target.recoveredOrderDirection;
  }
  return res;
}
