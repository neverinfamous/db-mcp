/**
 * Dual-Schema Contract & Preprocessing for sqlite_window_lag_lead and sqlite_stats_windowLagLead
 *
 * - `WindowLagLeadSchema`: top-level `.strict()` ZodObject without top-level
 *   `z.preprocess`, required fields, or field-level `.default(...)` so MCP
 *   `tools/list` exposes all properties, descriptions, and `additionalProperties: false`.
 * - `WindowLagLeadValidationSchema`: handler-side validation schema resolving
 *   camelCase/snake_case aliases, tuple/Map/Set inputs, dotted shorthands,
 *   `direction` vs `orderDirection` disambiguation, defaults (`direction: "lag"`,
 *   `offset: 1`, `limit: 20`), and rejecting non-plain JS objects.
 */

import { z } from "zod";
import { resolveAliasesMoved } from "../../types.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  isNonPlainStatsObject,
  unwrapSingleStatsValue,
  unwrapStatsContainer,
} from "./basic-count-preprocess.js";
import { appendOrderDirection } from "./helpers.js";
import {
  cleanupBlankAliasesAndNormalizeWhere,
  coerceStatsNumber,
  isSetValue,
  isUnsetIdent,
  moveSnakeAliases,
  unpackTwoElementTableTuple,
} from "./percentile-corr-coercion.js";
import { statsTableAliasFields, statsWhereFields } from "./topn-and-distinct.js";
import {
  WINDOW_COLUMN_CANDIDATE_KEYS,
  WINDOW_ORDER_CANDIDATE_KEYS,
  WINDOW_PARTITION_CANDIDATE_KEYS,
  WINDOW_SELECT_COL_KEYS,
  WindowNonNegativeIntOptionalSchema,
  WindowStringOptionalSchema,
  deriveWindowTableFromOrderBy,
  qualifyBuiltinSchemaPrefix,
  windowLimitAliasFields,
  windowOrderByAliasFields,
  windowPageOffsetAliasFields,
  windowPartitionAliasFields,
  windowSelectColumnsAliasFields,
  windowValueColumnAliasFields,
} from "./window-common-fields.js";
import {
  WINDOW_LAG_LEAD_ALIAS_MAP,
  WINDOW_LAG_LEAD_SNAKE_ALIAS_MAP,
  coerceLagLeadDefaultValue,
  coerceLagLeadDirectionField,
  coerceLagLeadOperation,
  isLagLeadOrderModifier,
  wasLagLeadSelectColumnsSingleString,
} from "./window-lag-lead-coercion.js";
import {
  coerceWindowClauseField,
  splitRowNumberDottedRef,
} from "./window-row-number.js";

export {
  WINDOW_LAG_LEAD_ALIAS_MAP,
  WINDOW_LAG_LEAD_SNAKE_ALIAS_MAP,
  coerceLagLeadDefaultValue,
  coerceLagLeadOperation,
  isLagLeadOrderModifier,
  wasLagLeadSelectColumnsSingleString,
};

const LAG_LEAD_NON_SCALAR_KEYS = new Set<string>([
  ...WINDOW_ORDER_CANDIDATE_KEYS,
  ...WINDOW_PARTITION_CANDIDATE_KEYS,
  ...WINDOW_SELECT_COL_KEYS,
  "conditions",
  "condition",
  "filter",
  "where",
]);

function normalizeLagLeadTwoElementTableField(
  preObj: Record<string, unknown>,
): void {
  const hasExplicitColumn = WINDOW_COLUMN_CANDIDATE_KEYS.some(
    (k) => !isUnsetIdent(unwrapSingleStatsValue(preObj[k])),
  );
  const hasExplicitOrder = WINDOW_ORDER_CANDIDATE_KEYS.some(
    (k) => !isUnsetIdent(coerceWindowClauseField(preObj[k])),
  );
  if (hasExplicitColumn && hasExplicitOrder) {
    unpackTwoElementTableTuple(preObj);
    return;
  }
  const unpackedTbl = isSetValue(preObj["table"])
    ? Array.from(preObj["table"])
    : preObj["table"];
  if (
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    const t0 = unpackedTbl[0].trim();
    const t1 = unpackedTbl[1].trim();
    const u0 = unquoteIdentifier(t0).trim().toLowerCase();
    const u1 = unquoteIdentifier(t1).trim().toLowerCase();
    if (["main", "temp"].includes(u0) && !["main", "temp"].includes(u1)) {
      if (isUnsetIdent(preObj["schema"])) preObj["schema"] = t0;
      preObj["table"] = t1;
    } else if (["main", "temp"].includes(u1) && !["main", "temp"].includes(u0)) {
      if (isUnsetIdent(preObj["schema"])) preObj["schema"] = t1;
      preObj["table"] = t0;
    } else if (!hasExplicitColumn) {
      preObj["table"] = t0;
      preObj["column"] = t1;
    } else {
      preObj["table"] = t0;
      preObj["orderBy"] = t1;
    }
  }
}

export function preprocessWindowLagLeadPreSplit(raw: unknown): unknown {
  const unwrapped = unwrapStatsContainer(raw, "windowLagLead");
  if (unwrapped === INVALID_STATS_INPUT || isNonPlainStatsObject(unwrapped)) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) return unwrapped;

  const preObj: Record<string, unknown> = { ...unwrapped };
  moveSnakeAliases(preObj, WINDOW_LAG_LEAD_SNAKE_ALIAS_MAP);
  normalizeLagLeadTwoElementTableField(preObj);

  for (const key of Object.keys(preObj)) {
    if (!LAG_LEAD_NON_SCALAR_KEYS.has(key)) {
      const unwrappedField = unwrapSingleStatsValue(preObj[key]);
      preObj[key] = isNonPlainStatsObject(unwrappedField)
        ? INVALID_STATS_INPUT
        : unwrappedField;
    }
  }

  for (const clauseKey of [
    ...WINDOW_ORDER_CANDIDATE_KEYS,
    ...WINDOW_PARTITION_CANDIDATE_KEYS,
  ]) {
    if (clauseKey in preObj) {
      preObj[clauseKey] = coerceWindowClauseField(preObj[clauseKey]);
    }
  }

  if (isLagLeadOrderModifier(preObj["direction"])) {
    if (isUnsetIdent(preObj["orderDirection"])) {
      preObj["orderDirection"] = preObj["direction"];
    }
    Reflect.deleteProperty(preObj, "direction");
  }
  if (isLagLeadOrderModifier(preObj["dir"])) {
    if (
      isUnsetIdent(preObj["orderDirection"]) &&
      isUnsetIdent(preObj["sortOrder"])
    ) {
      preObj["orderDirection"] = preObj["dir"];
    }
    Reflect.deleteProperty(preObj, "dir");
  }

  const moved = resolveAliasesMoved(preObj, WINDOW_LAG_LEAD_ALIAS_MAP);
  if (!isRecord(moved)) return moved;
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, WINDOW_LAG_LEAD_ALIAS_MAP);

  let resolvedOrderDir: string | undefined;
  for (const orderDirKey of ["orderDirection", "sortOrder"] as const) {
    const dv = obj[orderDirKey];
    if (dv !== undefined && dv !== null) {
      if (
        dv === INVALID_STATS_INPUT ||
        typeof dv !== "string" ||
        isNonPlainStatsObject(dv)
      ) {
        return INVALID_STATS_INPUT;
      }
      const trimmed = dv.trim();
      const clean = trimmed.replace(/^["'`]|["'`]$/g, "").trim();
      if (
        trimmed !== "" &&
        !/^(?:(?:asc|desc)(?:\s+nulls\s+(?:first|last))?|nulls\s+(?:first|last))$/i.test(
          clean,
        )
      ) {
        return INVALID_STATS_INPUT;
      }
      if (clean !== "") {
        resolvedOrderDir ??= clean;
      }
    }
    Reflect.deleteProperty(obj, orderDirKey);
  }
  if (resolvedOrderDir !== undefined) {
    if (!isUnsetIdent(obj["orderBy"])) {
      obj["orderBy"] = appendOrderDirection(obj["orderBy"], resolvedOrderDir);
    } else {
      obj["orderDirection"] = resolvedOrderDir;
    }
  }

  if (
    typeof obj["partitionBy"] === "string" &&
    obj["partitionBy"].trim() === ""
  ) {
    Reflect.deleteProperty(obj, "partitionBy");
  }
  for (const k of [
    "direction",
    "offset",
    "partitionBy",
    "selectColumns",
    "whereClause",
    "conditions",
    "limit",
    "pageOffset",
  ]) {
    if (obj[k] === null) Reflect.deleteProperty(obj, k);
  }

  return obj;
}

export function preprocessWindowLagLeadInput(raw: unknown): unknown {
  const pre = preprocessWindowLagLeadPreSplit(raw);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) return pre;
  const obj: Record<string, unknown> = { ...pre };

  const isMissingTable = isUnsetIdent(obj["table"]);
  const rawTableStr = typeof obj["table"] === "string" ? obj["table"] : "";
  const isSchemaOnlyTable =
    rawTableStr !== "" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(rawTableStr.trim()).trim());
  if (
    (isMissingTable || isSchemaOnlyTable) &&
    typeof obj["column"] === "string"
  ) {
    const splitCol = splitRowNumberDottedRef(obj["column"]);
    if (
      splitCol !== null &&
      (!isSchemaOnlyTable ||
        !/^(?:main|temp)$/i.test(
          unquoteIdentifier(splitCol.table.trim()).trim(),
        ))
    ) {
      obj["table"] =
        isSchemaOnlyTable && isUnsetIdent(obj["schema"])
          ? qualifyBuiltinSchemaPrefix(rawTableStr, splitCol.table)
          : splitCol.table;
      obj["column"] = splitCol.column;
    }
  }

  deriveWindowTableFromOrderBy(obj);

  if (typeof obj["table"] === "string" && isUnsetIdent(obj["column"])) {
    const split = splitRowNumberDottedRef(obj["table"]);
    if (split !== null) {
      obj["table"] = split.table;
      obj["column"] = split.column;
    }
  } else if (
    typeof obj["table"] === "string" &&
    typeof obj["column"] === "string" &&
    isUnsetIdent(obj["orderBy"])
  ) {
    const split = splitRowNumberDottedRef(obj["table"]);
    if (split !== null) {
      obj["table"] = split.table;
      obj["orderBy"] = obj["column"];
      obj["column"] = split.column;
    }
  }

  if (typeof obj["orderDirection"] === "string") {
    if (!isUnsetIdent(obj["orderBy"])) {
      obj["orderBy"] = appendOrderDirection(
        obj["orderBy"],
        obj["orderDirection"],
      );
    }
    Reflect.deleteProperty(obj, "orderDirection");
  }

  return obj;
}

const LagLeadOperationOptionalSchema = z.preprocess(
  coerceLagLeadOperation,
  z.enum(["lag", "lead"]).optional(),
);

const LagLeadDirectionFieldSchema = z.preprocess(
  coerceLagLeadDirectionField,
  z
    .string()
    .refine(
      (v) => v === "lag" || v === "lead" || isLagLeadOrderModifier(v),
      { message: 'Invalid direction: expected "lag" or "lead"' },
    )
    .optional(),
);

const LagLeadDefaultValueOptionalSchema = z.preprocess(
  coerceLagLeadDefaultValue,
  z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
);

export const WindowLagLeadSchema = z
  .object({
    ...statsTableAliasFields,
    ...windowValueColumnAliasFields,
    ...windowOrderByAliasFields,
    direction: LagLeadDirectionFieldSchema.describe(
      "Window offset direction: 'lag' (previous row, default) or 'lead' (next row)",
    ),
    operation: LagLeadOperationOptionalSchema.describe("Alias for direction"),
    type: LagLeadOperationOptionalSchema.describe("Alias for direction"),
    method: LagLeadOperationOptionalSchema.describe("Alias for direction"),
    function: LagLeadOperationOptionalSchema.describe("Alias for direction"),
    func: LagLeadOperationOptionalSchema.describe("Alias for direction"),
    mode: LagLeadOperationOptionalSchema.describe("Alias for direction"),
    orderDirection: WindowStringOptionalSchema.describe(
      "Optional sort direction modifier for orderBy (e.g., 'ASC', 'DESC')",
    ),
    sortOrder: WindowStringOptionalSchema.describe("Alias for orderDirection"),
    dir: LagLeadDirectionFieldSchema.describe(
      "Alias for direction or orderDirection",
    ),
    offset: WindowNonNegativeIntOptionalSchema.describe(
      "Number of rows to look back or ahead (default: 1)",
    ),
    lagOffset: WindowNonNegativeIntOptionalSchema.describe("Alias for offset"),
    leadOffset: WindowNonNegativeIntOptionalSchema.describe("Alias for offset"),
    step: WindowNonNegativeIntOptionalSchema.describe("Alias for offset"),
    shift: WindowNonNegativeIntOptionalSchema.describe("Alias for offset"),
    defaultValue: LagLeadDefaultValueOptionalSchema.describe(
      "Default value if no previous/next row exists (default: NULL)",
    ),
    default: LagLeadDefaultValueOptionalSchema.describe(
      "Alias for defaultValue",
    ),
    fallback: LagLeadDefaultValueOptionalSchema.describe(
      "Alias for defaultValue",
    ),
    ...windowPartitionAliasFields,
    ...windowSelectColumnsAliasFields,
    ...windowLimitAliasFields,
    ...windowPageOffsetAliasFields,
    ...statsWhereFields,
  })
  .strict();

export const WindowLagLeadPostPreprocessSchema = WindowLagLeadSchema.extend({
  table: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Table name"),
  column: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Column to retrieve LAG (previous) or LEAD (next) value from"),
  orderBy: z
    .preprocess(coerceWindowClauseField, z.string().trim().min(1))
    .describe("Column(s) to order by"),
  direction: z
    .preprocess(
      coerceLagLeadOperation,
      z.enum(["lag", "lead"]).optional().default("lag"),
    )
    .describe(
      "Window offset direction: 'lag' (previous row, default) or 'lead' (next row)",
    ),
  offset: z
    .preprocess(
      coerceStatsNumber,
      z.number().int().min(0).optional().default(1),
    )
    .describe("Number of rows to look back or ahead (default: 1)"),
  partitionBy: z
    .preprocess(coerceWindowClauseField, z.string().trim().min(1).optional())
    .describe("Optional column(s) to partition by"),
  limit: z
    .preprocess(
      coerceStatsNumber,
      z.number().int().min(1).max(1000).optional().default(20),
    )
    .describe("Maximum rows to return (1-1000, default: 20)"),
}).strict();

export const WindowLagLeadValidationSchema = z.preprocess(
  preprocessWindowLagLeadInput,
  WindowLagLeadPostPreprocessSchema,
);

export type WindowLagLeadInput = z.infer<typeof WindowLagLeadValidationSchema>;
