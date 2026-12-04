/**
 * Search Schema Hint, Fallback, and Direct/CodeMode Resolution Helpers
 * for Fuzzy & Phonetic Matching
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { parseTableReference, unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  FuzzyMatchCodeModeValidationSchema,
  FuzzyMatchValidationSchema,
  PhoneticMatchCodeModeValidationSchema,
  PhoneticMatchValidationSchema,
  extractDirectSearchDottedContext,
  type FuzzyMatchInput,
  type PhoneticMatchInput,
} from "../../schemas/text.js";
import { validateTableExists } from "./helpers-columns.js";
import { splitUnquotedDots, VALID_PHONETIC_ALGORITHMS, isOneOf } from "./helpers-preprocess-core.js";
import { preprocessFuzzyParams, preprocessPhoneticParams } from "./helpers-preprocess-search.js";
import { resolveTextSchemaTarget } from "./helpers-schema-target.js";
import {
  extractShiftedSearchFallback,
  parseSearchInputWithFallback,
  resolveSearchTableExists,
} from "./helpers-table-resolution.js";
import { resolvePhoneticAlgorithm } from "./helpers-validate-resolution.js";
import { validateColumnExists } from "./helpers.js";
import { resolveDirectSingleColumnTarget } from "./regex-target.js";

/**
 * Strip matching explicit `schema` prefix from `table` so `resolveTextSchemaTarget`
 * receives the bare table hint needed for swapped Code Mode `(table, schema)` checks.
 */
export function getSchemaTableHint(
  table: string,
  schema: string | undefined,
): string {
  if (schema === undefined) return table;
  const parsed = parseTableReference(table);
  if (
    parsed.schema !== undefined &&
    unquoteIdentifier(parsed.schema).toLowerCase() ===
      unquoteIdentifier(schema.trim()).toLowerCase()
  ) {
    return parsed.table;
  }
  return table;
}

function resolveSearchTarget(
  adapter: SqliteAdapter,
  input: Parameters<typeof resolveSearchTableExists>[1] & { schema?: string | undefined },
  shiftedFallback?: Parameters<typeof resolveSearchTableExists>[2],
  deferredError?: Error,
): Promise<{ schema: string; table: string }> {
  return resolveTextSchemaTarget(
    adapter,
    input.schema,
    () => resolveSearchTableExists(adapter, input, shiftedFallback, deferredError),
    getSchemaTableHint(input.table, input.schema),
  );
}

function normalizePhoneticAlgorithmValue(rawAlgorithm: string): string {
  return rawAlgorithm
    .trim()
    .replace(/^["'`]|["'`]$/g, "")
    .trim()
    .toLowerCase();
}

function assertValidPhoneticAlgorithm(algorithm: string, rawAlgorithm: string): void {
  if (!isOneOf(algorithm, VALID_PHONETIC_ALGORITHMS)) {
    throw new ValidationError(
      `Invalid algorithm '${rawAlgorithm}'. Must be one of: ${VALID_PHONETIC_ALGORITHMS.join(", ")}`,
    );
  }
}

/**
 * Resolve Direct MCP or Code Mode parameters, schema, table, and column for `sqlite_fuzzy_match`.
 */
export async function resolveFuzzyMatchRequest(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<{
  input: FuzzyMatchInput;
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
}> {
  if (!isCodeMode) {
    const input = FuzzyMatchValidationSchema.parse(params);
    const resolved = await resolveDirectSingleColumnTarget(
      adapter,
      params,
      {
        table: input.table,
        column: input.column,
        schema: input.schema,
      },
      extractDirectSearchDottedContext,
      true,
    );
    input.table = resolved.table;
    input.column = resolved.column;
    return {
      input,
      tableCheck: resolved.tableCheck,
      resolvedCol: resolved.resolvedCol,
    };
  }

  const shiftedFallback = extractShiftedSearchFallback(params, "fuzzy");
  const { input, deferredError } = parseSearchInputWithFallback(
    FuzzyMatchCodeModeValidationSchema,
    preprocessFuzzyParams(params),
    shiftedFallback,
  );
  const tableCheck = await resolveSearchTarget(
    adapter,
    input,
    shiftedFallback,
    deferredError,
  );
  const resolvedCol = await validateColumnExists(adapter, input.table, input.column);
  return { input, tableCheck, resolvedCol };
}

function parseValidPhoneticAlgorithm(
  rawAlgorithm: string,
  errorRawAlgorithm: string,
): "soundex" | "metaphone" {
  const algorithm = normalizePhoneticAlgorithmValue(rawAlgorithm);
  if (algorithm === "soundex" || algorithm === "metaphone") {
    return algorithm;
  }
  throw new ValidationError(
    `Invalid algorithm '${errorRawAlgorithm}'. Must be one of: ${VALID_PHONETIC_ALGORITHMS.join(", ")}`,
  );
}

/**
 * Resolve Direct MCP or Code Mode parameters, algorithm, schema, table, and column
 * for `sqlite_phonetic_match`.
 */
export async function resolvePhoneticMatchRequest(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<{
  input: PhoneticMatchInput;
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
  algorithm: "soundex" | "metaphone";
}> {
  if (!isCodeMode) {
    const input = PhoneticMatchValidationSchema.parse(params);
    const algorithm = parseValidPhoneticAlgorithm(
      input.algorithm,
      input.algorithm,
    );
    const resolved = await resolveDirectSingleColumnTarget(
      adapter,
      params,
      {
        table: input.table,
        column: input.column,
        schema: input.schema,
      },
      extractDirectSearchDottedContext,
      true,
    );
    input.table = resolved.table;
    input.column = resolved.column;
    return {
      input,
      tableCheck: resolved.tableCheck,
      resolvedCol: resolved.resolvedCol,
      algorithm,
    };
  }

  const shiftedFallback = extractShiftedSearchFallback(params, "phonetic");
  const { input, deferredError } = parseSearchInputWithFallback(
    PhoneticMatchCodeModeValidationSchema,
    preprocessPhoneticParams(params),
    shiftedFallback,
  );
  const tableBeforeAlgo = input.table;
  const rawAlgo = await resolvePhoneticAlgorithm(adapter, input);
  assertValidPhoneticAlgorithm(rawAlgo, input.algorithm);
  const tableCheck = await resolveSearchTarget(
    adapter,
    input,
    input.table === tableBeforeAlgo ? shiftedFallback : undefined,
    deferredError,
  );
  const algorithm = parseValidPhoneticAlgorithm(
    input.algorithm,
    input.algorithm,
  );
  const resolvedCol = await validateColumnExists(adapter, input.table, input.column);
  return { input, tableCheck, resolvedCol, algorithm };
}

/**
 * Recover shifted `(table.column, search, algorithm)` calls where `search` holds
 * `'soundex'`/`'metaphone'` and `table` did not exist verbatim. Skipped when `schema`
 * was provided explicitly so missing schemas still raise `DATABASE_NOT_FOUND`.
 */
export async function tryResolvePhoneticAlgoFallback(
  adapter: SqliteAdapter,
  input: {
    schema?: string | undefined;
    table: string;
    column: string;
    search: string;
    algorithm?: string | undefined;
  },
): Promise<{ schema: string; table: string } | undefined> {
  if (
    input.schema !== undefined ||
    input.algorithm === undefined ||
    !/^['"`]?\s*(?:soundex|metaphone)\s*['"`]?$/i.test(input.search.trim())
  ) {
    return undefined;
  }
  const rawParts = splitUnquotedDots(
    unquoteIdentifier(input.table.trim()),
  ).filter((p) => p !== "");
  const parts =
    rawParts.length === 2 &&
    rawParts[0] !== undefined &&
    rawParts[1] !== undefined &&
    ["main", "temp"].includes(unquoteIdentifier(rawParts[0]).toLowerCase())
      ? [
          rawParts[0],
          ...splitUnquotedDots(unquoteIdentifier(rawParts[1])).filter(
            (p) => p !== "",
          ),
        ]
      : rawParts;
  if (parts.length < 2) {
    return undefined;
  }
  const candidateTbl = parts.slice(0, -1).join(".");
  const candidateCol = parts[parts.length - 1] ?? "";
  if (candidateTbl === "" || candidateCol === "") {
    return undefined;
  }
  try {
    const tableCheck = await validateTableExists(adapter, candidateTbl);
    input.algorithm = input.search;
    input.search = input.column;
    input.table = candidateTbl;
    input.column = candidateCol;
    return tableCheck;
  } catch {
    return undefined;
  }
}
