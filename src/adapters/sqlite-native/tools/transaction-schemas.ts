/**
 * Dual-Schema Contracts & Input Normalization for Native SQLite Transaction Tools
 *
 * - `BeginTransactionSchema` / `StatusTransactionSchema` / `SavepointSchema`:
 *   top-level `.strict()` ZodObjects without top-level `z.preprocess()` or
 *   field-level `.default(...)` so MCP `tools/list` emits full JSON Schema
 *   properties, descriptions, and `additionalProperties: false` without
 *   clobbering aliases during SDK pre-parse.
 * - `*ValidationSchema`: Direct MCP handler validation schemas validating
 *   plain objects literally and rejecting containers (`Map`/`Set`/`Array`),
 *   non-plain JS objects (`Date`, `RegExp`, TypedArrays, `ArrayBuffer`, custom
 *   class instances), `Symbol` keys, own `__proto__`, and unknown keys.
 * - `*CodeModeValidationSchema`: Code Mode handler validation schemas
 *   preserving collection/alias/positional normalization when
 *   `context.isCodeMode === true`.
 */

import { z } from "zod";
import { unquoteIdentifier } from "../../../utils/identifiers.js";
import { buildValidatedPreprocessSchema } from "../../../utils/zod-helpers.js";
import {
  BEGIN_ALIAS_KEYS,
  BEGIN_MODE_KEYS,
  coerceBeginModeField,
  hasNonPlainTxValue,
  INVALID_TX_INPUT,
  isMapInstance,
  isNonPlainTxObject,
  isSetInstance,
  preprocessDirectBeginTransactionInput,
  preprocessDirectSavepointInput,
  preprocessDirectStatusTransactionInput,
  preprocessSingleStringTxSchema,
  preprocessStatusTransactionInput,
  SAVEPOINT_ALIAS_KEYS,
  SAVEPOINT_NAME_KEYS,
} from "./transaction-preprocess.js";

export {
  BEGIN_ALIAS_KEYS,
  BEGIN_MODE_KEYS,
  coerceBeginModeField,
  hasNonPlainTxValue,
  INVALID_TX_INPUT,
  isMapInstance,
  isNonPlainTxObject,
  isSetInstance,
  preprocessDirectBeginTransactionInput,
  preprocessDirectSavepointInput,
  preprocessDirectStatusTransactionInput,
  preprocessSingleStringTxSchema,
  preprocessStatusTransactionInput,
  SAVEPOINT_ALIAS_KEYS,
  SAVEPOINT_NAME_KEYS,
};

const BeginModeRegistrationField = z.preprocess(
  coerceBeginModeField,
  z.enum(["deferred", "immediate", "exclusive"]).optional(),
);

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_transaction_begin`.
 * Top-level `.strict()` ZodObject without top-level `z.preprocess()` or
 * field-level `.default(...)` so `tools/list` exposes full properties,
 * descriptions, and `additionalProperties: false` without clobbering aliases.
 */
export const BeginTransactionSchema = z
  .object({
    mode: BeginModeRegistrationField.describe(
      "Transaction mode: deferred waits for first write, immediate acquires lock immediately, exclusive blocks all access",
    ),
    type: BeginModeRegistrationField.describe("Alias for mode"),
    transactionMode: BeginModeRegistrationField.describe("Alias for mode"),
    transaction_mode: BeginModeRegistrationField.describe("Alias for mode"),
    lockMode: BeginModeRegistrationField.describe("Alias for mode"),
    lock_mode: BeginModeRegistrationField.describe("Alias for mode"),
    isolation: BeginModeRegistrationField.describe("Alias for mode"),
    isolationLevel: BeginModeRegistrationField.describe("Alias for mode"),
    isolation_level: BeginModeRegistrationField.describe("Alias for mode"),
  })
  .strict();

export const BeginTransactionPostPreprocessSchema = z
  .object({
    mode: z
      .preprocess(
        coerceBeginModeField,
        z
          .enum(["deferred", "immediate", "exclusive"])
          .optional()
          .default("deferred"),
      )
      .describe(
        "Transaction mode: deferred waits for first write, immediate acquires lock immediately, exclusive blocks all access",
      ),
  })
  .strict();

export const BeginTransactionValidationSchema = buildValidatedPreprocessSchema(
  preprocessDirectBeginTransactionInput,
  INVALID_TX_INPUT,
  BeginTransactionPostPreprocessSchema,
);

export const BeginTransactionCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) =>
      preprocessSingleStringTxSchema(
        val,
        "mode",
        BEGIN_ALIAS_KEYS,
        BEGIN_MODE_KEYS,
        true,
      ),
    INVALID_TX_INPUT,
    BeginTransactionPostPreprocessSchema,
  );

/**
 * [BOUNDARY] MCP SDK registration schema for zero-argument transaction
 * control tools (`sqlite_transaction_status`, `commit`, `rollback`).
 */
export const StatusTransactionSchema = z.object({}).strict();

export const StatusTransactionValidationSchema = buildValidatedPreprocessSchema(
  preprocessDirectStatusTransactionInput,
  INVALID_TX_INPUT,
  StatusTransactionSchema,
);

export const StatusTransactionCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessStatusTransactionInput,
    INVALID_TX_INPUT,
    StatusTransactionSchema,
  );

const SavepointRegistrationField = z.preprocess(
  (val: unknown) => (val === null ? undefined : val),
  z.string().optional(),
);

/**
 * [BOUNDARY] MCP SDK registration schema for savepoint transaction tools
 * (`sqlite_transaction_savepoint`, `sqlite_transaction_release`,
 * `sqlite_transaction_rollback_to`).
 * Top-level `.strict()` ZodObject without top-level `z.preprocess()` or
 * field-level `.default(...)` so `tools/list` exposes full properties,
 * descriptions, and `additionalProperties: false` without clobbering aliases.
 */
export const SavepointSchema = z
  .object({
    name: SavepointRegistrationField.describe(
      "Savepoint name (required unless provided via an alias)",
    ),
    savepoint: SavepointRegistrationField.describe("Alias for name"),
    savepointName: SavepointRegistrationField.describe("Alias for name"),
    savepoint_name: SavepointRegistrationField.describe("Alias for name"),
    target: SavepointRegistrationField.describe("Alias for name"),
    to: SavepointRegistrationField.describe("Alias for name"),
  })
  .strict();

export const SavepointPostPreprocessSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .regex(/^[^\0]*$/, "Savepoint name cannot contain null bytes")
      .transform((s) => unquoteIdentifier(s.trim()).trim())
      .refine(
        (s) => s.length > 0,
        "Savepoint name cannot be empty or whitespace-only",
      )
      .refine(
        (s) => s.length <= 255,
        "Savepoint name cannot exceed 255 characters",
      )
      .describe("Savepoint name"),
  })
  .strict();

export const SavepointValidationSchema = buildValidatedPreprocessSchema(
  preprocessDirectSavepointInput,
  INVALID_TX_INPUT,
  SavepointPostPreprocessSchema,
);

export const SavepointCodeModeValidationSchema = buildValidatedPreprocessSchema(
  (val) =>
    preprocessSingleStringTxSchema(
      val,
      "name",
      SAVEPOINT_ALIAS_KEYS,
      SAVEPOINT_NAME_KEYS,
      false,
    ),
  INVALID_TX_INPUT,
  SavepointPostPreprocessSchema,
);

export type BeginTransactionInput = z.infer<typeof BeginTransactionSchema>;
export type BeginTransactionValidationInput = z.infer<
  typeof BeginTransactionValidationSchema
>;
export type StatusTransactionInput = z.infer<typeof StatusTransactionSchema>;
export type StatusTransactionValidationInput = z.infer<
  typeof StatusTransactionValidationSchema
>;
export type SavepointInput = z.infer<typeof SavepointSchema>;
export type SavepointValidationInput = z.infer<
  typeof SavepointValidationSchema
>;
export type SavepointCodeModeValidationInput = z.infer<
  typeof SavepointCodeModeValidationSchema
>;
