/**
 * Dual-Schema Contracts & Input Normalization for `sqlite_transaction_execute`
 *
 * - `ExecuteInTransactionSchema`: top-level `.strict()` ZodObject without top-level
 *   `z.preprocess()` or field-level `.default(...)` so MCP `tools/list` emits full
 *   JSON Schema properties, descriptions, and `additionalProperties: false` without
 *   clobbering aliases during SDK pre-parse.
 * - `ExecuteInTransactionValidationSchema`: Direct MCP handler validation schema
 *   validating plain objects literally and rejecting containers (`Map`/`Set`/`Array`),
 *   non-plain JS objects (`Date`, `RegExp`, TypedArrays, `ArrayBuffer`, custom class
 *   instances), `Symbol` keys, own `__proto__`, speculative coercions, blank-primary
 *   fallbacks, and unknown keys.
 * - `ExecuteInTransactionCodeModeValidationSchema`: Code Mode handler validation
 *   schema preserving collection/alias/positional/coercion normalization when
 *   `context.isCodeMode === true`.
 */

import { z } from "zod";
import {
  flattenTxStatementItems,
  hasNonEmptyTxStatements,
  hasNonPlainTxValue,
  isBlankTxStr,
  isMapLike,
  isSetLike,
  isTxBoolLiteral,
  normalizeSingleArgTransactionExecute,
} from "../../../codemode/normalization/groups/transactions.js";
import { unquoteIdentifier } from "../../../utils/identifiers.js";
import { isPlainZeroArgObject, isRecord } from "../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../utils/zod-helpers.js";
import {
  clonePlainRecord,
  defineOwnProp,
  hasOwnProtoKey,
} from "./transaction-preprocess.js";
import { INVALID_TX_INPUT } from "./transaction-schemas.js";

export const TX_STMT_ALIAS_KEYS = [
  "queries",
  "sql",
  "query",
  "statement",
] as const;

export const TX_STMT_KEYS = ["statements", ...TX_STMT_ALIAS_KEYS] as const;

export const TX_ROLLBACK_ALIAS_KEYS = [
  "rollback_on_error",
  "atomic",
  "allOrNothing",
  "all_or_nothing",
] as const;

export const TX_ROLLBACK_KEYS = [
  "rollbackOnError",
  ...TX_ROLLBACK_ALIAS_KEYS,
] as const;

export const coerceTxBoolean = (val: unknown): unknown => {
  if (val === null || val === undefined || isBlankTxStr(val)) return undefined;
  const listVal = Array.isArray(val)
    ? (val as unknown[])
    : isSetLike(val)
      ? Array.from(val)
      : undefined;
  if (listVal !== undefined) {
    if (listVal.length === 0) return undefined;
    if (listVal.length === 1) return coerceTxBoolean(listVal[0]);
    const validBool = listVal.find((item) => isTxBoolLiteral(item));
    if (validBool !== undefined) return coerceTxBoolean(validBool);
    return val;
  }
  if (typeof val === "string") {
    const lower = unquoteIdentifier(val.trim()).trim().toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on") {
      return true;
    }
    if (
      lower === "false" ||
      lower === "0" ||
      lower === "no" ||
      lower === "off"
    ) {
      return false;
    }
  }
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  return val;
};

export const parseStatementArrayInput = (val: unknown): unknown => {
  if (typeof val === "string") {
    return flattenTxStatementItems([val]);
  }
  if (Array.isArray(val)) return flattenTxStatementItems(val as unknown[]);
  if (isSetLike(val)) return flattenTxStatementItems(val);
  if (val === undefined) return [];
  return val;
};

const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

const coerceSingleSqlOrArrayRegistrationField = (val: unknown): unknown => {
  if (val === undefined || val === null) {
    return undefined;
  }
  return typeof val === "string" ? [val] : val;
};

const TxStatementsArrayRegistrationField = z.preprocess(
  nullToUndefined,
  z.array(z.string()).optional(),
);

const TxSqlOrArrayRegistrationField = z.preprocess(
  coerceSingleSqlOrArrayRegistrationField,
  z.array(z.string()).optional(),
);

const TxBooleanRegistrationField = z.preprocess(
  nullToUndefined,
  z.boolean().optional(),
);

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_transaction_execute`.
 * Top-level `.strict()` ZodObject without top-level `z.preprocess()` or
 * field-level `.default(...)` so `tools/list` exposes full properties,
 * descriptions, and `additionalProperties: false` without clobbering aliases
 * or applying Code Mode coercions during SDK pre-parse.
 */
export const ExecuteInTransactionSchema = z
  .object({
    statements: TxStatementsArrayRegistrationField.describe(
      "Array of SQL statements to execute in order (required unless provided via an alias)",
    ),
    queries: TxStatementsArrayRegistrationField.describe("Alias for statements"),
    sql: TxSqlOrArrayRegistrationField.describe(
      "Alias for statements (SQL statement or array of SQL statements)",
    ),
    query: TxSqlOrArrayRegistrationField.describe(
      "Alias for statements (SQL statement or array of SQL statements)",
    ),
    statement: TxSqlOrArrayRegistrationField.describe(
      "Alias for statements (SQL statement or array of SQL statements)",
    ),
    rollbackOnError: TxBooleanRegistrationField.describe(
      "If true, rollback all changes when any statement fails (default: true)",
    ),
    rollback_on_error: TxBooleanRegistrationField.describe(
      "Alias for rollbackOnError",
    ),
    atomic: TxBooleanRegistrationField.describe("Alias for rollbackOnError"),
    allOrNothing: TxBooleanRegistrationField.describe(
      "Alias for rollbackOnError",
    ),
    all_or_nothing: TxBooleanRegistrationField.describe(
      "Alias for rollbackOnError",
    ),
  })
  .strict();

export const ExecuteInTransactionDirectPostPreprocessSchema = z
  .object({
    statements: z
      .array(z.string())
      .optional()
      .default([])
      .describe("Array of SQL statements to execute in order"),
    rollbackOnError: z
      .boolean()
      .optional()
      .default(true)
      .describe("If true, rollback all changes when any statement fails"),
  })
  .strict();

export const ExecuteInTransactionPostPreprocessSchema = z
  .object({
    statements: z
      .preprocess(parseStatementArrayInput, z.array(z.string()))
      .describe("Array of SQL statements to execute in order"),
    rollbackOnError: z
      .preprocess(coerceTxBoolean, z.boolean().optional().default(true))
      .describe("If true, rollback all changes when any statement fails"),
  })
  .strict();

const SINGLE_OR_ARRAY_STMT_ALIASES = new Set<string>(["sql", "query", "statement"]);

/** Direct MCP preprocessor: validates plain objects literally without container/coercion/blank-primary heuristics. */
export const preprocessDirectExecuteTransactionInput = (
  rawVal: unknown,
): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasOwnProtoKey(rawVal) ||
    hasNonPlainTxValue(rawVal)
  ) {
    return INVALID_TX_INPUT;
  }

  const obj = clonePlainRecord(rawVal);
  if (obj["statements"] === undefined || obj["statements"] === null) {
    const definedAlias = TX_STMT_ALIAS_KEYS.find(
      (k) => obj[k] !== undefined && obj[k] !== null,
    );
    if (definedAlias !== undefined) {
      const aliasVal = obj[definedAlias];
      defineOwnProp(
        obj,
        "statements",
        SINGLE_OR_ARRAY_STMT_ALIASES.has(definedAlias) &&
          typeof aliasVal === "string"
          ? [aliasVal]
          : aliasVal,
      );
    } else if (obj["statements"] === null) {
      Reflect.deleteProperty(obj, "statements");
    }
  }
  for (const k of TX_STMT_ALIAS_KEYS) {
    Reflect.deleteProperty(obj, k);
  }

  if (obj["rollbackOnError"] === undefined || obj["rollbackOnError"] === null) {
    const definedRb = TX_ROLLBACK_ALIAS_KEYS.find(
      (k) => obj[k] !== undefined && obj[k] !== null,
    );
    if (definedRb !== undefined) {
      defineOwnProp(obj, "rollbackOnError", obj[definedRb]);
    } else if (obj["rollbackOnError"] === null) {
      Reflect.deleteProperty(obj, "rollbackOnError");
    }
  }
  for (const k of TX_ROLLBACK_ALIAS_KEYS) {
    Reflect.deleteProperty(obj, k);
  }

  return obj;
};

/** Code Mode preprocessor: normalizes containers, tuples, aliases, blank fallbacks, and boolean literals. */
export const preprocessCodeModeExecuteTransactionInput = (
  rawVal: unknown,
): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (hasNonPlainTxValue(rawVal)) {
    return INVALID_TX_INPUT;
  }
  const unwrapped = normalizeSingleArgTransactionExecute(rawVal) ?? rawVal;
  if (hasNonPlainTxValue(unwrapped)) {
    return INVALID_TX_INPUT;
  }
  if (
    isRecord(unwrapped) &&
    !Array.isArray(unwrapped) &&
    !isMapLike(unwrapped) &&
    !isSetLike(unwrapped)
  ) {
    if (hasOwnProtoKey(unwrapped)) {
      return INVALID_TX_INPUT;
    }
    const obj = clonePlainRecord(unwrapped);
    if (!hasNonEmptyTxStatements(obj["statements"])) {
      const nonEmptyAlias = TX_STMT_ALIAS_KEYS.find((k) =>
        hasNonEmptyTxStatements(obj[k]),
      );
      if (nonEmptyAlias !== undefined) {
        defineOwnProp(obj, "statements", obj[nonEmptyAlias]);
      } else if (
        obj["statements"] === undefined ||
        obj["statements"] === null
      ) {
        const definedAlias = TX_STMT_ALIAS_KEYS.find(
          (k) => obj[k] !== undefined && obj[k] !== null,
        );
        if (definedAlias !== undefined) {
          defineOwnProp(obj, "statements", obj[definedAlias]);
        }
      }
    }
    for (const k of TX_STMT_ALIAS_KEYS) {
      Reflect.deleteProperty(obj, k);
    }

    if (
      obj["rollbackOnError"] === undefined ||
      obj["rollbackOnError"] === null ||
      isBlankTxStr(obj["rollbackOnError"])
    ) {
      const definedRb = TX_ROLLBACK_ALIAS_KEYS.find(
        (k) =>
          obj[k] !== undefined &&
          obj[k] !== null &&
          !isBlankTxStr(obj[k]),
      );
      if (definedRb !== undefined) {
        defineOwnProp(obj, "rollbackOnError", obj[definedRb]);
      }
    }
    for (const k of TX_ROLLBACK_ALIAS_KEYS) {
      Reflect.deleteProperty(obj, k);
    }
    return obj;
  }
  return unwrapped;
};

export const ExecuteInTransactionValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessDirectExecuteTransactionInput,
    INVALID_TX_INPUT,
    ExecuteInTransactionDirectPostPreprocessSchema,
  );

export const ExecuteInTransactionCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessCodeModeExecuteTransactionInput,
    INVALID_TX_INPUT,
    ExecuteInTransactionPostPreprocessSchema,
  );

export type ExecuteInTransactionInput = z.infer<
  typeof ExecuteInTransactionSchema
>;
export type ExecuteInTransactionValidationInput = z.infer<
  typeof ExecuteInTransactionValidationSchema
>;
export type ExecuteInTransactionCodeModeValidationInput = z.infer<
  typeof ExecuteInTransactionCodeModeValidationSchema
>;
