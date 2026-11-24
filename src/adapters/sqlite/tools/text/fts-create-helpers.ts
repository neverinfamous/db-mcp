/**
 * FTS5 Create Tool Helpers
 *
 * Schema/table target resolution, existing FTS5 table verification,
 * and external content sync trigger creation.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { validateAdminSchemaIdentifier } from "../admin/helpers.js";
import { isSpatialiteSystemTable } from "../schema/system-filters.js";
import { validateIdentifierReference } from "../column-validation.js";

export interface ResolvedFtsCreateTarget {
  explicitSchema: string | null;
  targetTableName: string;
  effectiveContentTable: string | undefined;
  tSchema: string | null;
  targetTableBaseName: string;
  safeTargetTable: string;
  effectiveTSchema: string;
  knownSchemasLower: ReadonlySet<string>;
}

async function resolveExplicitFtsSchemaParam(
  adapter: SqliteAdapter,
  inputSchema: string,
  initialTargetTableName: string,
  isCodeMode: boolean,
): Promise<{ explicitSchema: string; targetTableName: string }> {
  validateIdentifierReference(inputSchema.trim());
  const cleanSchema = unquoteIdentifier(inputSchema.trim());
  const dbList = await adapter.executeReadQuery("PRAGMA database_list");
  const knownSchemas = new Set<string>(["main", "temp"]);
  for (const r of dbList.rows ?? []) {
    if (typeof r["name"] === "string" && r["name"] !== "") {
      knownSchemas.add(r["name"]);
    }
  }
  let matchedSchema: string | undefined;
  for (const s of knownSchemas) {
    if (s.toLowerCase() === cleanSchema.toLowerCase()) {
      matchedSchema = s;
      break;
    }
  }
  let targetTableName = initialTargetTableName;
  if (
    isCodeMode &&
    matchedSchema === undefined &&
    parseTableReference(targetTableName).schema === undefined
  ) {
    const cleanTargetCandidate = unquoteIdentifier(targetTableName);
    for (const s of knownSchemas) {
      if (s.toLowerCase() === cleanTargetCandidate.toLowerCase()) {
        matchedSchema = s;
        targetTableName = inputSchema.trim();
        validateIdentifierReference(targetTableName);
        break;
      }
    }
  }
  if (matchedSchema === undefined) {
    validateAdminSchemaIdentifier(inputSchema);
    throw new ResourceNotFoundError(
      `Database schema '${cleanSchema}' does not exist`,
      "DATABASE_NOT_FOUND",
      {
        suggestion: "Run PRAGMA database_list to see attached database schemas.",
        details: { resourceType: "database", resourceName: cleanSchema },
      },
    );
  }
  return { explicitSchema: matchedSchema, targetTableName };
}

async function resolveCodeModeImplicitFtsSchema(
  adapter: SqliteAdapter,
  targetTableName: string,
  effectiveContentTable: string,
): Promise<{
  explicitSchema: string | null;
  targetTableName: string;
  effectiveContentTable: string | undefined;
}> {
  const cleanCandidateSchema = unquoteIdentifier(targetTableName);
  const cleanContentCandidate = unquoteIdentifier(effectiveContentTable);
  const dbList = await adapter.executeReadQuery("PRAGMA database_list");
  let matchedAttachedSchema: string | undefined;
  let matchedContentAsSchema: string | undefined;
  for (const r of dbList.rows ?? []) {
    if (typeof r["name"] === "string" && r["name"] !== "") {
      if (r["name"].toLowerCase() === cleanCandidateSchema.toLowerCase()) {
        matchedAttachedSchema = r["name"];
      }
      if (r["name"].toLowerCase() === cleanContentCandidate.toLowerCase()) {
        matchedContentAsSchema = r["name"];
      }
    }
  }
  if (matchedAttachedSchema !== undefined) {
    const candidateContentBase = unquoteIdentifier(effectiveContentTable);
    const mainSourceCheck = await adapter.executeReadQuery(
      "SELECT type FROM pragma_table_list WHERE LOWER(schema) = 'main' AND LOWER(name) = LOWER(?) AND type != 'virtual'",
      [candidateContentBase],
    );
    if (!mainSourceCheck.rows || mainSourceCheck.rows.length === 0) {
      validateIdentifierReference(effectiveContentTable);
      return {
        explicitSchema: matchedAttachedSchema,
        targetTableName: effectiveContentTable,
        effectiveContentTable: undefined,
      };
    }
  } else if (matchedContentAsSchema !== undefined) {
    const mainSourceCheck = await adapter.executeReadQuery(
      "SELECT type FROM pragma_table_list WHERE LOWER(schema) = 'main' AND LOWER(name) = LOWER(?) AND type != 'virtual'",
      [cleanContentCandidate],
    );
    if (!mainSourceCheck.rows || mainSourceCheck.rows.length === 0) {
      return {
        explicitSchema: matchedContentAsSchema,
        targetTableName,
        effectiveContentTable: undefined,
      };
    }
  }
  return {
    explicitSchema: null,
    targetTableName,
    effectiveContentTable,
  };
}

function buildQualifiedOrUnqualifiedTable(
  explicitSchema: string | null,
  baseName: string,
): {
  tSchema: string | null;
  targetTableBaseName: string;
  safeTargetTable: string;
} {
  if (explicitSchema !== null) {
    return {
      tSchema: explicitSchema,
      targetTableBaseName: baseName,
      safeTargetTable: `${quoteSingleIdentifier(explicitSchema)}.${quoteSingleIdentifier(baseName)}`,
    };
  }
  return {
    tSchema: null,
    targetTableBaseName: baseName,
    safeTargetTable: quoteSingleIdentifier(baseName),
  };
}

async function resolveFtsTargetNameAndSchema(
  adapter: SqliteAdapter,
  targetTableName: string,
  explicitSchema: string | null,
  isCodeMode: boolean,
): Promise<{
  tSchema: string | null;
  targetTableBaseName: string;
  safeTargetTable: string;
}> {
  const targetParsed = parseTableReference(targetTableName);
  if (targetParsed.schema !== undefined) {
    if (targetParsed.schema !== "") {
      const dbList = await adapter.executeReadQuery("PRAGMA database_list");
      const isRealSchema = (dbList.rows ?? []).some(
        (r) =>
          String(r["name"]).toLowerCase() ===
          targetParsed.schema?.toLowerCase(),
      );
      if (isRealSchema) {
        const tSchema = targetParsed.schema;
        if (
          explicitSchema !== null &&
          tSchema.toLowerCase() !== explicitSchema.toLowerCase()
        ) {
          throw new ValidationError(
            `FTS table '${targetTableName}' and schema '${explicitSchema}' must be in the same schema.`,
          );
        }
        return {
          tSchema,
          targetTableBaseName: targetParsed.table,
          safeTargetTable: `${quoteSingleIdentifier(tSchema)}.${quoteSingleIdentifier(targetParsed.table)}`,
        };
      }
    }
    return buildQualifiedOrUnqualifiedTable(
      explicitSchema,
      unquoteIdentifier(targetTableName),
    );
  }

  const innerTargetParsed = isCodeMode
    ? parseTableReference(unquoteIdentifier(targetTableName))
    : { schema: undefined, table: targetParsed.table };
  if (
    innerTargetParsed.schema !== undefined &&
    innerTargetParsed.schema !== "" &&
    innerTargetParsed.table.trim() !== ""
  ) {
    const dbList = await adapter.executeReadQuery("PRAGMA database_list");
    const matchedInnerSchema = (dbList.rows ?? []).find(
      (r) =>
        typeof r["name"] === "string" &&
        r["name"].toLowerCase() === innerTargetParsed.schema?.toLowerCase(),
    );
    if (
      matchedInnerSchema !== undefined &&
      typeof matchedInnerSchema["name"] === "string"
    ) {
      const tSchema = matchedInnerSchema["name"];
      if (
        explicitSchema !== null &&
        tSchema.toLowerCase() !== explicitSchema.toLowerCase()
      ) {
        throw new ValidationError(
          `FTS table '${targetTableName}' and schema '${explicitSchema}' must be in the same schema.`,
        );
      }
      return {
        tSchema,
        targetTableBaseName: innerTargetParsed.table,
        safeTargetTable: `${quoteSingleIdentifier(tSchema)}.${quoteSingleIdentifier(innerTargetParsed.table)}`,
      };
    }
  }
  return buildQualifiedOrUnqualifiedTable(explicitSchema, targetParsed.table);
}

export async function resolveFtsCreateTarget(
  adapter: SqliteAdapter,
  inputSchema: string | undefined,
  initialTargetTableName: string,
  initialContentTable: string | undefined,
  isCodeMode = false,
): Promise<ResolvedFtsCreateTarget> {
  let targetTableName = initialTargetTableName;
  let effectiveContentTable = initialContentTable;
  let explicitSchema: string | null = null;

  if (inputSchema !== undefined) {
    const explicitResolved = await resolveExplicitFtsSchemaParam(
      adapter,
      inputSchema,
      targetTableName,
      isCodeMode,
    );
    explicitSchema = explicitResolved.explicitSchema;
    targetTableName = explicitResolved.targetTableName;
  } else if (
    isCodeMode &&
    effectiveContentTable &&
    parseTableReference(targetTableName).schema === undefined
  ) {
    const implicitResolved = await resolveCodeModeImplicitFtsSchema(
      adapter,
      targetTableName,
      effectiveContentTable,
    );
    explicitSchema = implicitResolved.explicitSchema;
    targetTableName = implicitResolved.targetTableName;
    effectiveContentTable = implicitResolved.effectiveContentTable;
  }

  const { tSchema, targetTableBaseName, safeTargetTable } =
    await resolveFtsTargetNameAndSchema(
      adapter,
      targetTableName,
      explicitSchema,
      isCodeMode,
    );

  if (targetTableBaseName.toLowerCase().startsWith("sqlite_")) {
    throw new ValidationError(
      `Table name '${targetTableBaseName}' is reserved by SQLite for internal use (cannot start with 'sqlite_').`,
    );
  }
  if (isSpatialiteSystemTable(targetTableBaseName)) {
    throw new ValidationError(
      `Table name '${targetTableBaseName}' is a protected SpatiaLite system table.`,
      "SHADOW_TABLE_PROTECTED",
    );
  }

  const effectiveTSchema = tSchema ?? "main";
  const finalDbList = await adapter.executeReadQuery("PRAGMA database_list");
  const knownSchemasLower = new Set<string>(["main", "temp"]);
  for (const r of finalDbList.rows ?? []) {
    if (typeof r["name"] === "string" && r["name"] !== "") {
      knownSchemasLower.add(r["name"].toLowerCase());
    }
  }

  return {
    explicitSchema,
    targetTableName,
    effectiveContentTable,
    tSchema,
    targetTableBaseName,
    safeTargetTable,
    effectiveTSchema,
    knownSchemasLower,
  };
}

export async function checkTargetExistsAsFts5(
  adapter: SqliteAdapter,
  schemaToCheck: string,
  targetTableBaseName: string,
  targetTableName: string,
): Promise<boolean> {
  const existingTableQuery = await adapter.executeReadQuery(
    "SELECT type FROM pragma_table_list WHERE LOWER(schema) = LOWER(?) AND LOWER(name) = LOWER(?)",
    [schemaToCheck, targetTableBaseName],
  );
  const exists =
    existingTableQuery.rows !== undefined &&
    existingTableQuery.rows.length > 0;
  if (exists) {
    const firstRow = existingTableQuery.rows?.[0];
    const typeVal = firstRow ? firstRow["type"] : "";
    if (typeVal !== "virtual") {
      throw new ValidationError(
        `Table '${targetTableName}' already exists and is not an FTS5 virtual table`,
      );
    }
    const masterTable =
      schemaToCheck.toLowerCase() === "temp"
        ? "sqlite_temp_master"
        : `${quoteSingleIdentifier(schemaToCheck)}.sqlite_master`;
    const sqlCheck = await adapter.executeReadQuery(
      `SELECT sql FROM ${masterTable} WHERE type = 'table' AND LOWER(name) = LOWER(?)`,
      [targetTableBaseName],
    );
    const rawCreateSql = sqlCheck.rows?.[0]?.["sql"];
    const createSql = typeof rawCreateSql === "string" ? rawCreateSql : "";
    if (!/\busing\s+fts5\b/i.test(createSql)) {
      throw new ValidationError(
        `Table '${targetTableName}' already exists and is not an FTS5 virtual table`,
      );
    }
  }
  return exists;
}

/**
 * Create INSERT/UPDATE/DELETE triggers to keep FTS5 index in sync with content table
 */
export async function createSyncTriggers(
  adapter: SqliteAdapter,
  ftsTable: string,
  contentTable: string,
  cleanColumns: string[],
  tSchema?: string | null,
  targetTableBaseName?: string,
  safeContentTableArg?: string,
  safeRowidExpr = "rowid",
): Promise<string[]> {
  const triggersCreated: string[] = [];

  const ftsParsed = parseTableReference(ftsTable);
  const ftsTableBaseName = targetTableBaseName ?? ftsParsed.table;
  const effectiveTSchema =
    tSchema !== undefined ? tSchema : (ftsParsed.schema ?? null);
  const schemaPrefix = effectiveTSchema ? `${effectiveTSchema}.` : "";
  const sqlSchema = effectiveTSchema ?? "main";
  const safeSchemaPrefix = `${quoteSingleIdentifier(sqlSchema)}.`;
  const safeFtsTableTriggerBody = quoteSingleIdentifier(ftsTableBaseName);
  const safeFtsTableCol = quoteSingleIdentifier(ftsTableBaseName);

  let safeContentTable = safeContentTableArg;
  if (!safeContentTable) {
    const cParsed = parseTableReference(contentTable);
    safeContentTable = cParsed.schema
      ? `${quoteSingleIdentifier(cParsed.schema)}.${quoteSingleIdentifier(cParsed.table)}`
      : quoteSingleIdentifier(cParsed.table);
  }

  const colList = cleanColumns.map((c) => quoteSingleIdentifier(c)).join(", ");
  const newColList = cleanColumns
    .map((c) => `NEW.${quoteSingleIdentifier(c)}`)
    .join(", ");
  const oldColList = cleanColumns
    .map((c) => `OLD.${quoteSingleIdentifier(c)}`)
    .join(", ");

  // INSERT trigger - add new row to FTS index
  const insertTriggerName = `${schemaPrefix}${ftsTableBaseName}_ai`;
  const safeInsertTriggerName = `${safeSchemaPrefix}${quoteSingleIdentifier(`${ftsTableBaseName}_ai`)}`;
  const insertTrigger = `
    CREATE TRIGGER IF NOT EXISTS ${safeInsertTriggerName} AFTER INSERT ON ${safeContentTable} BEGIN
      INSERT INTO ${safeFtsTableTriggerBody}(rowid, ${colList}) VALUES (NEW.${safeRowidExpr}, ${newColList});
    END;
  `;
  await adapter.rawQuery(insertTrigger, undefined);
  triggersCreated.push(insertTriggerName);

  // DELETE trigger - remove row from FTS index
  const deleteTriggerName = `${schemaPrefix}${ftsTableBaseName}_ad`;
  const safeDeleteTriggerName = `${safeSchemaPrefix}${quoteSingleIdentifier(`${ftsTableBaseName}_ad`)}`;
  const deleteTrigger = `
    CREATE TRIGGER IF NOT EXISTS ${safeDeleteTriggerName} AFTER DELETE ON ${safeContentTable} BEGIN
      INSERT INTO ${safeFtsTableTriggerBody}(${safeFtsTableCol}, rowid, ${colList}) VALUES('delete', OLD.${safeRowidExpr}, ${oldColList});
    END;
  `;
  await adapter.rawQuery(deleteTrigger, undefined);
  triggersCreated.push(deleteTriggerName);

  // UPDATE trigger - delete old entry and insert new one
  const updateTriggerName = `${schemaPrefix}${ftsTableBaseName}_au`;
  const safeUpdateTriggerName = `${safeSchemaPrefix}${quoteSingleIdentifier(`${ftsTableBaseName}_au`)}`;
  const updateTrigger = `
    CREATE TRIGGER IF NOT EXISTS ${safeUpdateTriggerName} AFTER UPDATE ON ${safeContentTable} BEGIN
      INSERT INTO ${safeFtsTableTriggerBody}(${safeFtsTableCol}, rowid, ${colList}) VALUES('delete', OLD.${safeRowidExpr}, ${oldColList});
      INSERT INTO ${safeFtsTableTriggerBody}(rowid, ${colList}) VALUES (NEW.${safeRowidExpr}, ${newColList});
    END;
  `;
  await adapter.rawQuery(updateTrigger, undefined);
  triggersCreated.push(updateTriggerName);

  return triggersCreated;
}
