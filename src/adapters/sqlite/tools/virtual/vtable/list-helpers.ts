/**
 * List Virtual Tables Helpers
 *
 * Extracted catalog probing, pattern candidate building, and Code Mode swapped
 * schema/pattern disambiguation for `sqlite_list_virtual_tables`.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { ResourceNotFoundError } from "../../../../../utils/errors/index.js";
import {
  InvalidIdentifierError,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { stripSqlComments } from "../../../../sqlite-helpers.js";
import { validateAdminSchemaIdentifier } from "../../admin/helpers.js";
import { extractVirtualTableModule } from "../helpers.js";

export interface VirtualTableEntry {
  schema: string;
  name: string;
  module: string;
  sql: string;
}

export async function runCatalogRead(
  adapter: SqliteAdapter,
  sql: string,
  queryParams?: unknown[],
): Promise<{ rows?: Record<string, unknown>[] }> {
  const readRes =
    queryParams !== undefined
      ? await adapter.executeReadQuery(sql, queryParams)
      : await adapter.executeReadQuery(sql);
  if (readRes?.rows !== undefined) {
    return readRes;
  }
  const writeRes =
    queryParams !== undefined
      ? await adapter.executeWriteQuery(sql, queryParams)
      : await adapter.executeWriteQuery(sql);
  return writeRes ?? {};
}

function addPatternCandidate(candidates: string[], candidate: string): void {
  if (candidate.length === 0) return;
  if (!candidates.includes(candidate)) {
    candidates.push(candidate);
  }
  if (candidate.includes("*")) {
    const globConverted = candidate.replace(/\*/g, "%");
    if (!candidates.includes(globConverted)) {
      candidates.push(globConverted);
    }
  }
}

function buildMasterQueryForDb(
  dbName: string,
  patternFilter: string | undefined,
  parsedPattern: { schema?: string | undefined; table: string } | undefined,
  parsedPatternSchemaClean: string | undefined,
): { sql: string; queryParams: unknown[] } {
  let sql = `SELECT name, sql FROM "${dbName.replace(/"/g, '""')}".sqlite_master WHERE type = 'table' AND sql LIKE '%VIRTUAL%'`;
  const queryParams: unknown[] = [];

  if (patternFilter === undefined) {
    return { sql, queryParams };
  }

  const candidates: string[] = [];
  addPatternCandidate(candidates, patternFilter);
  const unquotedPat = unquoteIdentifier(patternFilter.trim());
  if (unquotedPat !== patternFilter) {
    addPatternCandidate(candidates, unquotedPat);
  }
  if (
    parsedPattern !== undefined &&
    parsedPatternSchemaClean?.toLowerCase() === dbName.toLowerCase()
  ) {
    addPatternCandidate(candidates, parsedPattern.table);
    addPatternCandidate(
      candidates,
      unquoteIdentifier(parsedPattern.table.trim()),
    );
  }

  if (candidates.length === 1) {
    sql += ` AND name LIKE ?`;
    queryParams.push(candidates[0]);
  } else if (candidates.length > 1) {
    sql += ` AND (${candidates.map(() => "name LIKE ?").join(" OR ")})`;
    queryParams.push(...candidates);
  }

  return { sql, queryParams };
}

function parseVirtualTableRows(
  rows: Record<string, unknown>[],
  dbName: string,
): VirtualTableEntry[] {
  const entries: VirtualTableEntry[] = [];
  for (const row of rows) {
    if (row === null || row === undefined) continue;
    const sqlStr = typeof row["sql"] === "string" ? row["sql"] : "";
    const cleanedSql = stripSqlComments(sqlStr).trim();
    if (!/^CREATE\s+VIRTUAL\s+TABLE/i.test(cleanedSql)) continue;
    entries.push({
      schema: dbName,
      name: typeof row["name"] === "string" ? row["name"] : "",
      module: extractVirtualTableModule(cleanedSql),
      sql: sqlStr,
    });
  }
  return entries;
}

export async function collectVirtualTablesFromDatabases(
  adapter: SqliteAdapter,
  dbsToSearch: string[],
  patternFilter: string | undefined,
  isCodeMode: boolean,
  allowImplicitTemp = false,
): Promise<VirtualTableEntry[]> {
  const parsedPatternRaw =
    patternFilter !== undefined ? parseTableReference(patternFilter) : undefined;
  const parsedPattern =
    parsedPatternRaw?.schema !== undefined
      ? parsedPatternRaw
      : isCodeMode && patternFilter !== undefined
        ? parseTableReference(unquoteIdentifier(patternFilter.trim()))
        : undefined;
  const parsedPatternSchemaClean =
    parsedPattern?.schema !== undefined
      ? unquoteIdentifier(parsedPattern.schema.trim()).trim()
      : undefined;

  const effectiveDbs =
    allowImplicitTemp &&
    parsedPatternSchemaClean?.toLowerCase() === "temp" &&
    !dbsToSearch.some((d) => d.toLowerCase() === "temp")
      ? [...dbsToSearch, "temp"]
      : dbsToSearch;

  return effectiveDbs.reduce<Promise<VirtualTableEntry[]>>(
    async (accPromise, dbName) => {
      const collected = await accPromise;
      const { sql, queryParams } = buildMasterQueryForDb(
        dbName,
        patternFilter,
        parsedPattern,
        parsedPatternSchemaClean,
      );
      try {
        const result = await runCatalogRead(adapter, sql, queryParams);
        collected.push(...parseVirtualTableRows(result.rows ?? [], dbName));
      } catch {
        // Ignore errors for unreadable attached databases
      }
      return collected;
    },
    Promise.resolve([]),
  );
}

async function throwSwappedOrValidatedSchemaError(
  adapter: SqliteAdapter,
  databases: string[],
  inputSchema: string | undefined,
  normalizedSchema: string,
  effectivePattern: string | undefined,
): Promise<never> {
  const hasWildcardSwap =
    effectivePattern !== undefined &&
    inputSchema !== undefined &&
    (inputSchema.includes("%") || inputSchema.includes("*")) &&
    !effectivePattern.includes("%") &&
    !effectivePattern.includes("*");

  const isSwappedPatternInSchema =
    hasWildcardSwap ||
    (effectivePattern !== undefined &&
      inputSchema !== undefined &&
      !inputSchema.includes("\x00") &&
      (
        await collectVirtualTablesFromDatabases(
          adapter,
          databases,
          inputSchema,
          true,
          true,
        )
      ).length > 0 &&
      (
        await collectVirtualTablesFromDatabases(
          adapter,
          databases,
          effectivePattern,
          true,
          true,
        )
      ).length === 0);

  const schemaCandidateToValidate =
    isSwappedPatternInSchema && effectivePattern !== undefined
      ? effectivePattern
      : inputSchema;
  const validatedSchema =
    schemaCandidateToValidate !== undefined
      ? validateAdminSchemaIdentifier(schemaCandidateToValidate)
      : normalizedSchema;

  throw new ResourceNotFoundError(
    `Database schema '${validatedSchema}' not found`,
    "DATABASE_NOT_FOUND",
    {
      resourceType: "database",
      resourceName: validatedSchema,
      suggestion:
        "Verify the attached database name exists using PRAGMA database_list.",
    },
  );
}

async function resolveMissingListSchemaCodeMode(
  adapter: SqliteAdapter,
  databases: string[],
  inputSchema: string | undefined,
  normalizedSchema: string,
  effectivePattern: string | undefined,
): Promise<{ targetDatabases: string[]; effectivePattern: string | undefined }> {
  const unquotedPattern =
    effectivePattern !== undefined
      ? unquoteIdentifier(effectivePattern.trim()).trim()
      : "";
  const lowerPattern = unquotedPattern.toLowerCase();
  const patternAsDb =
    lowerPattern !== ""
      ? (databases.find((d) => d.toLowerCase() === lowerPattern) ??
        (lowerPattern === "main" || lowerPattern === "temp"
          ? lowerPattern
          : undefined))
      : undefined;

  if (patternAsDb !== undefined && inputSchema !== undefined) {
    if (inputSchema.includes("\x00")) {
      throw new InvalidIdentifierError(
        inputSchema,
        "Pattern contains invalid characters (null bytes).",
      );
    }
    if (normalizedSchema === "") {
      validateAdminSchemaIdentifier(inputSchema);
    }
    if (effectivePattern !== undefined) {
      validateAdminSchemaIdentifier(effectivePattern);
    }
    return { targetDatabases: [patternAsDb], effectivePattern: inputSchema };
  }

  return throwSwappedOrValidatedSchemaError(
    adapter,
    databases,
    inputSchema,
    normalizedSchema,
    effectivePattern,
  );
}

export async function resolveListTargetDatabases(
  adapter: SqliteAdapter,
  databases: string[],
  inputSchema: string | undefined,
  normalizedSchema: string,
  effectivePattern: string | undefined,
  isCodeMode: boolean,
): Promise<{ targetDatabases: string[]; effectivePattern: string | undefined }> {
  const lowerSchema = normalizedSchema.toLowerCase();
  const matchedDb =
    lowerSchema !== ""
      ? databases.find((d) => d.toLowerCase() === lowerSchema)
      : undefined;
  if (matchedDb !== undefined && inputSchema !== undefined) {
    validateAdminSchemaIdentifier(inputSchema);
    return { targetDatabases: [matchedDb], effectivePattern };
  }
  if (
    (lowerSchema === "main" || lowerSchema === "temp") &&
    inputSchema !== undefined
  ) {
    validateAdminSchemaIdentifier(inputSchema);
    return { targetDatabases: [lowerSchema], effectivePattern };
  }
  if (!isCodeMode) {
    throw new ResourceNotFoundError(
      `Database schema '${normalizedSchema}' not found`,
      "DATABASE_NOT_FOUND",
      {
        resourceType: "database",
        resourceName: normalizedSchema,
        suggestion:
          "Verify the attached database name exists using PRAGMA database_list.",
      },
    );
  }
  return resolveMissingListSchemaCodeMode(
    adapter,
    databases,
    inputSchema,
    normalizedSchema,
    effectivePattern,
  );
}
