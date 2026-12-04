/**
 * FTS5 Create Tool Validation & Configuration Helpers
 *
 * Extracted input validation, external-content table checks, and
 * rowid shadowing detection for sqlite_fts_create.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { isSpatialiteSystemTable } from "../schema/system-filters.js";
import {
  validateTableExists,
  validateColumnsExist,
  validateIdentifierReference,
} from "../column-validation.js";
import { getTableColumnSet, resolveBareColumnName } from "./helpers.js";
import {
  resolveFtsCreateTarget,
  checkTargetExistsAsFts5,
} from "./fts-create-helpers.js";

export interface FtsCreateValidationInput {
  tableName?: string | undefined;
  prefix?: string | undefined;
  sourceTable?: string | undefined;
  contentTable?: string | undefined;
  columns: string[];
  schema?: string | undefined;
  tokenizer: string;
  detail?: string | undefined;
  columnsize?: number | undefined;
  createTriggers?: boolean | undefined;
}

export interface ValidatedFtsCreateInputs {
  initialTargetTableName: string;
  initialContentTable: string | undefined;
  trimmedInputColumns: string[];
}

export interface PreparedFtsCreateConfig {
  targetTableName: string;
  effectiveContentTable: string | undefined;
  targetTableBaseName: string;
  tSchema: string | null;
  safeTargetTable: string;
  effectiveTSchema: string;
  targetExistsAsFts5: boolean;
  options: string;
  resolvedContentTable: string | undefined;
  safeContentTable: string | undefined;
  safeContentRowidExpr: string;
  cleanColumns: string[];
}

function buildFtsBaseOptions(input: FtsCreateValidationInput): string {
  let options = `tokenize="${input.tokenizer}"`;
  if (input.prefix) {
    options += `, prefix='${input.prefix.trim()}'`;
  }
  if (input.detail && input.detail !== "full") {
    options += `, detail=${input.detail}`;
  }
  if (input.columnsize !== undefined && input.columnsize !== 1) {
    options += `, columnsize=${input.columnsize}`;
  }
  return options;
}

function assertValidContentTableName(
  targetTableName: string,
  targetTableBaseName: string,
  effectiveContentTable: string,
  baseContentName: string,
): void {
  if (baseContentName.toLowerCase() === targetTableBaseName.toLowerCase()) {
    throw new ValidationError(
      "FTS table name cannot be the same as the source table or content table",
    );
  }
  if (baseContentName.toLowerCase().startsWith("sqlite_")) {
    throw new ValidationError(
      `System tables ('${effectiveContentTable}') are not supported for FTS5 external content (cannot create triggers on system tables).`,
    );
  }
  if (isSpatialiteSystemTable(baseContentName)) {
    throw new ValidationError(
      `System tables ('${effectiveContentTable}') are not supported for FTS5 external content (cannot create triggers on system tables).`,
      "SHADOW_TABLE_PROTECTED",
    );
  }

  const ftsShadowNames = [
    "_data",
    "_idx",
    "_content",
    "_docsize",
    "_config",
  ].map((suffix) => `${targetTableBaseName.toLowerCase()}${suffix}`);
  if (ftsShadowNames.includes(baseContentName.toLowerCase())) {
    throw new ValidationError(
      `FTS table '${targetTableName}' cannot use '${effectiveContentTable}' as its content table because '${baseContentName}' conflicts with an FTS5 internal shadow table name.`,
    );
  }
}

async function assertContentTableSupportedType(
  adapter: SqliteAdapter,
  effectiveCSchema: string,
  baseContentName: string,
  effectiveContentTable: string,
): Promise<void> {
  const contentTableQuery = await adapter.executeReadQuery(
    "SELECT type, wr FROM pragma_table_list WHERE LOWER(schema) = LOWER(?) AND LOWER(name) = LOWER(?)",
    [effectiveCSchema, baseContentName],
  );
  if (!contentTableQuery.rows || contentTableQuery.rows.length === 0) {
    return;
  }
  const firstRow = contentTableQuery.rows[0];
  const type = firstRow ? firstRow["type"] : "";
  const wr = firstRow ? firstRow["wr"] : 0;
  if (wr === 1) {
    throw new ValidationError(
      `Source table '${effectiveContentTable}' must have a rowid. WITHOUT ROWID tables are not supported for FTS5 external content.`,
    );
  }
  if (type === "view") {
    throw new ValidationError(
      "Views are not supported for FTS5 external content (views lack a native rowid required for the rebuild step).",
    );
  }
  if (type === "virtual") {
    throw new ValidationError(
      "Virtual tables are not supported for FTS5 external content (cannot create triggers on virtual tables).",
    );
  }
  if (type === "shadow") {
    throw new ValidationError(
      `Shadow tables ('${effectiveContentTable}') are not supported for FTS5 external content (cannot create triggers on shadow tables).`,
    );
  }
}

async function resolveContentRowidOption(
  adapter: SqliteAdapter,
  effectiveCSchema: string,
  baseContentName: string,
  effectiveContentTable: string,
): Promise<{ safeContentRowidExpr: string; contentRowidOption: string }> {
  // Check if the content table has a user-defined 'rowid' column that shadows the native rowid
  const colInfoQuery = await adapter.executeReadQuery(
    `SELECT name, type, pk, hidden FROM ${quoteSingleIdentifier(effectiveCSchema)}.pragma_table_xinfo(?)`,
    [baseContentName],
  );
  const colInfos = (colInfoQuery.rows ?? []).filter(
    (r) => Number(r["hidden"] ?? 0) !== 1,
  );
  const pkCols = colInfos.filter((r) => Number(r["pk"]) > 0);
  const isSinglePk = pkCols.length === 1;
  const rowidColInfo = colInfos.find(
    (r) => String(r["name"]).toLowerCase() === "rowid",
  );
  if (rowidColInfo === undefined) {
    return { safeContentRowidExpr: "rowid", contentRowidOption: "" };
  }

  const rowidTypeStr =
    typeof rowidColInfo["type"] === "string" ? rowidColInfo["type"].trim() : "";
  const isRowidIpk =
    isSinglePk &&
    Number(rowidColInfo["pk"]) === 1 &&
    Number(rowidColInfo["hidden"] ?? 0) === 0 &&
    /^integer$/i.test(rowidTypeStr);
  if (isRowidIpk) {
    return { safeContentRowidExpr: "rowid", contentRowidOption: "" };
  }

  const ipkCol = isSinglePk
    ? colInfos.find((r) => {
        const tStr = typeof r["type"] === "string" ? r["type"].trim() : "";
        return Number(r["pk"]) === 1 && /^integer$/i.test(tStr);
      })
    : undefined;
  const existingLowerNames = new Set(
    colInfos.map((r) => String(r["name"]).toLowerCase()),
  );
  let fallbackRowidCol: string | undefined;
  if (ipkCol !== undefined) {
    fallbackRowidCol = String(ipkCol["name"]);
  } else if (!existingLowerNames.has("_rowid_")) {
    fallbackRowidCol = "_rowid_";
  } else if (!existingLowerNames.has("oid")) {
    fallbackRowidCol = "oid";
  }
  if (fallbackRowidCol === undefined) {
    throw new ValidationError(
      `Source table '${effectiveContentTable}' shadows 'rowid', '_rowid_', and 'oid' without an INTEGER PRIMARY KEY required by FTS5.`,
    );
  }
  const safeContentRowidExpr = quoteSingleIdentifier(fallbackRowidCol);
  return {
    safeContentRowidExpr,
    contentRowidOption: `, content_rowid=${safeContentRowidExpr}`,
  };
}

async function resolvePreferredContentTableRef(
  adapter: SqliteAdapter,
  effectiveContentTable: string,
  preferredSchema: string | null,
  knownSchemasLower: ReadonlySet<string>,
): Promise<string> {
  const parsedContentRef = parseTableReference(effectiveContentTable);
  const hasKnownContentSchemaPrefix =
    parsedContentRef.schema !== undefined &&
    knownSchemasLower.has(parsedContentRef.schema.toLowerCase());
  if (preferredSchema === null || hasKnownContentSchemaPrefix) {
    return effectiveContentTable;
  }
  const candidateBase = unquoteIdentifier(effectiveContentTable);
  const explicitCheck = await adapter.executeReadQuery(
    "SELECT name FROM pragma_table_list WHERE LOWER(schema) = LOWER(?) AND LOWER(name) = LOWER(?)",
    [preferredSchema, candidateBase],
  );
  if (explicitCheck.rows && explicitCheck.rows.length > 0) {
    return `${quoteSingleIdentifier(preferredSchema)}.${quoteSingleIdentifier(candidateBase)}`;
  }
  return effectiveContentTable;
}

interface ResolvedExternalContentTarget {
  tSchema: string | null;
  effectiveTSchema: string;
  safeTargetTable: string;
  targetExistsAsFts5: boolean;
  resolvedContent: { schema: string; table: string };
  resolvedContentTable: string;
  effectiveCSchema: string;
  safeContentTable: string;
}

async function resolveExternalContentTarget(
  adapter: SqliteAdapter,
  resolvedTarget: Awaited<ReturnType<typeof resolveFtsCreateTarget>>,
  effectiveContentTable: string,
): Promise<ResolvedExternalContentTarget> {
  const {
    explicitSchema,
    targetTableName,
    targetTableBaseName,
    knownSchemasLower,
  } = resolvedTarget;
  let { tSchema, effectiveTSchema } = resolvedTarget;

  const contentTableRefToValidate = await resolvePreferredContentTableRef(
    adapter,
    effectiveContentTable,
    explicitSchema ?? tSchema,
    knownSchemasLower,
  );

  const resolvedContent = await validateTableExists(
    adapter,
    contentTableRefToValidate,
  );
  const cSchema = resolvedContent.schema;
  const baseContentName = resolvedContent.table;
  let resolvedContentTable = contentTableRefToValidate;
  const effectiveCSchema = cSchema || "main";

  if (tSchema === null && effectiveCSchema.toLowerCase() !== "main") {
    tSchema = effectiveCSchema;
    effectiveTSchema = effectiveCSchema;
  }
  if (effectiveCSchema.toLowerCase() !== effectiveTSchema.toLowerCase()) {
    throw new ValidationError(
      `FTS table '${targetTableName}' and content table '${effectiveContentTable}' must be in the same schema.`,
    );
  }

  const safeTargetTable = `${quoteSingleIdentifier(effectiveTSchema)}.${quoteSingleIdentifier(targetTableBaseName)}`;
  const targetExistsAsFts5 = await checkTargetExistsAsFts5(
    adapter,
    effectiveTSchema,
    targetTableBaseName,
    targetTableName,
  );
  assertValidContentTableName(targetTableName, targetTableBaseName, effectiveContentTable, baseContentName);

  const safeContentTable =
    cSchema &&
    cSchema.toLowerCase() !== "main" &&
    cSchema.toLowerCase() !== "temp"
      ? `${quoteSingleIdentifier(cSchema)}.${quoteSingleIdentifier(baseContentName)}`
      : quoteSingleIdentifier(baseContentName);

  const parsedResolvedContent = parseTableReference(resolvedContentTable);
  const hasKnownResolvedSchema =
    parsedResolvedContent.schema !== undefined &&
    knownSchemasLower.has(parsedResolvedContent.schema.toLowerCase());
  if (!hasKnownResolvedSchema && tSchema) {
    resolvedContentTable = `${quoteSingleIdentifier(tSchema)}.${quoteSingleIdentifier(baseContentName)}`;
  }

  return {
    tSchema,
    effectiveTSchema,
    safeTargetTable,
    targetExistsAsFts5,
    resolvedContent,
    resolvedContentTable,
    effectiveCSchema,
    safeContentTable,
  };
}

async function resolveExternalContentConfig(
  adapter: SqliteAdapter,
  resolvedTarget: Awaited<ReturnType<typeof resolveFtsCreateTarget>>,
  effectiveContentTable: string,
  trimmedInputColumns: string[],
  baseOptions: string,
): Promise<PreparedFtsCreateConfig> {
  const {
    tSchema,
    effectiveTSchema,
    safeTargetTable,
    targetExistsAsFts5,
    resolvedContent,
    resolvedContentTable,
    effectiveCSchema,
    safeContentTable,
  } = await resolveExternalContentTarget(
    adapter,
    resolvedTarget,
    effectiveContentTable,
  );
  const baseContentName = resolvedContent.table;

  const validatedColumns = await validateColumnsExist(
    adapter,
    resolvedContentTable,
    trimmedInputColumns,
  );
  const existingColumns = await getTableColumnSet(adapter, resolvedContent);
  const cleanColumns = validatedColumns.map((c) =>
    resolveBareColumnName(
      c,
      baseContentName,
      existingColumns,
      resolvedContent.schema,
    ),
  );

  let options = `${baseOptions}, content=${quoteSingleIdentifier(baseContentName)}`;
  await assertContentTableSupportedType(
    adapter,
    effectiveCSchema,
    baseContentName,
    effectiveContentTable,
  );
  const rowidResult = await resolveContentRowidOption(
    adapter,
    effectiveCSchema,
    baseContentName,
    effectiveContentTable,
  );
  options += rowidResult.contentRowidOption;

  return {
    targetTableName: resolvedTarget.targetTableName,
    effectiveContentTable,
    targetTableBaseName: resolvedTarget.targetTableBaseName,
    tSchema,
    safeTargetTable,
    effectiveTSchema,
    targetExistsAsFts5,
    options,
    resolvedContentTable,
    safeContentTable,
    safeContentRowidExpr: rowidResult.safeContentRowidExpr,
    cleanColumns,
  };
}

export async function prepareFtsCreateConfig(
  adapter: SqliteAdapter,
  input: FtsCreateValidationInput,
  validatedInputs: ValidatedFtsCreateInputs,
  isCodeMode: boolean,
): Promise<PreparedFtsCreateConfig> {
  const { initialTargetTableName, initialContentTable, trimmedInputColumns } =
    validatedInputs;

  const resolvedTarget = await resolveFtsCreateTarget(
    adapter,
    input.schema,
    initialTargetTableName,
    initialContentTable,
    isCodeMode,
  );
  const baseOptions = buildFtsBaseOptions(input);

  if (resolvedTarget.effectiveContentTable) {
    return await resolveExternalContentConfig(
      adapter,
      resolvedTarget,
      resolvedTarget.effectiveContentTable,
      trimmedInputColumns,
      baseOptions,
    );
  }

  const safeTargetTable = `${quoteSingleIdentifier(resolvedTarget.effectiveTSchema)}.${quoteSingleIdentifier(resolvedTarget.targetTableBaseName)}`;
  const targetExistsAsFts5 = await checkTargetExistsAsFts5(
    adapter,
    resolvedTarget.effectiveTSchema,
    resolvedTarget.targetTableBaseName,
    resolvedTarget.targetTableName,
  );
  for (const col of trimmedInputColumns) {
    validateIdentifierReference(col);
  }
  return {
    targetTableName: resolvedTarget.targetTableName,
    effectiveContentTable: undefined,
    targetTableBaseName: resolvedTarget.targetTableBaseName,
    tSchema: resolvedTarget.tSchema,
    safeTargetTable,
    effectiveTSchema: resolvedTarget.effectiveTSchema,
    targetExistsAsFts5,
    options: baseOptions,
    resolvedContentTable: undefined,
    safeContentTable: undefined,
    safeContentRowidExpr: "rowid",
    cleanColumns: trimmedInputColumns.map((c) => unquoteIdentifier(c)),
  };
}
