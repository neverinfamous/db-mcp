/**
 * Code Mode Positional & Schema-Swapping Helpers for `sqlite_fts_match_info`
 * and `sqlite_fts_headline`.
 *
 * Only invoked when `context.isCodeMode === true` and positional tuple/arg
 * calls require target shifting or swapped-schema disambiguation.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import type {
  FtsHeadlinePostPreprocessSchema,
  FtsMatchInfoPostPreprocessSchema,
} from "../../schemas/fts.js";
import {
  isFtsAllColumnsWildcard,
  resolveFtsColumn,
} from "./fts-utils.js";
import {
  isPlainRecord,
  resolveFtsTableOrQualifiedColumn,
} from "./fts-search-helpers.js";

type MatchInfoParsed = ReturnType<typeof FtsMatchInfoPostPreprocessSchema.parse>;
type HeadlineParsed = ReturnType<typeof FtsHeadlinePostPreprocessSchema.parse>;

async function shouldAttemptMatchInfoShift(
  adapter: SqliteAdapter,
  tableStr: string,
  queryStr: string,
  isValidFormatKeyword: boolean,
): Promise<boolean> {
  if (!isValidFormatKeyword) {
    return true;
  }
  const dbList = await adapter.executeReadQuery("PRAGMA database_list");
  const cleanFirst = tableStr
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim()
    .toLowerCase();
  const cleanSecond = queryStr
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim()
    .toLowerCase();
  return (dbList.rows ?? []).some((r) => {
    const s = typeof r["name"] === "string" ? r["name"].toLowerCase() : "";
    return s !== "" && (s === cleanFirst || s === cleanSecond);
  });
}

async function tryShiftFormatAsMatchInfoColumn(
  adapter: SqliteAdapter,
  params: Record<string, unknown>,
  rawTable: string,
  rawFmtCol: string,
): Promise<unknown> {
  try {
    const mainRes = await resolveFtsTableOrQualifiedColumn(
      adapter,
      rawTable,
      undefined,
      false,
    );
    const pragmaS = mainRes.resolved.schema
      ? `${quoteSingleIdentifier(mainRes.resolved.schema)}.`
      : "";
    const colRows = await adapter.executeReadQuery(
      `PRAGMA ${pragmaS}table_info(${quoteSingleIdentifier(mainRes.resolved.table)})`,
      [],
    );
    const validCols = (colRows.rows ?? []).map((r) => String(r["name"]));
    const effS = mainRes.resolved.schema || "main";
    if (
      isFtsAllColumnsWildcard(rawFmtCol, validCols, mainRes.resolved.table, effS) ||
      resolveFtsColumn(rawFmtCol, validCols, mainRes.resolved.table, effS)
        .bareCol !== ""
    ) {
      const shiftedCol: Record<string, unknown> = {
        ...params,
        schema: mainRes.resolved.schema,
        table: mainRes.resolved.table,
        columns:
          mainRes.derivedColumn !== undefined
            ? [mainRes.derivedColumn, rawFmtCol]
            : [rawFmtCol],
      };
      Reflect.deleteProperty(shiftedCol, "format");
      return shiftedCol;
    }
  } catch {
    // Keep original params so normal format validation error is reported
  }
  return params;
}

export async function shiftPositionalFtsMatchInfoParams(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<unknown> {
  if (
    !isPlainRecord(params) ||
    params["schema"] !== undefined ||
    typeof params["table"] !== "string" ||
    typeof params["query"] !== "string" ||
    typeof params["format"] !== "string" ||
    params["format"].trim() === ""
  ) {
    return params;
  }

  const isValidFormatKeyword = /^(?:bm25|rank|summary|raw)$/i.test(
    params["format"].trim().replace(/^["'`]|["'`]$/g, "").trim(),
  );
  const shouldAttemptShift = await shouldAttemptMatchInfoShift(
    adapter,
    params["table"],
    params["query"],
    isValidFormatKeyword,
  );
  if (!shouldAttemptShift) {
    return params;
  }

  try {
    const shiftedRes = await resolveFtsTableOrQualifiedColumn(
      adapter,
      params["query"],
      params["table"],
      true,
    );
    const shifted: Record<string, unknown> = {
      ...params,
      schema: shiftedRes.resolved.schema,
      table: shiftedRes.resolved.table,
      query: params["format"],
      ...(shiftedRes.derivedColumn !== undefined
        ? { columns: [shiftedRes.derivedColumn] }
        : {}),
    };
    Reflect.deleteProperty(shifted, "format");
    return shifted;
  } catch {
    if (!isValidFormatKeyword && params["columns"] === undefined) {
      return tryShiftFormatAsMatchInfoColumn(
        adapter,
        params,
        params["table"],
        params["format"],
      );
    }
  }
  return params;
}

async function buildUnshiftedMatchInfoPayload(
  adapter: SqliteAdapter,
  unshiftedRes: Awaited<ReturnType<typeof resolveFtsTableOrQualifiedColumn>>,
  effectiveParams: Record<string, unknown>,
  input: MatchInfoParsed,
  validationParse: (val: unknown) => MatchInfoParsed,
): Promise<{
  input: MatchInfoParsed;
  resolved: { schema: string; table: string; displayTable: string };
  createSql: string;
}> {
  const thirdArgStr = input.query;
  const pragmaS = unshiftedRes.resolved.schema
    ? `${quoteSingleIdentifier(unshiftedRes.resolved.schema)}.`
    : "";
  const colRows = await adapter.executeReadQuery(
    `PRAGMA ${pragmaS}table_info(${quoteSingleIdentifier(unshiftedRes.resolved.table)})`,
    [],
  );
  const validCols = (colRows.rows ?? []).map((r) => String(r["name"]));
  const effS = unshiftedRes.resolved.schema || "main";
  let isThirdCol = false;
  if (input.columns === undefined) {
    try {
      isThirdCol =
        isFtsAllColumnsWildcard(
          thirdArgStr,
          validCols,
          unshiftedRes.resolved.table,
          effS,
        ) ||
        resolveFtsColumn(
          thirdArgStr,
          validCols,
          unshiftedRes.resolved.table,
          effS,
        ).bareCol !== "";
    } catch {
      isThirdCol = false;
    }
  }
  const shouldTreatThirdAsCol =
    isThirdCol ||
    (effectiveParams["format"] !== undefined &&
      input.columns === undefined &&
      !/^(?:bm25|rank|summary|raw)$/i.test(thirdArgStr.trim()));
  const unshiftedPayload: Record<string, unknown> = {
    ...effectiveParams,
    schema: unshiftedRes.resolved.schema,
    table: unshiftedRes.resolved.table,
    query: input.table,
    ...(shouldTreatThirdAsCol
      ? {
          columns:
            unshiftedRes.derivedColumn !== undefined
              ? [unshiftedRes.derivedColumn, thirdArgStr]
              : [thirdArgStr],
        }
      : { format: thirdArgStr }),
  };
  if (
    shouldTreatThirdAsCol &&
    typeof unshiftedPayload["format"] === "string" &&
    !/^(?:bm25|rank)$/i.test(unshiftedPayload["format"].trim())
  ) {
    Reflect.deleteProperty(unshiftedPayload, "format");
  }
  return {
    input: validationParse(unshiftedPayload),
    resolved: unshiftedRes.resolved,
    createSql: unshiftedRes.createSql,
  };
}

interface MatchInfoRecoveryResult {
  input: MatchInfoParsed;
  resolved: { schema: string; table: string; displayTable: string };
  createSql: string;
}

async function tryUnshiftMatchInfoSchemaParam(
  adapter: SqliteAdapter,
  effectiveParams: unknown,
  input: MatchInfoParsed,
  validationParse: (val: unknown) => MatchInfoParsed,
): Promise<MatchInfoRecoveryResult | undefined> {
  if (input.schema === undefined || !isPlainRecord(effectiveParams)) {
    return undefined;
  }
  let unshiftedRes:
    | Awaited<ReturnType<typeof resolveFtsTableOrQualifiedColumn>>
    | undefined;
  try {
    unshiftedRes = await resolveFtsTableOrQualifiedColumn(
      adapter,
      input.schema,
      undefined,
      false,
    );
  } catch {
    unshiftedRes = undefined;
  }
  if (unshiftedRes === undefined) {
    return undefined;
  }
  return buildUnshiftedMatchInfoPayload(
    adapter,
    unshiftedRes,
    effectiveParams,
    input,
    validationParse,
  );
}

async function tryShiftMatchInfoFormatParam(
  adapter: SqliteAdapter,
  effectiveParams: unknown,
  input: MatchInfoParsed,
  err: unknown,
): Promise<MatchInfoRecoveryResult | undefined> {
  if (
    input.schema !== undefined ||
    !isPlainRecord(effectiveParams) ||
    typeof effectiveParams["format"] !== "string" ||
    effectiveParams["format"].trim() === ""
  ) {
    return undefined;
  }
  try {
    const shiftedRes = await resolveFtsTableOrQualifiedColumn(
      adapter,
      input.query,
      input.table,
      true,
    );
    return {
      input: {
        ...input,
        schema: shiftedRes.resolved.schema,
        table: shiftedRes.resolved.table,
        query: effectiveParams["format"],
        format: "bm25",
        ...(shiftedRes.derivedColumn !== undefined
          ? { columns: [shiftedRes.derivedColumn] }
          : {}),
      },
      resolved: shiftedRes.resolved,
      createSql: shiftedRes.createSql,
    };
  } catch {
    throw err;
  }
}

export async function recoverPositionalFtsMatchInfoFailure(
  adapter: SqliteAdapter,
  effectiveParams: unknown,
  input: MatchInfoParsed,
  validationParse: (val: unknown) => MatchInfoParsed,
  err: unknown,
): Promise<MatchInfoRecoveryResult> {
  const unshifted = await tryUnshiftMatchInfoSchemaParam(
    adapter,
    effectiveParams,
    input,
    validationParse,
  );
  if (unshifted !== undefined) {
    return unshifted;
  }

  const shifted = await tryShiftMatchInfoFormatParam(
    adapter,
    effectiveParams,
    input,
    err,
  );
  if (shifted !== undefined) {
    return shifted;
  }

  if (
    err instanceof ResourceNotFoundError &&
    input.columns === undefined &&
    (input.table.includes(".") || (input.schema?.includes(".") ?? false))
  ) {
    try {
      const derivedRes = await resolveFtsTableOrQualifiedColumn(
        adapter,
        input.table,
        input.schema,
        true,
      );
      if (derivedRes.derivedColumn === undefined) {
        throw err;
      }
      return {
        input: {
          ...input,
          schema: derivedRes.resolved.schema,
          table: derivedRes.resolved.table,
          columns: [derivedRes.derivedColumn],
        },
        resolved: derivedRes.resolved,
        createSql: derivedRes.createSql,
      };
    } catch {
      throw err;
    }
  }
  throw err;
}

export async function shiftPositionalFtsHeadlineParseFailure(
  adapter: SqliteAdapter,
  params: unknown,
  validationParse: (val: unknown) => HeadlineParsed,
  parseErr: unknown,
): Promise<HeadlineParsed> {
  if (
    !isPlainRecord(params) ||
    params["schema"] !== undefined ||
    typeof params["table"] !== "string" ||
    typeof params["query"] !== "string" ||
    typeof params["column"] !== "string"
  ) {
    throw parseErr;
  }
  try {
    const shiftedRes = await resolveFtsTableOrQualifiedColumn(
      adapter,
      params["query"],
      params["table"],
      true,
    );
    const shifted: Record<string, unknown> = {
      ...params,
      schema: shiftedRes.resolved.schema,
      table: shiftedRes.resolved.table,
      query: params["column"],
    };
    if (
      typeof params["startSel"] === "string" &&
      params["stopSel"] === undefined
    ) {
      shifted["column"] = params["startSel"];
      Reflect.deleteProperty(shifted, "startSel");
    } else if (shiftedRes.derivedColumn !== undefined) {
      shifted["column"] = shiftedRes.derivedColumn;
    } else {
      Reflect.deleteProperty(shifted, "column");
    }
    return validationParse(shifted);
  } catch {
    throw parseErr;
  }
}
