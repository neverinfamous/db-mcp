/**
 * Text Validation & Phonetic Algorithm Resolution Helpers
 *
 * Resolves phonetic algorithms and table/column references for text validation,
 * regex, split, and formatting tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  VALID_PHONETIC_ALGORITHMS,
  isOneOf,
} from "./helpers-preprocess-core.js";
import { validateTableExists } from "./helpers-columns.js";
import {
  resolveDottedValidateFallback,
  resolveUnparsedValidateFallback,
  tryResolvePhoneticAttachedShift,
  tryResolvePhoneticMultiDotShift,
  type PhoneticAlgoInput,
  type ValidateTableCheck,
  type ValidateTableInput,
} from "./helpers-validate-table-fallback.js";

export async function resolvePhoneticAlgorithm(
  adapter: SqliteAdapter,
  input: PhoneticAlgoInput,
): Promise<string> {
  const algorithm = input.algorithm
    .trim()
    .replace(/^["'`]|["'`]$/g, "")
    .trim()
    .toLowerCase();
  if (isOneOf(algorithm, VALID_PHONETIC_ALGORITHMS)) {
    return algorithm;
  }
  const shifted =
    parseTableReference(input.table).schema === undefined
      ? await tryResolvePhoneticAttachedShift(adapter, input)
      : await tryResolvePhoneticMultiDotShift(adapter, input);
  return shifted ? "soundex" : algorithm;
}

export async function resolveTextValidateTableExists(
  adapter: SqliteAdapter,
  input: ValidateTableInput,
): Promise<ValidateTableCheck> {
  try {
    return await validateTableExists(adapter, input.table);
  } catch (err: unknown) {
    let parsedTbl = parseTableReference(input.table);
    if (
      parsedTbl.schema === undefined &&
      input.table.includes(".") &&
      unquoteIdentifier(input.table.trim()) !== input.table.trim()
    ) {
      parsedTbl = parseTableReference(unquoteIdentifier(input.table.trim()));
    }
    if (parsedTbl.schema === undefined) {
      const check = await resolveUnparsedValidateFallback(adapter, input);
      if (check !== undefined) {
        return check;
      }
    } else if (parsedTbl.schema !== "") {
      const check = await resolveDottedValidateFallback(adapter, input, {
        schema: parsedTbl.schema,
        table: parsedTbl.table,
      });
      if (check !== undefined) {
        return check;
      }
    }
    throw err;
  }
}
