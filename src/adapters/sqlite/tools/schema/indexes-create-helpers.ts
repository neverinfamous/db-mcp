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
  resolveExplicitSchema,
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

async function anyCandidateTableExists(
  adapter: SqliteAdapter,
  candidates: string[],
  schemaName: string,
): Promise<boolean> {
  for (const cand of candidates) {
    try {
      await resolveScopedTableRef(adapter, cand, schemaName);
      return true;
    } catch {
      // continue
    }
  }
  return false;
}

export async function resolveCreateIndexSchemaAndCondition(
  adapter: SqliteAdapter,
  initialInput: CreateIndexInput,
  isCodeMode = true,
): Promise<{ input: CreateIndexInput; explicitSchema: string | undefined }> {
  let input = initialInput;
  let explicitSchema: string | undefined = undefined;

  if (input.schema !== undefined) {
    const rawInputSchema = input.schema;
    try {
      explicitSchema = await resolveExplicitSchema(adapter, rawInputSchema);
    } catch (error: unknown) {
      if (isCodeMode && error instanceof ResourceNotFoundError) {
        let recoveredSchemaSwap = false;
        const singleCol = input.columns.length === 1 && input.columns[0] !== undefined ? [input.columns[0]] : [];
        try {
          const tblAsSchema = await resolveExplicitSchema(adapter, input.table);
          if (await anyCandidateTableExists(adapter, [rawInputSchema, input.indexName, ...singleCol], tblAsSchema)) {
            explicitSchema = tblAsSchema;
            input = { ...input, table: rawInputSchema, schema: tblAsSchema };
            recoveredSchemaSwap = true;
          }
        } catch {
          // input.table is not a schema
        }
        if (!recoveredSchemaSwap) {
          try {
            const idxAsSchema = await resolveExplicitSchema(adapter, input.indexName);
            if (await anyCandidateTableExists(adapter, [rawInputSchema, input.table, ...singleCol], idxAsSchema)) {
              explicitSchema = idxAsSchema;
              input = { ...input, indexName: rawInputSchema, schema: idxAsSchema };
              recoveredSchemaSwap = true;
            }
          } catch {
            // input.indexName is not a schema
          }
        }
        if (!recoveredSchemaSwap && input.condition === undefined) {
          try {
            await resolveScopedTableRef(adapter, rawInputSchema, undefined, isCodeMode);
            const nextInput: CreateIndexInput = {
              ...input,
              table: rawInputSchema,
              condition: input.table,
            };
            Reflect.deleteProperty(nextInput, "schema");
            input = nextInput;
            recoveredSchemaSwap = true;
          } catch {
            // input.schema is not a table either
          }
        }
        if (!recoveredSchemaSwap) throw error;
      } else {
        throw error;
      }
    }
  } else if (isCodeMode && input.condition !== undefined) {
    const rawInputCondition = input.condition;
    const cleanCond = unquoteIdentifier(rawInputCondition.trim()).trim();
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(cleanCond)) {
      try {
        const condAsSchema = await resolveExplicitSchema(adapter, rawInputCondition);
        const singleCol = input.columns.length === 1 && input.columns[0] !== undefined ? [input.columns[0]] : [];
        if (await anyCandidateTableExists(adapter, [input.table, input.indexName, ...singleCol], condAsSchema)) {
          explicitSchema = condAsSchema;
          const nextInput: CreateIndexInput = { ...input, schema: condAsSchema };
          Reflect.deleteProperty(nextInput, "condition");
          input = nextInput;
        }
      } catch {
        // Not a valid attached schema; check leading schema fallback below
      }
    }
    if (
      explicitSchema === undefined &&
      input.columns.length >= 1 &&
      !/[=<>!]|\s+(?:is|in|like|glob|between|and|or|not)\b|^where\b/i.test(rawInputCondition.trim())
    ) {
      let tableExistsDirect = false;
      try {
        await resolveScopedTableRef(adapter, input.table, undefined, isCodeMode);
        tableExistsDirect = true;
      } catch {
        // Not an existing table
      }
      if (!tableExistsDirect) {
        try {
          const tblAsSchema = await resolveExplicitSchema(adapter, input.table);
          const prevCol0 = input.columns[0];
          const col0IsExpr =
            prevCol0 !== undefined &&
            !isEntirelyQuotedIdentifier(prevCol0.trim()) &&
            /[(),]|\s+(?:ASC|DESC|COLLATE)\b/i.test(prevCol0.trim());
          explicitSchema = tblAsSchema;
          const nextInput: CreateIndexInput =
            input.columns.length > 1 || col0IsExpr || prevCol0 === undefined
              ? { ...input, schema: tblAsSchema, table: input.indexName, indexName: rawInputCondition }
              : { ...input, schema: tblAsSchema, table: input.indexName, indexName: prevCol0, columns: [rawInputCondition] };
          Reflect.deleteProperty(nextInput, "condition");
          input = nextInput;
        } catch (schemaErr: unknown) {
          if (schemaErr instanceof ResourceNotFoundError) {
            const singleCol = input.columns.length === 1 && input.columns[0] !== undefined ? [input.columns[0]] : [];
            const candidates = [input.indexName, rawInputCondition, ...singleCol];
            if (
              (await anyCandidateTableExists(adapter, candidates, "main")) ||
              (await anyCandidateTableExists(adapter, candidates, "temp"))
            ) {
              throw schemaErr;
            }
          }
        }
      }
    }
  }

  return { input, explicitSchema };
}

export async function resolveCreateIndexTargetsWithSwaps(
  adapter: SqliteAdapter,
  initialInput: CreateIndexInput,
  explicitSchema: string | undefined,
  isCodeMode = true,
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
    if (
      explicitSchema === undefined &&
      indexSchema !== undefined &&
      tblErr instanceof ResourceNotFoundError &&
      tblErr.code === "TABLE_NOT_FOUND"
    ) {
      try {
        const elsewhere = await resolveScopedTableRef(adapter, input.table, undefined, isCodeMode);
        if (elsewhere.schema.toLowerCase() !== indexSchema.toLowerCase()) {
          throw new ValidationError(
            `Schema mismatch: table schema '${elsewhere.schema}' does not match index schema '${indexSchema}'`,
          );
        }
      } catch (elsewhereErr: unknown) {
        if (elsewhereErr instanceof ValidationError) {
          throw elsewhereErr;
        }
      }
    }
    if (!isCodeMode) throw tblErr;
    const firstCol = input.columns[0];
    let recoveredResolved: { schema: string; table: string; tableRefToValidate: string } | undefined;
    const canRecoverSwap = tblErr instanceof ResourceNotFoundError && tblErr.code !== "DATABASE_NOT_FOUND";
    if (canRecoverSwap && input.columns.length === 1 && firstCol !== undefined) {
      try {
        validateTargetIdentifier(firstCol, "Table");
        const swappedResolved = await resolveScopedTableRef(adapter, firstCol, explicitSchema, isCodeMode);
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
        indexSchema = swappedIdxResolved.indexSchema;
        input = { ...input, indexName: swappedIndexName, table: firstCol, columns: reparseSwappedColumns(swappedCol) };
        recoveredResolved = swappedResolved;
      } catch {
        // Fall through to check (indexName, table) swap
      }
    }
    if (recoveredResolved === undefined && canRecoverSwap) {
      try {
        validateTargetIdentifier(input.indexName, "Table");
        const swappedTblResolved = await resolveScopedTableRef(adapter, input.indexName, explicitSchema, isCodeMode);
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
        const swappedTableName = input.indexName;
        const swappedIdxResolved = await resolveIndexNameAndSchema(adapter, swappedIndexName, explicitSchema);
        indexSchema = swappedIdxResolved.indexSchema;
        input = { ...input, indexName: swappedIndexName, table: swappedTableName, columns: swappedColumns };
        recoveredResolved = swappedTblResolved;
      } catch {
        // Fall through
      }
    }
    if (recoveredResolved === undefined) throw tblErr;
    resolved = recoveredResolved;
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
      const swappedIdxName = input.columns[0];
      const swappedColName = input.indexName;
      input = { ...input, indexName: swappedIdxName, columns: reparseSwappedColumns(swappedColName) };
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
