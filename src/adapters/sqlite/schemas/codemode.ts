import { z } from "zod";
import { ErrorResponseFields } from "../../../utils/errors/error-response-fields.js";
import { isPlainZeroArgObject } from "../../../codemode/normalization/primitives.js";
import { buildValidatedPreprocessSchema } from "../../../utils/zod-helpers.js";

const CANONICAL_INT_RE = /^-?(?:0|[1-9]\d*)$/;

/**
 * Coerce canonical integer string values to numbers for MCP parameter safety.
 */
const coerceNumber = (val: unknown): unknown => {
  if (val === undefined || val === null) return undefined;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!CANONICAL_INT_RE.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isSafeInteger(num) ? num : val;
  }
  return val;
};

const INVALID_CODEMODE_INPUT = Symbol("INVALID_CODEMODE_INPUT");

/**
 * Preprocess handler-level `sqlite_execute_code` parameters to resolve `readOnly`
 * and `read_only` aliases with fail-safe OR semantics:
 * - If any of `readonly`, `readOnly`, or `read_only` is `true`, `readonly` resolves to `true`.
 * - If any provided alias is a non-boolean (e.g., `"false"`, `123`), pass it through
 *   so `z.boolean()` rejects cleanly with `VALIDATION_ERROR` instead of failing open.
 */
function preprocessExecuteCodeInput(rawVal: unknown): unknown {
  if (!isPlainZeroArgObject(rawVal)) {
    return INVALID_CODEMODE_INPUT;
  }

  const readonlyKeys = ["readonly", "readOnly", "read_only"] as const;
  let hasTrue = false;
  let hasExplicitFalse = false;
  let invalidReadonlyVal: unknown = INVALID_CODEMODE_INPUT;

  for (const key of readonlyKeys) {
    if (key in rawVal) {
      const val: unknown = Reflect.get(rawVal, key);
      if (val === undefined || val === null) {
        continue;
      }
      if (typeof val !== "boolean") {
        invalidReadonlyVal = val;
        break;
      }
      if (val) {
        hasTrue = true;
      } else {
        hasExplicitFalse = true;
      }
    }
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawVal)) {
    if (k === "readOnly" || k === "read_only") {
      continue;
    }
    Object.defineProperty(out, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  if (invalidReadonlyVal !== INVALID_CODEMODE_INPUT) {
    out["readonly"] = invalidReadonlyVal;
  } else if (hasTrue) {
    out["readonly"] = true;
  } else if (hasExplicitFalse) {
    out["readonly"] = false;
  } else if (out["readonly"] === null) {
    Reflect.deleteProperty(out, "readonly");
  }

  return out;
}

// =============================================================================
// Input Schemas
// =============================================================================

export const ExecuteCodeSchema = z
  .object({
    code: z
      .string()
      .nullable()
      .optional()
      .describe(
        "JavaScript code to execute. Access all SQLite tools via sqlite.* API. " +
          "Use sqlite.help() to discover groups, sqlite.<group>.help() for methods. " +
          "Example: const tables = await sqlite.schema.listTables(); return tables;",
      ),
    timeout: z
      .union([z.number(), z.string()])
      .nullable()
      .optional()
      .describe(
        "Execution timeout in milliseconds (500-30000, default: 30000)",
      ),
    readonly: z
      .union([z.boolean(), z.string(), z.number()])
      .nullable()
      .optional()
      .describe(
        "Restrict to read-only operations (default: false). Also accepts readOnly / read_only aliases.",
      ),
    readOnly: z
      .union([z.boolean(), z.string(), z.number()])
      .nullable()
      .optional()
      .describe("Compatibility alias for readonly (fail-closed OR semantics)."),
    read_only: z
      .union([z.boolean(), z.string(), z.number()])
      .nullable()
      .optional()
      .describe("Compatibility alias for readonly (fail-closed OR semantics)."),
  })
  .strict();

const ExecuteCodeInnerValidationSchema = z
  .object({
    code: z.string(),
    timeout: z.preprocess(
      coerceNumber,
      z.number().int().optional().default(30000),
    ),
    readonly: z.boolean().optional().default(false),
  })
  .strict();

export const ExecuteCodeValidationSchema = buildValidatedPreprocessSchema(
  preprocessExecuteCodeInput,
  INVALID_CODEMODE_INPUT,
  ExecuteCodeInnerValidationSchema,
  "Invalid sqlite_execute_code parameters: expected a plain object with code, optional timeout, and optional readonly flag",
);

// =============================================================================
// Output Schemas
// =============================================================================

export const ExecuteCodeOutputSchema = z
  .object({
    success: z.boolean().describe("Whether execution completed successfully"),
    result: z.unknown().optional().describe("Return value from the code"),
    error: z.string().optional().describe("Error message if execution failed"),
    consoleOutput: z
      .array(z.string())
      .optional()
      .describe("Console output captured during execution"),
    metrics: z
      .object({
        wallTimeMs: z.number().describe("Wall clock time in milliseconds"),
        cpuTimeMs: z.number().describe("CPU time in milliseconds"),
        memoryUsedMb: z.number().describe("Memory used in MB"),
        tokenEstimate: z
          .number()
          .optional()
          .describe("Estimated token count of the result"),
      })
      .optional()
      .describe("Execution performance metrics"),
  })
  .extend(ErrorResponseFields.shape);

// Export types
export type ExecuteCodeInput = z.infer<typeof ExecuteCodeSchema>;
