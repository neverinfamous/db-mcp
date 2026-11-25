/**
 * Admin Target Resolution Helpers
 *
 * Extracted from `helpers.ts` to keep modules concise and <= 450 lines.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  buildAdminSchemaSearchOrder,
  checkAdminObjectExistsInDb,
  getAttachedDatabaseNames,
  validateAdminSchemaIdentifier,
} from "./helpers.js";

export interface AdminTargetResolution {
  targetSchema: string | undefined;
  actualTarget: string;
  displayTarget: string;
  resolvedTargetInput: string;
  dbNames: string[];
}

const isQuotedIdent = (s: string): boolean =>
  (s.startsWith('"') && s.endsWith('"')) ||
  (s.startsWith("'") && s.endsWith("'")) ||
  (s.startsWith("`") && s.endsWith("`")) ||
  (s.startsWith("[") && s.endsWith("]"));

async function findObjectInSearchOrder(
  adapter: SqliteAdapter,
  dbNames: string[],
  objectName: string,
): Promise<string | undefined> {
  return buildAdminSchemaSearchOrder(dbNames).reduce<
    Promise<string | undefined>
  >(async (foundPromise, schemaName) => {
    const found = await foundPromise;
    if (found !== undefined) return found;
    return (await checkAdminObjectExistsInDb(adapter, schemaName, objectName))
      ? schemaName
      : undefined;
  }, Promise.resolve(undefined));
}

function validateAdminTargetSyntax(targetInput: string): {
  rawUnquotedTarget: string;
  parsed: ReturnType<typeof parseTableReference>;
  parsedUnquoted: ReturnType<typeof parseTableReference> | undefined;
  hasQuotedQualifiedFallback: boolean;
} {
  const trimmedTarget = targetInput.trim();
  const isTargetQuoted = isQuotedIdent(trimmedTarget);
  if (!isTargetQuoted && /^\.+$/.test(trimmedTarget)) quoteSingleIdentifier("");
  const rawUnquotedTarget = unquoteIdentifier(targetInput);
  quoteSingleIdentifier(rawUnquotedTarget.trim());
  const parsed = parseTableReference(targetInput);
  const parsedUnquoted =
    isTargetQuoted && parsed.schema === undefined
      ? parseTableReference(rawUnquotedTarget)
      : undefined;
  if (parsed.schema !== undefined) {
    if (!isTargetQuoted && /^\.+$/.test(parsed.table.trim())) {
      quoteSingleIdentifier("");
    }
    quoteSingleIdentifier(parsed.table.trim());
    if (
      parsed.schema !== "" ||
      /^(""|''|``|\[\]|\s*["'`[][\s]*["'`\]])\./.test(trimmedTarget)
    ) {
      quoteSingleIdentifier(parsed.schema.trim());
    }
  }
  const hasQuotedQualifiedFallback =
    parsedUnquoted?.schema !== undefined &&
    parsedUnquoted.schema !== "" &&
    parsedUnquoted.table.trim() !== "" &&
    !/^\.+$/.test(parsedUnquoted.table.trim());
  return {
    rawUnquotedTarget,
    parsed,
    parsedUnquoted,
    hasQuotedQualifiedFallback,
  };
}

async function tryResolveSwappedExplicitSchema(
  adapter: SqliteAdapter,
  targetInput: string,
  schemaInput: string,
  rawUnquotedTarget: string,
  candidateSchemaClean: string,
  dbNames: string[],
): Promise<AdminTargetResolution | undefined> {
  const targetLower = rawUnquotedTarget.trim().toLowerCase();
  let targetAsDb = dbNames.find(
    (n) =>
      n.toLowerCase() === targetLower &&
      n.toLowerCase() !== "main" &&
      n.toLowerCase() !== "temp",
  );
  if (
    targetAsDb === undefined &&
    (targetLower === "main" || targetLower === "temp") &&
    candidateSchemaClean !== "" &&
    (await checkAdminObjectExistsInDb(adapter, targetLower, candidateSchemaClean))
  ) {
    targetAsDb = targetLower;
  }
  if (targetAsDb !== undefined) {
    return resolveAdminTarget(adapter, schemaInput, targetAsDb, true);
  }
  if (candidateSchemaClean === "" || rawUnquotedTarget.trim() === "") {
    return undefined;
  }
  const schemaExists =
    (await findObjectInSearchOrder(adapter, dbNames, candidateSchemaClean)) !==
    undefined;
  const targetExists =
    (await findObjectInSearchOrder(
      adapter,
      dbNames,
      rawUnquotedTarget.trim(),
    )) !== undefined;
  if (!schemaExists || targetExists) {
    return undefined;
  }
  const swappedSchema = validateAdminSchemaIdentifier(targetInput);
  quoteSingleIdentifier(candidateSchemaClean);
  return {
    targetSchema: swappedSchema,
    actualTarget: candidateSchemaClean,
    displayTarget: `${swappedSchema}.${schemaInput}`,
    resolvedTargetInput: schemaInput,
    dbNames,
  };
}

async function resolveExplicitSchemaTarget(
  adapter: SqliteAdapter,
  targetInput: string,
  schemaInput: string,
  rawUnquotedTarget: string,
  parsed: ReturnType<typeof parseTableReference>,
  parsedUnquoted: ReturnType<typeof parseTableReference> | undefined,
  hasQuotedQualifiedFallback: boolean,
  dbNames: string[],
  isCodeMode: boolean,
): Promise<AdminTargetResolution> {
  const candidateSchemaClean = unquoteIdentifier(schemaInput).trim();
  const matchedDb = dbNames.find(
    (n) => n.toLowerCase() === candidateSchemaClean.toLowerCase(),
  );
  if (isCodeMode && matchedDb === undefined) {
    const swapped = await tryResolveSwappedExplicitSchema(
      adapter,
      targetInput,
      schemaInput,
      rawUnquotedTarget,
      candidateSchemaClean,
      dbNames,
    );
    if (swapped !== undefined) return swapped;
  }

  const requestedSchema = validateAdminSchemaIdentifier(schemaInput);
  const targetSchema = matchedDb ?? requestedSchema;
  const isLiteralInDb = async (): Promise<boolean> =>
    matchedDb !== undefined &&
    (await checkAdminObjectExistsInDb(adapter, matchedDb, rawUnquotedTarget));

  let actualTarget: string;
  let displayTarget = targetInput;
  let resolvedTargetInput = targetInput;

  if (parsed.schema?.toLowerCase() === requestedSchema.toLowerCase()) {
    actualTarget = (await isLiteralInDb()) ? rawUnquotedTarget : parsed.table;
  } else if (
    hasQuotedQualifiedFallback &&
    parsedUnquoted?.schema?.toLowerCase() === requestedSchema.toLowerCase()
  ) {
    quoteSingleIdentifier(parsedUnquoted.table.trim());
    const literalExists = await isLiteralInDb();
    actualTarget = literalExists ? rawUnquotedTarget : parsedUnquoted.table;
    displayTarget = literalExists
      ? `${requestedSchema}.${targetInput}`
      : `${requestedSchema}.${parsedUnquoted.table}`;
    if (!literalExists) resolvedTargetInput = parsedUnquoted.table;
  } else {
    actualTarget = rawUnquotedTarget;
    displayTarget = `${requestedSchema}.${targetInput}`;
  }

  return {
    targetSchema,
    actualTarget,
    displayTarget,
    resolvedTargetInput,
    dbNames,
  };
}

async function resolveTargetWithParsedSchema(
  adapter: SqliteAdapter,
  targetInput: string,
  rawUnquotedTarget: string,
  parsedSchema: string,
  parsedTable: string,
  dbNames: string[],
): Promise<AdminTargetResolution> {
  const matchedDb = dbNames.find(
    (n) => n.toLowerCase() === parsedSchema.toLowerCase(),
  );
  if (matchedDb === undefined) {
    const found = await findObjectInSearchOrder(
      adapter,
      dbNames,
      rawUnquotedTarget,
    );
    return {
      targetSchema:
        found !== undefined
          ? found.toLowerCase() === "main"
            ? undefined
            : found
          : parsedSchema,
      actualTarget: found !== undefined ? rawUnquotedTarget : parsedTable,
      displayTarget: targetInput,
      resolvedTargetInput: targetInput,
      dbNames,
    };
  }
  if (await checkAdminObjectExistsInDb(adapter, matchedDb, parsedTable)) {
    return {
      targetSchema: matchedDb,
      actualTarget: parsedTable,
      displayTarget: targetInput,
      resolvedTargetInput: targetInput,
      dbNames,
    };
  }
  if (await checkAdminObjectExistsInDb(adapter, matchedDb, rawUnquotedTarget)) {
    const shadowedInTemp =
      matchedDb.toLowerCase() === "main" &&
      (await checkAdminObjectExistsInDb(adapter, "temp", rawUnquotedTarget));
    return {
      targetSchema:
        matchedDb.toLowerCase() === "main" && !shadowedInTemp
          ? undefined
          : matchedDb,
      actualTarget: rawUnquotedTarget,
      displayTarget: targetInput,
      resolvedTargetInput: targetInput,
      dbNames,
    };
  }
  const found = await findObjectInSearchOrder(
    adapter,
    dbNames,
    rawUnquotedTarget,
  );
  return {
    targetSchema:
      found !== undefined
        ? found.toLowerCase() === "main"
          ? undefined
          : found
        : matchedDb,
    actualTarget: found !== undefined ? rawUnquotedTarget : parsedTable,
    displayTarget: targetInput,
    resolvedTargetInput: targetInput,
    dbNames,
  };
}

async function resolveInferredSchemaTarget(
  adapter: SqliteAdapter,
  targetInput: string,
  rawUnquotedTarget: string,
  parsed: ReturnType<typeof parseTableReference>,
  parsedUnquoted: ReturnType<typeof parseTableReference> | undefined,
  hasQuotedQualifiedFallback: boolean,
  dbNames: string[],
): Promise<AdminTargetResolution> {
  if (parsed.schema !== undefined && parsed.schema !== "") {
    return resolveTargetWithParsedSchema(
      adapter,
      targetInput,
      rawUnquotedTarget,
      parsed.schema,
      parsed.table,
      dbNames,
    );
  }
  if (hasQuotedQualifiedFallback && parsedUnquoted?.schema !== undefined) {
    const found = await findObjectInSearchOrder(
      adapter,
      dbNames,
      rawUnquotedTarget,
    );
    if (found !== undefined) {
      return {
        targetSchema: found.toLowerCase() === "main" ? undefined : found,
        actualTarget: rawUnquotedTarget,
        displayTarget: targetInput,
        resolvedTargetInput: targetInput,
        dbNames,
      };
    }
    const matchedDb = dbNames.find(
      (n) => n.toLowerCase() === parsedUnquoted.schema?.toLowerCase(),
    );
    if (matchedDb !== undefined) {
      quoteSingleIdentifier(parsedUnquoted.table.trim());
      return {
        targetSchema: matchedDb,
        actualTarget: parsedUnquoted.table,
        displayTarget: rawUnquotedTarget,
        resolvedTargetInput: parsedUnquoted.table,
        dbNames,
      };
    }
    return {
      targetSchema: undefined,
      actualTarget: rawUnquotedTarget,
      displayTarget: targetInput,
      resolvedTargetInput: targetInput,
      dbNames,
    };
  }
  return {
    targetSchema: undefined,
    actualTarget: parsed.schema === "" ? rawUnquotedTarget : parsed.table,
    displayTarget: targetInput,
    resolvedTargetInput: targetInput,
    dbNames,
  };
}

/**
 * Resolve a target table/index/view name and optional schema across main, temp,
 * and attached databases, supporting unquoted dotted and leading-dot identifiers.
 */
export async function resolveAdminTarget(
  adapter: SqliteAdapter,
  targetInput: string,
  schemaInput?: string,
  isCodeMode = false,
): Promise<AdminTargetResolution> {
  const {
    rawUnquotedTarget,
    parsed,
    parsedUnquoted,
    hasQuotedQualifiedFallback,
  } = validateAdminTargetSyntax(targetInput);
  const effectiveQuotedFallback = isCodeMode && hasQuotedQualifiedFallback;
  const dbNames = await getAttachedDatabaseNames(adapter);

  const resolved =
    schemaInput !== undefined
      ? await resolveExplicitSchemaTarget(
          adapter,
          targetInput,
          schemaInput,
          rawUnquotedTarget,
          parsed,
          parsedUnquoted,
          effectiveQuotedFallback,
          dbNames,
          isCodeMode,
        )
      : await resolveInferredSchemaTarget(
          adapter,
          targetInput,
          rawUnquotedTarget,
          parsed,
          parsedUnquoted,
          effectiveQuotedFallback,
          dbNames,
        );

  quoteSingleIdentifier(resolved.actualTarget.trim());
  return resolved;
}
