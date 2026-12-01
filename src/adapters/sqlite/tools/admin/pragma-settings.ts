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
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
  PermissionError,
} from "../../../../utils/errors/index.js";
import { createReadonlyViolationResponse } from "../../../../codemode/readonly-context.js";
import { consumePreResolvedPragmaIntent } from "../../../../codemode/pre-normalized.js";
import {
  PragmaSettingsOutputSchema,
  PragmaSettingsSchema,
} from "../../schemas/admin.js";
import {
  ALLOWED_WRITE_PRAGMAS,
  SENSITIVE_PRAGMAS,
  ALLOWED_EMPTY_PRAGMAS,
  getPragmaValue,
  validateAndFormatPragmaValue,
  getAttachedDatabaseNames,
  enrichAdminResourceError,
} from "./helpers.js";
import {
  stripBalancedPragmaQuotes,
  MUTATING_READLESS_PRAGMAS,
  resolvePragmaSettingsIntent,
  type ResolvedPragmaSettingsIntent,
} from "./pragma-intent.js";

export {
  stripBalancedPragmaQuotes,
  MUTATING_READLESS_PRAGMAS,
  resolvePragmaSettingsIntent,
  type ResolvedPragmaSettingsIntent,
};

async function executePragmaWrite(
  adapter: SqliteAdapter,
  intent: ResolvedPragmaSettingsIntent,
  isSensitive: boolean,
): Promise<Record<string, unknown>> {
  const { canonicalPragma, basePragmaName, targetValue, sqlPragma } = intent;
  if (targetValue === undefined) {
    throw new ValidationError("PRAGMA value is required", "VALIDATION_ERROR");
  }
  const safeValue = validateAndFormatPragmaValue(
    canonicalPragma,
    basePragmaName,
    targetValue,
  );

  const oldResult = await adapter.executeQuery(`PRAGMA ${sqlPragma}`);
  const oldValue =
    getPragmaValue(oldResult.rows, basePragmaName) ??
    (basePragmaName === "mmap_size" ? null : undefined);

  // skipValidation=true bypasses regex checks in query-validation.ts; safe because
  // ALLOWED_WRITE_PRAGMAS allowlist and value validation were enforced above.
  await adapter.rawQuery(`PRAGMA ${sqlPragma} = ${safeValue}`, undefined);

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
}

async function executePragmaRead(
  adapter: SqliteAdapter,
  intent: ResolvedPragmaSettingsIntent,
  isSensitive: boolean,
): Promise<Record<string, unknown>> {
  const { canonicalPragma, basePragmaName, sqlPragma } = intent;
  if (isSensitive) {
    return { success: true, pragma: canonicalPragma, value: "[REDACTED]" };
  }

  // [INVARIANT] Reject side-effect-only PRAGMAs before executing SQL so errored
  // read calls never mutate sqlite_stat1, WAL, or memory before returning VALIDATION_ERROR.
  if (MUTATING_READLESS_PRAGMAS.has(basePragmaName)) {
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

  if (value === undefined && (!result.rows || result.rows.length === 0)) {
    if (basePragmaName === "mmap_size") {
      return { success: true, pragma: canonicalPragma, value: null };
    }
    if (!ALLOWED_EMPTY_PRAGMAS.has(basePragmaName)) {
      throw new ValidationError(
        `Unknown or write-only PRAGMA: '${canonicalPragma}'`,
        "VALIDATION_ERROR",
        { suggestion: "Verify the PRAGMA name is correct" },
      );
    }
    return { success: true, pragma: canonicalPragma, value: [] };
  }

  return { success: true, pragma: canonicalPragma, value };
}

function extractFallbackPragmaName(
  params: unknown,
  resolvedCanonicalPragma: string | undefined,
): string {
  if (resolvedCanonicalPragma !== undefined) return resolvedCanonicalPragma;
  if (typeof params !== "object" || params === null) return "unknown";
  for (const key of ["pragma", "name", "setting"] as const) {
    if (key in params) {
      const v: unknown = Reflect.get(params, key);
      if (typeof v === "string" && v.trim() !== "") return v.trim();
    }
  }
  return "unknown";
}

async function assertTargetSchemaAttached(
  adapter: SqliteAdapter,
  targetSchema: string | undefined,
): Promise<void> {
  if (
    targetSchema === undefined ||
    targetSchema.toLowerCase() === "main" ||
    targetSchema.toLowerCase() === "temp"
  ) {
    return;
  }
  const dbNames = await getAttachedDatabaseNames(adapter);
  if (!dbNames.some((n) => n.toLowerCase() === targetSchema.toLowerCase())) {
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

async function handlePragmaSettings(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  let resolvedCanonicalPragma: string | undefined;
  try {
    const intent =
      consumePreResolvedPragmaIntent(params) ??
      (await resolvePragmaSettingsIntent(
        params,
        adapter,
        context.isCodeMode === true,
      ));
    resolvedCanonicalPragma = intent.canonicalPragma;

    if (context.readonly === true && intent.isMutating) {
      return createReadonlyViolationResponse("pragmaSettings");
    }

    if (
      intent.targetValue !== undefined &&
      !ALLOWED_WRITE_PRAGMAS.has(intent.basePragmaName)
    ) {
      throw new PermissionError(
        `Mutating PRAGMA '${intent.canonicalPragma}' is not permitted for security reasons`,
        "SECURITY_ERROR",
        { suggestion: "Only a specific allowlist of PRAGMAs can be modified" },
      );
    }

    await assertTargetSchemaAttached(adapter, intent.targetSchema);

    const isSensitive = SENSITIVE_PRAGMAS.has(intent.basePragmaName);
    return intent.targetValue !== undefined
      ? await executePragmaWrite(adapter, intent, isSensitive)
      : await executePragmaRead(adapter, intent, isSensitive);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    const pragmaName = extractFallbackPragmaName(
      params,
      resolvedCanonicalPragma,
    );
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
    enrichAdminResourceError(response, params);
    return response;
  }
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
    handler: (params: unknown, context: RequestContext): Promise<unknown> =>
      handlePragmaSettings(adapter, params, context),
  };
}
