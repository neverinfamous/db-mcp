/**
 * Swapped Schema/Table/Index/Column Recovery Helpers for Create Index
 */

import type { z } from "zod";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { ValidationError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  type CreateIndexValidationSchema,
  CreateIndexCodeModeValidationSchema,
} from "../../schemas/schema.js";
import {
  databaseNotFoundError,
  dottedNameSuggestion,
  isEntirelyQuotedIdentifier,
  validateTargetIdentifier,
  formatIndexColumn,
  getDatabaseSchemas,
  loadIndexTableMetadata,
  resolveScopedTableRef,
} from "./system-filters.js";

export type CreateIndexInput = z.infer<typeof CreateIndexValidationSchema>;

export function reparseSwappedColumns(rawCol: string): string[] {
  const parsed = CreateIndexCodeModeValidationSchema.safeParse({
    indexName: "idx",
    table: "tbl",
    columns: rawCol,
  });
  return parsed.success ? parsed.data.columns : [rawCol];
}

export function isCandidateTableColumn(
  rawCand: string,
  colsLower: Set<string>,
  tblName: string,
  schemaName: string,
): boolean {
  const trimmedCand = rawCand.trim();
  if (!isEntirelyQuotedIdentifier(trimmedCand) && /[(),]|\s+(?:ASC|DESC|COLLATE)\b/i.test(trimmedCand)) {
    return true;
  }
  try {
    const fmt = formatIndexColumn(rawCand, colsLower, tblName, schemaName);
    return fmt.columnName !== undefined && colsLower.has(fmt.columnName.toLowerCase());
  } catch {
    return false;
  }
}

export async function resolveIndexNameAndSchema(
  adapter: SqliteAdapter,
  idxInput: string,
  explicitSchema: string | undefined,
  options?: {
    rejectUnknownPrefix?: boolean;
    ifNotExists?: boolean;
    targetSchema?: string;
  },
): Promise<{ actualIndexName: string; indexSchema: string | undefined }> {
  const trimmedIdx = idxInput.trim();
  const rawUnquoted = unquoteIdentifier(trimmedIdx);
  const parsedIdx = parseTableReference(trimmedIdx);
  let resolvedName = rawUnquoted;
  let resolvedSchema = explicitSchema;
  if (!isEntirelyQuotedIdentifier(trimmedIdx) && parsedIdx.schema !== undefined && parsedIdx.schema !== "") {
    const schemas = await getDatabaseSchemas(adapter);
    const knownSchemas = new Set(schemas.map((s) => s.toLowerCase()));
    knownSchemas.add("main");
    if (knownSchemas.has(parsedIdx.schema.toLowerCase())) {
      resolvedName = parsedIdx.table;
      resolvedSchema = parsedIdx.schema;
      if (explicitSchema !== undefined && parsedIdx.schema.toLowerCase() !== explicitSchema.toLowerCase()) {
        throw new ValidationError(
          `Schema mismatch: index schema '${parsedIdx.schema}' does not match schema '${explicitSchema}'`,
        );
      }
    } else if (explicitSchema === undefined && options?.rejectUnknownPrefix === true) {
      let literalExists = false;
      if (options.ifNotExists === true && options.targetSchema !== undefined) {
        const checkSql =
          options.targetSchema.toLowerCase() === "temp"
            ? "SELECT 1 FROM sqlite_temp_master WHERE type='index' AND name=? COLLATE NOCASE"
            : `SELECT 1 FROM ${quoteSingleIdentifier(options.targetSchema)}.sqlite_master WHERE type='index' AND name=? COLLATE NOCASE`;
        const res = await adapter.executeReadQuery(checkSql, [rawUnquoted]);
        literalExists = (res.rows?.length ?? 0) > 0;
      }
      if (!literalExists) {
        throw databaseNotFoundError(
          parsedIdx.schema,
          dottedNameSuggestion(parsedIdx.schema, parsedIdx.table, "index"),
        );
      }
    }
  }
  return { actualIndexName: resolvedName, indexSchema: resolvedSchema };
}

export { resolveCreateIndexSchemaAndCondition } from "./indexes-create-schema-helpers.js";

async function checkCrossSchemaTableMismatch(
  adapter: SqliteAdapter,
  table: string,
  indexSchema: string,
  isCodeMode: boolean,
): Promise<void> {
  try {
    const elsewhere = await resolveScopedTableRef(adapter, table, undefined, isCodeMode);
    if (elsewhere.schema.toLowerCase() !== indexSchema.toLowerCase()) {
      throw new ValidationError(
        `Schema mismatch: table schema '${elsewhere.schema}' does not match index schema '${indexSchema}'`,
      );
    }
  } catch (elsewhereErr: unknown) {
    if (elsewhereErr instanceof ValidationError) throw elsewhereErr;
  }
}

async function tryRecoverSwappedTableFromCol0(
  adapter: SqliteAdapter,
  input: CreateIndexInput,
  firstCol: string,
  explicitSchema: string | undefined,
  isCodeMode: boolean,
): Promise<{
  input: CreateIndexInput;
  indexSchema: string | undefined;
  resolved: { schema: string; table: string; tableRefToValidate: string };
} | undefined> {
  try {
    validateTargetIdentifier(firstCol, "Table");
    const swappedResolved = await resolveScopedTableRef(
      adapter,
      firstCol,
      explicitSchema,
      isCodeMode,
    );
    const { tableColumnsLower: swappedCols } = await loadIndexTableMetadata(
      adapter,
      swappedResolved.schema,
      swappedResolved.table,
      swappedResolved.tableRefToValidate,
      undefined,
    );
    const tblIsCol = isCandidateTableColumn(input.table, swappedCols, swappedResolved.table, swappedResolved.schema);
    const idxIsCol = isCandidateTableColumn(input.indexName, swappedCols, swappedResolved.table, swappedResolved.schema);
    const swappedIndexName = tblIsCol && !idxIsCol ? input.indexName : input.table;
    const swappedCol = tblIsCol && !idxIsCol ? input.table : input.indexName;
    const swappedIdxResolved = await resolveIndexNameAndSchema(adapter, swappedIndexName, explicitSchema);
    return {
      input: { ...input, indexName: swappedIndexName, table: firstCol, columns: reparseSwappedColumns(swappedCol) },
      indexSchema: swappedIdxResolved.indexSchema,
      resolved: swappedResolved,
    };
  } catch {
    return undefined;
  }
}

async function tryRecoverSwappedIndexAndTable(
  adapter: SqliteAdapter,
  input: CreateIndexInput,
  firstCol: string | undefined,
  explicitSchema: string | undefined,
  isCodeMode: boolean,
): Promise<{
  input: CreateIndexInput;
  indexSchema: string | undefined;
  resolved: { schema: string; table: string; tableRefToValidate: string };
} | undefined> {
  try {
    validateTargetIdentifier(input.indexName, "Table");
    const swappedTblResolved = await resolveScopedTableRef(
      adapter,
      input.indexName,
      explicitSchema,
      isCodeMode,
    );
    let swappedIndexName = input.table;
    let swappedColumns = input.columns;
    if (input.columns.length === 1 && firstCol !== undefined) {
      const { tableColumnsLower: swappedCols } = await loadIndexTableMetadata(
        adapter,
        swappedTblResolved.schema,
        swappedTblResolved.table,
        swappedTblResolved.tableRefToValidate,
        undefined,
      );
      const tblIsCol = isCandidateTableColumn(input.table, swappedCols, swappedTblResolved.table, swappedTblResolved.schema);
      const col0IsCol = isCandidateTableColumn(firstCol, swappedCols, swappedTblResolved.table, swappedTblResolved.schema);
      if (tblIsCol && !col0IsCol) {
        swappedIndexName = firstCol;
        swappedColumns = reparseSwappedColumns(input.table);
      }
    }
    const swappedIdxResolved = await resolveIndexNameAndSchema(adapter, swappedIndexName, explicitSchema);
    return {
      input: { ...input, indexName: swappedIndexName, table: input.indexName, columns: swappedColumns },
      indexSchema: swappedIdxResolved.indexSchema,
      resolved: swappedTblResolved,
    };
  } catch {
    return undefined;
  }
}

async function recoverCreateIndexTableTarget(
  adapter: SqliteAdapter,
  input: CreateIndexInput,
  explicitSchema: string | undefined,
  indexSchema: string | undefined,
  isCodeMode: boolean,
  tblErr: unknown,
): Promise<{
  input: CreateIndexInput;
  indexSchema: string | undefined;
  resolved: { schema: string; table: string; tableRefToValidate: string };
}> {
  if (
    explicitSchema === undefined &&
    indexSchema !== undefined &&
    tblErr instanceof ResourceNotFoundError &&
    tblErr.code === "TABLE_NOT_FOUND"
  ) {
    await checkCrossSchemaTableMismatch(adapter, input.table, indexSchema, isCodeMode);
  }
  if (!isCodeMode) throw tblErr;

  const firstCol = input.columns[0];
  const canRecoverSwap =
    tblErr instanceof ResourceNotFoundError && tblErr.code !== "DATABASE_NOT_FOUND";
  let recovered =
    canRecoverSwap && input.columns.length === 1 && firstCol !== undefined
      ? await tryRecoverSwappedTableFromCol0(
          adapter,
          input,
          firstCol,
          explicitSchema,
          isCodeMode,
        )
      : undefined;
  if (recovered === undefined && canRecoverSwap) {
    recovered = await tryRecoverSwappedIndexAndTable(
      adapter,
      input,
      firstCol,
      explicitSchema,
      isCodeMode,
    );
  }
  if (recovered === undefined) throw tblErr;
  return recovered;
}

export async function resolveCreateIndexTargetsWithSwaps(
  adapter: SqliteAdapter,
  initialInput: CreateIndexInput,
  explicitSchema: string | undefined,
  isCodeMode = false,
): Promise<{
  input: CreateIndexInput;
  actualIndexName: string;
  indexSchema: string | undefined;
  targetSchema: string;
  actualTableName: string;
  tableRefToValidate: string;
}> {
  let input = initialInput;
  const idxResolved = await resolveIndexNameAndSchema(adapter, input.indexName, explicitSchema);
  let indexSchema = idxResolved.indexSchema;

  const tableScopeSchema = explicitSchema ?? indexSchema;
  let resolved: { schema: string; table: string; tableRefToValidate: string };
  try {
    resolved = await resolveScopedTableRef(adapter, input.table, tableScopeSchema, isCodeMode);
  } catch (tblErr: unknown) {
    ({ input, indexSchema, resolved } = await recoverCreateIndexTableTarget(
      adapter,
      input,
      explicitSchema,
      indexSchema,
      isCodeMode,
      tblErr,
    ));
  }

  const targetSchema = resolved.schema;
  const actualTableName = resolved.table;
  const tableRefToValidate = resolved.tableRefToValidate;

  if (
    isCodeMode &&
    input.columns.length === 1 &&
    input.columns[0] !== undefined &&
    !input.columns[0].includes("(")
  ) {
    const { tableColumnsLower: initialCols } = await loadIndexTableMetadata(
      adapter,
      targetSchema,
      actualTableName,
      tableRefToValidate,
      indexSchema,
    );
    const col0Valid = isCandidateTableColumn(input.columns[0], initialCols, actualTableName, targetSchema);
    const idxValidCol = isCandidateTableColumn(input.indexName, initialCols, actualTableName, targetSchema);
    if (!col0Valid && idxValidCol) {
      input = { ...input, indexName: input.columns[0], columns: reparseSwappedColumns(input.indexName) };
    }
  }

  const finalIdxResolved = await resolveIndexNameAndSchema(
    adapter,
    input.indexName,
    explicitSchema,
    {
      rejectUnknownPrefix: true,
      ifNotExists: input.ifNotExists,
      targetSchema,
    },
  );

  return {
    input,
    actualIndexName: finalIdxResolved.actualIndexName,
    indexSchema: finalIdxResolved.indexSchema,
    targetSchema,
    actualTableName,
    tableRefToValidate,
  };
}
