/**
 * Dual-Schema Contracts & Input Normalization for `sqlite_transaction_execute`
 *
 * - `ExecuteInTransactionSchema`: top-level `.strict()` ZodObject without top-level
 *   `z.preprocess()` or field-level `.default(...)` so MCP `tools/list` emits full
 *   JSON Schema properties, descriptions, and `additionalProperties: false` without
 *   clobbering aliases during SDK pre-parse.
 * - `ExecuteInTransactionValidationSchema`: handler-side validation schema preserving
 *   Code Mode collection/alias normalization while rejecting non-plain JS objects
 *   (`Date`, `RegExp`, TypedArrays, `ArrayBuffer`, custom class instances), dirty
 *   containers, `Symbol` keys, and unknown keys.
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
import { isRecord } from "../../../utils/type-guards.js";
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

const coerceTxStatementsRegistrationField = (val: unknown): unknown => {
  if (val === undefined || val === null) {
    return undefined;
  }
  return parseStatementArrayInput(val);
};

const TxStatementsRegistrationField = z.preprocess(
  coerceTxStatementsRegistrationField,
  z.array(z.string()).optional(),
);

const TxBooleanRegistrationField = z.preprocess(
  coerceTxBoolean,
  z.boolean().optional(),
);

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_transaction_execute`.
 * Top-level `.strict()` ZodObject without top-level `z.preprocess()` or
 * field-level `.default(...)` so `tools/list` exposes full properties,
 * descriptions, and `additionalProperties: false` without clobbering aliases.
 */
export const ExecuteInTransactionSchema = z
  .object({
    statements: TxStatementsRegistrationField.describe(
      "Array of SQL statements to execute in order (required unless provided via an alias)",
    ),
    queries: TxStatementsRegistrationField.describe("Alias for statements"),
    sql: TxStatementsRegistrationField.describe(
      "Alias for statements (SQL statement or array of SQL statements)",
    ),
    query: TxStatementsRegistrationField.describe(
      "Alias for statements (SQL statement or array of SQL statements)",
    ),
    statement: TxStatementsRegistrationField.describe(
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

const preprocessExecuteTransactionInput = (rawVal: unknown): unknown => {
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
    const obj: Record<string, unknown> = { ...unwrapped };
    if (!hasNonEmptyTxStatements(obj["statements"])) {
      const nonEmptyAlias = TX_STMT_ALIAS_KEYS.find((k) =>
        hasNonEmptyTxStatements(obj[k]),
      );
      if (nonEmptyAlias !== undefined) {
        obj["statements"] = obj[nonEmptyAlias];
      } else if (
        obj["statements"] === undefined ||
        obj["statements"] === null
      ) {
        const definedAlias = TX_STMT_ALIAS_KEYS.find(
          (k) => obj[k] !== undefined && obj[k] !== null,
        );
        if (definedAlias !== undefined) {
          obj["statements"] = obj[definedAlias];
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
        obj["rollbackOnError"] = obj[definedRb];
      }
    }
    for (const k of TX_ROLLBACK_ALIAS_KEYS) {
      Reflect.deleteProperty(obj, k);
    }
    return obj;
  }
  return unwrapped;
};

export const ExecuteInTransactionValidationSchema = z.preprocess(
  preprocessExecuteTransactionInput,
  ExecuteInTransactionPostPreprocessSchema,
);

export type ExecuteInTransactionInput = z.infer<
  typeof ExecuteInTransactionSchema
>;
export type ExecuteInTransactionValidationInput = z.infer<
  typeof ExecuteInTransactionValidationSchema
>;
