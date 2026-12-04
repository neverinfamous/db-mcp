/**
 * Field-level Zod Preprocessors & Coercion Helpers for SQLite PRAGMA Admin Schemas
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { hasSparseArrayHole } from "./backup-analyze-container.js";
import {
  INVALID_ADMIN_INPUT,
  unwrapAdminScalarItem,
  unwrapScalarFieldOrRejectObject,
} from "./backup-analyze-preprocess.js";

const coercePragmaOptimizeMask = (rawVal: unknown): unknown => {
  if (Array.isArray(rawVal) && hasSparseArrayHole(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const val = unwrapAdminScalarItem(rawVal);
  if (val === INVALID_ADMIN_INPUT || val === undefined || val === null) {
    return INVALID_ADMIN_INPUT;
  }
  if (
    typeof val === "symbol" ||
    typeof val === "function" ||
    typeof val === "object"
  ) {
    return INVALID_ADMIN_INPUT;
  }
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    // [INVARIANT] Blank strings must fail mask validation rather than silently running default PRAGMA optimize.
    if (trimmed === "" || /^0[xbo]/i.test(trimmed)) {
      return val;
    }
    const num = Number(trimmed);
    if (Number.isNaN(num)) {
      return val;
    }
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
};

/** Coerce a scalar PRAGMA value (unwrapping single-item containers and normalizing `-0` / safe `bigint`). */
export const coercePragmaValue = (rawVal: unknown): unknown => {
  if (Array.isArray(rawVal) && hasSparseArrayHole(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const val = unwrapAdminScalarItem(rawVal);
  if (val === INVALID_ADMIN_INPUT || val === undefined || val === null) {
    return INVALID_ADMIN_INPUT;
  }
  if (
    typeof val === "symbol" ||
    typeof val === "function" ||
    typeof val === "object"
  ) {
    return INVALID_ADMIN_INPUT;
  }
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  return val;
};

/** Optional integer mask field for Code Mode handler validation on `sqlite_pragma_optimize`. */
export const OptionalPragmaOptimizeMask = buildValidatedPreprocessSchema(
  coercePragmaOptimizeMask,
  INVALID_ADMIN_INPUT,
  z
    .number()
    .int("Mask must be an integer")
    .min(0, "Mask must be a non-negative integer")
    .max(
      2147483647,
      "Mask exceeds maximum 32-bit signed integer (2147483647)",
    ),
  "Invalid mask: expected a non-negative 32-bit integer",
).optional();

/** Optional scalar value field for Code Mode handler validation on `sqlite_pragma_settings`. */
export const OptionalPragmaValue = buildValidatedPreprocessSchema(
  coercePragmaValue,
  INVALID_ADMIN_INPUT,
  z.union([z.string(), z.number(), z.boolean()]),
  "Invalid PRAGMA value: expected a string, number, or boolean",
).optional();

/** Handler-side schema identifier field unwrapping clean 1-item scalar containers and rejecting objects. */
export const pragmaSchemaScalarField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, false),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Schema cannot be empty")
    .max(100, "Schema name exceeds maximum allowed length of 100 characters"),
  "Invalid schema name: expected a non-empty string",
);

/** Handler-side PRAGMA name field preserving exact empty-name validation message. */
export const pragmaNameScalarField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, false),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "PRAGMA name cannot be empty")
    .max(
      100,
      "PRAGMA name exceeds maximum allowed length of 100 characters",
    ),
  "Invalid PRAGMA name: expected a non-empty string",
);

/** Handler-side table identifier field unwrapping clean 1-item scalar containers and rejecting objects. */
export const pragmaTableScalarField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, false),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Table name cannot be empty")
    .max(100, "Table name exceeds maximum allowed length of 100 characters"),
  "Invalid table name: expected a non-empty string",
);
