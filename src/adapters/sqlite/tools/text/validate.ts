import {
  extractRowId,
  truncateSurrogateSafe,
} from "./helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { executeRegexSafely } from "./regex.js";
import {
  TextNormalizeSchema,
  TextNormalizeValidationSchema,
  TextNormalizeCodeModeValidationSchema,
  TextValidateSchema,
  TextValidateValidationSchema,
  TextValidateCodeModeValidationSchema,
  TextNormalizeOutputSchema,
  TextValidateOutputSchema,
} from "../../schemas/text.js";
import {
  decodeCellText,
  fetchTargetColumnRows,
  resolveNormalizedUnicodeMode,
  applyUnicodeNormalization,
  resolveValidatePatternChoice,
  resolveValidateRegexSpec,
} from "./validate-helpers.js";

async function handleTextNormalize(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const isCodeMode = context.isCodeMode === true;
    const input = isCodeMode
      ? TextNormalizeCodeModeValidationSchema.parse(params)
      : TextNormalizeValidationSchema.parse(params);

    const normalizedMode = resolveNormalizedUnicodeMode(input.mode);
    const {
      colName,
      valueAlias: normAlias,
      rawRows,
    } = await fetchTargetColumnRows(
      adapter,
      params,
      isCodeMode,
      input,
      "__mcp_norm_value__",
    );

    const rows: {
      rowid: number | string;
      original?: string | null;
      normalized: string | null;
      matches: boolean;
    }[] = [];

    for (let i = 0; i < rawRows.length; i++) {
      const row = rawRows[i];
      if (!row) continue;
      const rowid = extractRowId(row, i);
      const rawOriginal =
        row[normAlias] !== undefined ? row[normAlias] : row[colName];
      const original = decodeCellText(rawOriginal);
      if (original === null) {
        rows.push({ rowid, normalized: null, matches: true });
        continue;
      }
      const normalized = applyUnicodeNormalization(original, normalizedMode);
      const matches = original === normalized;
      rows.push({
        rowid,
        ...(matches
          ? {}
          : { original: truncateSurrogateSafe(original, 100, "...") }),
        normalized: truncateSurrogateSafe(normalized, 100, "..."),
        matches,
      });
    }

    return {
      success: true,
      rowCount: rows.length,
      rows,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Normalize text (Unicode normalization or accent stripping)
 */
export function createTextNormalizeTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_text_normalize",
    description:
      "Normalize text using Unicode normalization (NFC, NFD, NFKC, NFKD) or strip accents.",
    group: "text",
    inputSchema: TextNormalizeSchema,
    outputSchema: TextNormalizeOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Text Normalize"),
    handler: (params: unknown, context: RequestContext) =>
      handleTextNormalize(adapter, params, context),
  };
}

function collectValidateResults(
  rawRows: Record<string, unknown>[],
  values: (string | null)[],
  matchResults: boolean[],
  existingColumns: ReadonlySet<string>,
): {
  invalidRows: { value: string | null; rowid?: number | string }[];
  validCount: number;
} {
  const invalidRows: { value: string | null; rowid?: number | string }[] = [];
  let validCount = 0;

  for (let i = 0; i < rawRows.length; i++) {
    const row = rawRows[i];
    const value = values[i];
    if (!row || value === undefined) continue;

    if (matchResults[i]) {
      validCount++;
      continue;
    }

    const displayValue =
      value === null ? null : truncateSurrogateSafe(value, 100, "...");
    const syntheticRowidKey = existingColumns.has("__mcp_rowid__")
      ? "__mcp_internal_rowid_99__"
      : "__mcp_rowid__";
    const hasRowid =
      row[syntheticRowidKey] !== undefined ||
      (!existingColumns.has("__mcp_rowid__") && row["__rowid"] !== undefined);
    invalidRows.push(
      hasRowid
        ? { value: displayValue, rowid: extractRowId(row, i) }
        : { value: displayValue },
    );
  }

  return { invalidRows, validCount };
}

async function handleTextValidate(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const isCodeMode = context.isCodeMode === true;
    const input = isCodeMode
      ? TextValidateCodeModeValidationSchema.parse(params)
      : TextValidateValidationSchema.parse(params);

    const inputPattern = resolveValidatePatternChoice(input.pattern);
    let patternStr = "";
    let flagsStr = "";
    const resolvePattern = (): void => {
      ({ patternStr, flagsStr } = resolveValidateRegexSpec(
        inputPattern,
        input.pattern,
        input.customPattern,
        input.customFlags,
      ));
    };

    const {
      colName,
      valueAlias: valAlias,
      existingColumns,
      rawRows,
    } = await fetchTargetColumnRows(
      adapter,
      params,
      isCodeMode,
      input,
      "__mcp_val_value__",
      resolvePattern,
    );

    const values = rawRows.map((row) =>
      decodeCellText(
        row[valAlias] !== undefined ? row[valAlias] : row[colName],
        2,
      ),
    );
    const matchResults = executeRegexSafely(
      patternStr,
      values,
      "match",
      0,
      values.length,
      flagsStr,
    ).map((x) => x === true);

    const { invalidRows, validCount } = collectValidateResults(
      rawRows,
      values,
      matchResults,
      existingColumns,
    );

    const totalInvalid = invalidRows.length;
    const truncated = totalInvalid > input.maxInvalid;
    return {
      success: true,
      totalRows: rawRows.length,
      validCount,
      invalidCount: totalInvalid,
      invalidRows: truncated
        ? invalidRows.slice(0, input.maxInvalid)
        : invalidRows,
      ...(truncated ? { truncated: true } : {}),
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Validate text against common patterns
 */
export function createTextValidateTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_text_validate",
    description:
      "Validate text values against patterns: email, phone, URL, UUID, IPv4, or custom regex.",
    group: "text",
    inputSchema: TextValidateSchema,
    outputSchema: TextValidateOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Text Validate"),
    handler: (params: unknown, context: RequestContext) =>
      handleTextValidate(adapter, params, context),
  };
}
