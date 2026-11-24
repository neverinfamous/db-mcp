/**
 * Candidate Preparation & Schema Target Helpers for sqlite_stats_group_by
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  hasDeepDirtyStatsValue,
} from "../../schemas/stats/basic-count-direct-preprocess.js";
import {
  preprocessGroupByStatsDirectBase,
  preprocessGroupByStatsCodeModeInput,
} from "../../schemas/stats.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "./basic-count-target.js";
import {
  VALID_STAT_TYPES,
  splitDottedTableColumn,
  unwrapStatsTupleOrMapParams,
} from "./helpers.js";

const STAT_SYNONYMS: Record<string, (typeof VALID_STAT_TYPES)[number]> = {
  mean: "avg",
  average: "avg",
  cnt: "count",
  total: "sum",
  minimum: "min",
  maximum: "max",
};

const isUnsetGroupByStr = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" &&
    v
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim() === "");

export function parseValidStatType(
  rawStat: string,
  isCodeMode: boolean,
): (typeof VALID_STAT_TYPES)[number] {
  const statType = isCodeMode
    ? (() => {
        const trimmed = rawStat
          .trim()
          .replace(/^["'`]+|["'`]+$/g, "")
          .trim()
          .toLowerCase();
        return STAT_SYNONYMS[trimmed] ?? trimmed;
      })()
    : rawStat;
  // Handler-side enum validation (schema uses z.string() to prevent raw MCP -32602)
  const matched = VALID_STAT_TYPES.find((t) => t === statType);
  if (matched === undefined) {
    throw new ValidationError(
      `Invalid stat '${rawStat}'. Must be one of: ${VALID_STAT_TYPES.join(", ")}`,
    );
  }
  return matched;
}

export async function prepareDirectGroupByCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  candidateParams: unknown;
  unsplitTableOrColumnInput: string | undefined;
}> {
  const directPre = preprocessGroupByStatsDirectBase(params);
  let candidateParams: unknown = params;
  if (isRecord(directPre) && directPre["table"] === undefined) {
    const schemaHint = directPre["schema"];
    if (
      typeof directPre["valueColumn"] === "string" &&
      directPre["valueColumn"].includes(".")
    ) {
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        directPre["valueColumn"],
        schemaHint,
        false,
      );
      if (split !== null) {
        candidateParams = {
          ...directPre,
          table: split.table,
          valueColumn: split.column,
        };
      }
    } else if (
      typeof directPre["groupByColumn"] === "string" &&
      directPre["groupByColumn"].includes(".")
    ) {
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        directPre["groupByColumn"],
        schemaHint,
        false,
      );
      if (split !== null) {
        candidateParams = {
          ...directPre,
          table: split.table,
          groupByColumn: split.column,
        };
      }
    }
  }
  return { candidateParams, unsplitTableOrColumnInput: undefined };
}

export async function prepareCodeModeGroupByCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  candidateParams: unknown;
  unsplitTableOrColumnInput: string | undefined;
}> {
  if (hasDeepDirtyStatsValue(params, true)) {
    return {
      candidateParams: INVALID_STATS_INPUT,
      unsplitTableOrColumnInput: undefined,
    };
  }
  const unwrapped = unwrapStatsTupleOrMapParams(params, "statsGroupBy");
  const preNormalized = preprocessGroupByStatsCodeModeInput(unwrapped);
  if (!isRecord(preNormalized) || !isUnsetGroupByStr(preNormalized["table"])) {
    return {
      candidateParams: preNormalized,
      unsplitTableOrColumnInput: undefined,
    };
  }
  let unsplitTableOrColumnInput: string | undefined;
  const rec: Record<string, unknown> = { ...preNormalized };
  const schemaHint = rec["schema"];
  const valColCand = rec["valueColumn"];
  const grpColCand = rec["groupByColumn"];
  if (typeof valColCand === "string" && valColCand.includes(".")) {
    const split =
      (await resolveDottedWithOptionalSchema(adapter, valColCand, schemaHint)) ??
      (typeof grpColCand === "string" && grpColCand.includes(".")
        ? null
        : (splitDottedTableColumn(valColCand) ??
          splitDottedTableColumn(unquoteIdentifier(valColCand))));
    if (split !== null) {
      unsplitTableOrColumnInput = valColCand;
      rec["table"] = split.table;
      rec["valueColumn"] = split.column;
    }
  }
  if (
    isUnsetGroupByStr(rec["table"]) &&
    typeof grpColCand === "string" &&
    grpColCand.includes(".")
  ) {
    const split =
      (await resolveDottedWithOptionalSchema(adapter, grpColCand, schemaHint)) ??
      splitDottedTableColumn(grpColCand) ??
      splitDottedTableColumn(unquoteIdentifier(grpColCand));
    if (split !== null) {
      unsplitTableOrColumnInput = grpColCand;
      rec["table"] = split.table;
      rec["groupByColumn"] = split.column;
    }
  }
  return { candidateParams: rec, unsplitTableOrColumnInput };
}

export async function resolveGroupBySchemaTarget(
  adapter: SqliteAdapter,
  schema: string,
  effectiveTable: string,
  effectiveRawValueCol: string | undefined,
  effectiveGroupByCol: string | undefined,
  validStatType: (typeof VALID_STAT_TYPES)[number],
  isCodeMode: boolean,
  unsplitTableOrColumnInput: string | undefined,
): Promise<{
  tableCheck: { schema: string; table: string };
  effectiveTable: string;
  effectiveRawValueCol: string | undefined;
  effectiveGroupByCol: string | undefined;
}> {
  const needsColFromTable =
    isCodeMode &&
    effectiveTable.includes(".") &&
    ((effectiveGroupByCol === undefined && validStatType === "count") ||
      ((effectiveRawValueCol === undefined ||
        effectiveRawValueCol === "1" ||
        effectiveRawValueCol === "*") &&
        validStatType !== "count"));
  try {
    const explicitTarget = await resolveExplicitStatsSchemaTarget(
      adapter,
      schema,
      effectiveTable,
      needsColFromTable ? undefined : "*",
      isCodeMode,
    );
    let nextGroupBy = effectiveGroupByCol;
    let nextValue = effectiveRawValueCol;
    if (
      isCodeMode &&
      explicitTarget.effectiveColumn !== undefined &&
      explicitTarget.effectiveColumn !== "*"
    ) {
      if (nextGroupBy === undefined && validStatType === "count") {
        nextGroupBy = explicitTarget.effectiveColumn;
      } else if (
        nextValue === undefined ||
        (validStatType !== "count" && (nextValue === "1" || nextValue === "*"))
      ) {
        nextValue = explicitTarget.effectiveColumn;
      }
    }
    return {
      effectiveTable: explicitTarget.effectiveTable,
      effectiveRawValueCol: nextValue,
      effectiveGroupByCol: nextGroupBy,
      tableCheck: explicitTarget.tableCheck,
    };
  } catch (schemaErr: unknown) {
    if (
      isCodeMode &&
      unsplitTableOrColumnInput !== undefined &&
      schemaErr instanceof ResourceNotFoundError &&
      schemaErr.code === "TABLE_NOT_FOUND"
    ) {
      let unsplitExists = false;
      try {
        await resolveExplicitStatsSchemaTarget(
          adapter,
          schema,
          unsplitTableOrColumnInput,
          "*",
          true,
        );
        unsplitExists = true;
      } catch {
        // ignore
      }
      if (unsplitExists) {
        throw new ValidationError("table (or tableName) is required");
      }
    }
    throw schemaErr;
  }
}
