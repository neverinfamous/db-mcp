/**
 * Pragma Settings Tool
 *
 * Get or set SQLite PRAGMA values with schema resolution and security validation.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { admin } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
  PermissionError,
} from "../../../../utils/errors/index.js";
import { createReadonlyViolationResponse } from "../../../../codemode/readonly-context.js";
import {
  PragmaSettingsCodeModeValidationSchema,
  PragmaSettingsOutputSchema,
  PragmaSettingsSchema,
  PragmaSettingsValidationSchema,
} from "../../schemas/admin.js";
import {
  ALLOWED_WRITE_PRAGMAS,
  SENSITIVE_PRAGMAS,
  ALLOWED_EMPTY_PRAGMAS,
  getPragmaValue,
  validateAndFormatPragmaValue,
  validateAdminSchemaIdentifier,
  getAttachedDatabaseNames,
  enrichAdminResourceError,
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

const WRITE_ONLY_SIDE_EFFECT_PRAGMAS: ReadonlySet<string> = new Set([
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
  let targetValue =
    input.value ?? input.newValue ?? input.new_value ?? input.val;

  const rawParts = (
    isCodeMode ? stripBalancedPragmaQuotes(input.pragma) : input.pragma.trim()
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
    input.schema !== undefined
      ? validateAdminSchemaIdentifier(input.schema)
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

  let targetSchema =
    explicitSchema ?? (pragmaParts.length === 2 ? pragmaParts[0] : undefined);
  let cleanPragmaName =
    (pragmaParts.length === 2 ? pragmaParts[1] : pragmaParts[0]) ?? "";
  let basePragmaName = cleanPragmaName.toLowerCase();

  // [INVARIANT] Only apply positional/swapped (pragma, schema) or 3-arg rotation heuristics in Code Mode;
  // direct MCP calls validate literal parameter bindings deterministically.
  if (pragmaParts.length === 1 && isCodeMode) {
    if (explicitSchema === undefined && typeof targetValue === "string") {
      let isValidWriteVal = false;
      if (ALLOWED_WRITE_PRAGMAS.has(basePragmaName)) {
        try {
          validateAndFormatPragmaValue(
            cleanPragmaName,
            basePragmaName,
            targetValue,
          );
          isValidWriteVal = true;
        } catch {
          isValidWriteVal = false;
        }
      }
      if (!isValidWriteVal) {
        const strippedVal = stripBalancedPragmaQuotes(targetValue);
        if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(strippedVal)) {
          const dbNames =
            adapter !== undefined
              ? await getAttachedDatabaseNames(adapter)
              : ["main", "temp"];
          if (
            dbNames.some((n) => n.toLowerCase() === strippedVal.toLowerCase())
          ) {
            targetSchema = strippedVal;
            targetValue = undefined;
          } else if (
            basePragmaName !== "main" &&
            basePragmaName !== "temp" &&
            dbNames.some((n) => n.toLowerCase() === basePragmaName)
          ) {
            targetSchema = cleanPragmaName;
            cleanPragmaName = strippedVal;
            basePragmaName = cleanPragmaName.toLowerCase();
            targetValue = undefined;
          }
        }
      }
    } else if (
      targetSchema !== undefined &&
      targetSchema.toLowerCase() !== "main" &&
      targetSchema.toLowerCase() !== "temp" &&
      basePragmaName !== "main" &&
      basePragmaName !== "temp" &&
      (targetValue !== undefined ||
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(targetSchema))
    ) {
      const dbNames =
        adapter !== undefined
          ? await getAttachedDatabaseNames(adapter)
          : ["main", "temp"];
      if (
        !dbNames.some((n) => n.toLowerCase() === targetSchema?.toLowerCase()) &&
        dbNames.some((n) => n.toLowerCase() === basePragmaName)
      ) {
        const swappedSchema = cleanPragmaName;
        if (
          targetValue !== undefined &&
          typeof targetValue === "string" &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(stripBalancedPragmaQuotes(targetValue))
        ) {
          cleanPragmaName = stripBalancedPragmaQuotes(targetValue);
          basePragmaName = cleanPragmaName.toLowerCase();
          targetValue = input.schema ?? targetSchema;
          targetSchema = swappedSchema;
        } else {
          cleanPragmaName = targetSchema;
          basePragmaName = cleanPragmaName.toLowerCase();
          targetSchema = swappedSchema;
        }
      }
    }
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

/**
 * Get or set PRAGMA values
 */
export function createPragmaSettingsTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_pragma_settings",
    description: "Get or set a PRAGMA value.",
    group: "admin",
    inputSchema: PragmaSettingsSchema,
    outputSchema: PragmaSettingsOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("PRAGMA Settings"),
    handler: async (_params: unknown, _context: RequestContext) => {
      let resolvedCanonicalPragma: string | undefined;
      try {
        const {
          targetSchema,
          basePragmaName,
          targetValue,
          canonicalPragma,
          sqlPragma,
          isMutating,
        } = await resolvePragmaSettingsIntent(
          _params,
          adapter,
          _context.isCodeMode === true,
        );
        resolvedCanonicalPragma = canonicalPragma;

        if (_context.readonly === true && isMutating) {
          return createReadonlyViolationResponse("pragmaSettings");
        }

        if (
          targetValue !== undefined &&
          !ALLOWED_WRITE_PRAGMAS.has(basePragmaName)
        ) {
          throw new PermissionError(
            `Mutating PRAGMA '${canonicalPragma}' is not permitted for security reasons`,
            "SECURITY_ERROR",
            {
              suggestion: "Only a specific allowlist of PRAGMAs can be modified",
            },
          );
        }

        if (
          targetSchema !== undefined &&
          targetSchema.toLowerCase() !== "main" &&
          targetSchema.toLowerCase() !== "temp"
        ) {
          const dbNames = await getAttachedDatabaseNames(adapter);
          if (
            !dbNames.some((n) => n.toLowerCase() === targetSchema.toLowerCase())
          ) {
            throw new ResourceNotFoundError(
              `Database '${targetSchema}' not found`,
              "DATABASE_NOT_FOUND",
              {
                resourceType: "database",
                resourceName: targetSchema,
                suggestion:
                  "Specify 'main', 'temp', or an attached database alias from sqlite_pragma_database_list.",
              },
            );
          }
        }

        const isSensitive = SENSITIVE_PRAGMAS.has(basePragmaName);

        if (targetValue !== undefined) {
          const safeValue = validateAndFormatPragmaValue(
            canonicalPragma,
            basePragmaName,
            targetValue,
          );

          // Get old value first
          const oldResult = await adapter.executeQuery(`PRAGMA ${sqlPragma}`);
          const oldValue =
            getPragmaValue(oldResult.rows, basePragmaName) ??
            (basePragmaName === "mmap_size" ? null : undefined);

          // skipValidation=true is passed here to bypass the strict regex checks in query-validation.ts
          // which normally block PRAGMA statements. This is safe because we've already enforced
          // an explicit ALLOWED_WRITE_PRAGMAS allowlist and value validation above.
          await adapter.rawQuery(
            `PRAGMA ${sqlPragma} = ${safeValue}`,
            undefined,
          );

          // Verify new value
          const newResult = await adapter.executeQuery(`PRAGMA ${sqlPragma}`);
          const newValue =
            getPragmaValue(newResult.rows, basePragmaName) ??
            (basePragmaName === "mmap_size" ? null : undefined);

          return {
            success: true,
            pragma: canonicalPragma,
            value: isSensitive ? "[REDACTED]" : newValue,
            oldValue: isSensitive ? "[REDACTED]" : oldValue,
            newValue: isSensitive ? "[REDACTED]" : newValue,
          };
        } else {
          if (isSensitive) {
            return {
              success: true,
              pragma: canonicalPragma,
              value: "[REDACTED]",
            };
          }

          // [INVARIANT] Reject side-effect-only PRAGMAs before executing SQL so errored
          // read calls never mutate sqlite_stat1 or memory before returning VALIDATION_ERROR.
          if (WRITE_ONLY_SIDE_EFFECT_PRAGMAS.has(basePragmaName)) {
            throw new ValidationError(
              `Unknown or write-only PRAGMA: '${canonicalPragma}'`,
              "VALIDATION_ERROR",
              {
                suggestion:
                  basePragmaName === "optimize"
                    ? "Use sqlite_pragma_optimize to run PRAGMA optimize, or verify the PRAGMA name is correct"
                    : "Verify the PRAGMA name is correct",
              },
            );
          }

          // Just read value
          const result = await adapter
            .executeQuery(`PRAGMA ${sqlPragma}`)
            .catch((readErr: unknown) => {
              const readMsg =
                readErr instanceof Error ? readErr.message : String(readErr);
              if (
                !readMsg.toLowerCase().includes("unknown database") &&
                (readMsg.includes("does not return data") ||
                  readMsg.includes("SQL logic error") ||
                  readMsg.includes("syntax error"))
              ) {
                throw new ValidationError(
                  `Unknown or write-only PRAGMA: '${canonicalPragma}'`,
                  "VALIDATION_ERROR",
                  { suggestion: "Verify the PRAGMA name is correct" },
                );
              }
              throw readErr;
            });
          const value = getPragmaValue(result.rows, basePragmaName);

          // SQLite returns 0 rows for unknown/write-only PRAGMAs, empty table/index inspections,
          // and PRAGMA mmap_size on :memory:/temp/WASM databases without an mmap pager.
          if (value === undefined && (!result.rows || result.rows.length === 0)) {
            if (basePragmaName === "mmap_size") {
              return {
                success: true,
                pragma: canonicalPragma,
                value: null,
              };
            }
            if (!ALLOWED_EMPTY_PRAGMAS.has(basePragmaName)) {
              throw new ValidationError(
                `Unknown or write-only PRAGMA: '${canonicalPragma}'`,
                "VALIDATION_ERROR",
                { suggestion: "Verify the PRAGMA name is correct" },
              );
            }
            return {
              success: true,
              pragma: canonicalPragma,
              value: [],
            };
          }

          return {
            success: true,
            pragma: canonicalPragma,
            value,
          };
        }
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        // Unknown PRAGMAs: better-sqlite3 treats them as statements (no cursor),
        // so executeQuery throws "does not return data"
        const pragmaName =
          resolvedCanonicalPragma ??
          (typeof _params === "object" && _params !== null
            ? "pragma" in _params &&
              typeof _params.pragma === "string" &&
              _params.pragma.trim() !== ""
              ? _params.pragma.trim()
              : "name" in _params &&
                  typeof _params.name === "string" &&
                  _params.name.trim() !== ""
                ? _params.name.trim()
                : "setting" in _params &&
                    typeof _params.setting === "string" &&
                    _params.setting.trim() !== ""
                  ? _params.setting.trim()
                  : "unknown"
            : "unknown");
        if (
          !msg.toLowerCase().includes("unknown database") &&
          (msg.includes("does not return data") ||
            msg.includes("SQL logic error") ||
            msg.includes("syntax error"))
        ) {
          return formatHandlerError(
            new ValidationError(
              `Unknown or write-only PRAGMA: '${pragmaName}'`,
              "VALIDATION_ERROR",
              { suggestion: "Verify the PRAGMA name is correct" },
            ),
          );
        }
        const response = formatHandlerError(error);
        enrichAdminResourceError(response, _params);
        return response;
      }
    },
  };
}
