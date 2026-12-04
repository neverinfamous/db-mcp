/**
 * Pragma Settings Intent Resolution
 *
 * Extracted from `pragma-settings.ts` to keep modules concise and <= 450 lines.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  PragmaSettingsCodeModeValidationSchema,
  PragmaSettingsValidationSchema,
} from "../../schemas/admin.js";
import {
  ALLOWED_WRITE_PRAGMAS,
  validateAndFormatPragmaValue,
  validateAdminSchemaIdentifier,
  getAttachedDatabaseNames,
} from "./helpers.js";

export const stripBalancedPragmaQuotes = (part: string): string => {
  const t = part.trim();
  if (t.length < 2) return t;
  if (
    (t.startsWith('"') && t.endsWith('"') && !t.slice(1, -1).includes('"')) ||
    (t.startsWith("'") && t.endsWith("'") && !t.slice(1, -1).includes("'")) ||
    (t.startsWith("`") && t.endsWith("`") && !t.slice(1, -1).includes("`")) ||
    (t.startsWith("[") &&
      t.endsWith("]") &&
      !t.slice(1, -1).includes("[") &&
      !t.slice(1, -1).includes("]"))
  ) {
    return t.slice(1, -1).trim();
  }
  return t;
};

export const MUTATING_READLESS_PRAGMAS: ReadonlySet<string> = new Set([
  "wal_checkpoint",
  "incremental_vacuum",
  "optimize",
  "shrink_memory",
]);

export interface ResolvedPragmaSettingsIntent {
  targetSchema: string | undefined;
  cleanPragmaName: string;
  basePragmaName: string;
  targetValue: string | number | boolean | undefined;
  canonicalPragma: string;
  sqlPragma: string;
  isMutating: boolean;
}

function parseAndValidatePragmaParts(
  rawPragma: string,
  rawSchema: string | undefined,
  isCodeMode: boolean,
): {
  pragmaParts: string[];
  explicitSchema: string | undefined;
  targetSchema: string | undefined;
  cleanPragmaName: string;
  basePragmaName: string;
} {
  const rawParts = (
    isCodeMode ? stripBalancedPragmaQuotes(rawPragma) : rawPragma.trim()
  ).split(".");
  if (rawParts.length > 2) {
    throw new ValidationError("Invalid PRAGMA name", "VALIDATION_ERROR", {
      suggestion:
        "PRAGMA names must be alphanumeric and underscores only, optionally prefixed with a schema",
    });
  }

  const pragmaParts = rawParts.map(stripBalancedPragmaQuotes);
  for (const part of pragmaParts) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(part)) {
      throw new ValidationError("Invalid PRAGMA name", "VALIDATION_ERROR", {
        suggestion:
          "PRAGMA names must be alphanumeric and underscores only, optionally prefixed with a schema",
      });
    }
  }

  const explicitSchema =
    rawSchema !== undefined
      ? validateAdminSchemaIdentifier(rawSchema)
      : undefined;

  if (
    pragmaParts.length === 2 &&
    explicitSchema !== undefined &&
    pragmaParts[0] !== undefined &&
    pragmaParts[0].toLowerCase() !== explicitSchema.toLowerCase()
  ) {
    throw new ValidationError(
      `Conflicting schema specifications: '${pragmaParts[0]}' in pragma vs '${explicitSchema}' in schema parameter`,
      "VALIDATION_ERROR",
      {
        suggestion:
          "Specify the schema either in the pragma string or in the schema parameter, not both with different values.",
      },
    );
  }

  const targetSchema =
    explicitSchema ?? (pragmaParts.length === 2 ? pragmaParts[0] : undefined);
  const cleanPragmaName =
    (pragmaParts.length === 2 ? pragmaParts[1] : pragmaParts[0]) ?? "";
  return {
    pragmaParts,
    explicitSchema,
    targetSchema,
    cleanPragmaName,
    basePragmaName: cleanPragmaName.toLowerCase(),
  };
}

function isValidWritePragmaValue(
  cleanPragmaName: string,
  basePragmaName: string,
  targetValue: string,
): boolean {
  if (!ALLOWED_WRITE_PRAGMAS.has(basePragmaName)) {
    return false;
  }
  try {
    validateAndFormatPragmaValue(cleanPragmaName, basePragmaName, targetValue);
    return true;
  } catch {
    return false;
  }
}

async function disambiguateImplicitSchemaValue(
  adapter: SqliteAdapter | undefined,
  targetSchema: string | undefined,
  cleanPragmaName: string,
  basePragmaName: string,
  targetValue: string,
): Promise<{
  targetSchema: string | undefined;
  cleanPragmaName: string;
  basePragmaName: string;
  targetValue: string | number | boolean | undefined;
}> {
  if (isValidWritePragmaValue(cleanPragmaName, basePragmaName, targetValue)) {
    return { targetSchema, cleanPragmaName, basePragmaName, targetValue };
  }
  const strippedVal = stripBalancedPragmaQuotes(targetValue);
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(strippedVal)) {
    return { targetSchema, cleanPragmaName, basePragmaName, targetValue };
  }
  const dbNames =
    adapter !== undefined ? await getAttachedDatabaseNames(adapter) : ["main", "temp"];
  if (dbNames.some((n) => n.toLowerCase() === strippedVal.toLowerCase())) {
    return { targetSchema: strippedVal, cleanPragmaName, basePragmaName, targetValue: undefined };
  }
  if (
    basePragmaName !== "main" &&
    basePragmaName !== "temp" &&
    dbNames.some((n) => n.toLowerCase() === basePragmaName)
  ) {
    return {
      targetSchema: cleanPragmaName,
      cleanPragmaName: strippedVal,
      basePragmaName: strippedVal.toLowerCase(),
      targetValue: undefined,
    };
  }
  return { targetSchema, cleanPragmaName, basePragmaName, targetValue };
}

async function disambiguateCodeModePragmaArgs(
  adapter: SqliteAdapter | undefined,
  explicitSchema: string | undefined,
  inputSchema: string | undefined,
  initialTargetSchema: string | undefined,
  initialCleanPragmaName: string,
  initialTargetValue: string | number | boolean | undefined,
): Promise<{
  targetSchema: string | undefined;
  cleanPragmaName: string;
  basePragmaName: string;
  targetValue: string | number | boolean | undefined;
}> {
  let targetSchema = initialTargetSchema;
  let cleanPragmaName = initialCleanPragmaName;
  let basePragmaName = cleanPragmaName.toLowerCase();
  let targetValue = initialTargetValue;

  if (explicitSchema === undefined && typeof targetValue === "string") {
    return disambiguateImplicitSchemaValue(
      adapter,
      targetSchema,
      cleanPragmaName,
      basePragmaName,
      targetValue,
    );
  }

  if (
    targetSchema !== undefined &&
    targetSchema.toLowerCase() !== "main" &&
    targetSchema.toLowerCase() !== "temp" &&
    basePragmaName !== "main" &&
    basePragmaName !== "temp" &&
    (targetValue !== undefined || /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(targetSchema))
  ) {
    const dbNames =
      adapter !== undefined ? await getAttachedDatabaseNames(adapter) : ["main", "temp"];
    if (
      !dbNames.some((n) => n.toLowerCase() === targetSchema?.toLowerCase()) &&
      dbNames.some((n) => n.toLowerCase() === basePragmaName)
    ) {
      const swappedSchema = cleanPragmaName;
      if (
        typeof targetValue === "string" &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(stripBalancedPragmaQuotes(targetValue))
      ) {
        cleanPragmaName = stripBalancedPragmaQuotes(targetValue);
        basePragmaName = cleanPragmaName.toLowerCase();
        targetValue = inputSchema ?? targetSchema;
        targetSchema = swappedSchema;
      } else {
        cleanPragmaName = targetSchema;
        basePragmaName = cleanPragmaName.toLowerCase();
        targetSchema = swappedSchema;
      }
    }
  }

  return { targetSchema, cleanPragmaName, basePragmaName, targetValue };
}

/**
 * Parse and disambiguate `sqlite_pragma_settings` parameters identically for both
 * Code Mode readonly guard inspection and live handler execution (preventing TOCTOU).
 */
export async function resolvePragmaSettingsIntent(
  params: unknown,
  adapter: SqliteAdapter | undefined,
  isCodeMode: boolean,
): Promise<ResolvedPragmaSettingsIntent> {
  // [INVARIANT] Gate Code Mode container/BigInt/blank-canonical/outer-qualified quote
  // heuristics behind isCodeMode === true so direct MCP calls validate literally.
  const input = isCodeMode
    ? PragmaSettingsCodeModeValidationSchema.parse(params)
    : PragmaSettingsValidationSchema.parse(params);
  const rawValue =
    input.value ?? input.newValue ?? input.new_value ?? input.val;

  const parts = parseAndValidatePragmaParts(
    input.pragma,
    input.schema,
    isCodeMode,
  );
  let { targetSchema, cleanPragmaName, basePragmaName } = parts;
  let targetValue = rawValue;

  // [INVARIANT] Only apply positional/swapped (pragma, schema) or 3-arg rotation heuristics in Code Mode;
  // direct MCP calls validate literal parameter bindings deterministically.
  if (parts.pragmaParts.length === 1 && isCodeMode) {
    const disambiguated = await disambiguateCodeModePragmaArgs(
      adapter,
      parts.explicitSchema,
      input.schema,
      targetSchema,
      cleanPragmaName,
      targetValue,
    );
    targetSchema = disambiguated.targetSchema;
    cleanPragmaName = disambiguated.cleanPragmaName;
    basePragmaName = disambiguated.basePragmaName;
    targetValue = disambiguated.targetValue;
  }

  const canonicalPragma =
    targetSchema !== undefined
      ? `${targetSchema}.${cleanPragmaName}`
      : cleanPragmaName;
  const sqlPragma =
    targetSchema !== undefined
      ? `${quoteSingleIdentifier(targetSchema)}.${cleanPragmaName}`
      : cleanPragmaName;
  const isMutating =
    targetValue !== undefined || MUTATING_READLESS_PRAGMAS.has(basePragmaName);

  return {
    targetSchema,
    cleanPragmaName,
    basePragmaName,
    targetValue,
    canonicalPragma,
    sqlPragma,
    isMutating,
  };
}
