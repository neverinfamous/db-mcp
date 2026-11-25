/**
 * Schema & Condition Recovery Helpers for Create Index
 *
 * Extracted from indexes-create-helpers.ts to keep every file well under 500 lines.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  isEntirelyQuotedIdentifier,
  resolveExplicitSchema,
  resolveScopedTableRef,
} from "./system-filters.js";
import type { CreateIndexInput } from "./indexes-create-helpers.js";

async function anyCandidateTableExists(
  adapter: SqliteAdapter,
  candidates: string[],
  schemaName: string,
  isCodeMode: boolean,
): Promise<boolean> {
  return candidates.reduce<Promise<boolean>>(async (accPromise, cand) => {
    if (await accPromise) return true;
    try {
      await resolveScopedTableRef(adapter, cand, schemaName, isCodeMode);
      return true;
    } catch {
      return false;
    }
  }, Promise.resolve(false));
}

async function recoverCreateIndexSchemaSwap(
  adapter: SqliteAdapter,
  input: CreateIndexInput,
  rawInputSchema: string,
  isCodeMode: boolean,
  originalError: unknown,
): Promise<{ input: CreateIndexInput; explicitSchema: string | undefined }> {
  const singleCol =
    input.columns.length === 1 && input.columns[0] !== undefined
      ? [input.columns[0]]
      : [];
  try {
    const tblAsSchema = await resolveExplicitSchema(adapter, input.table);
    if (
      await anyCandidateTableExists(
        adapter,
        [rawInputSchema, input.indexName, ...singleCol],
        tblAsSchema,
        isCodeMode,
      )
    ) {
      return {
        input: { ...input, table: rawInputSchema, schema: tblAsSchema },
        explicitSchema: tblAsSchema,
      };
    }
  } catch {
    // input.table is not a schema
  }

  try {
    const idxAsSchema = await resolveExplicitSchema(adapter, input.indexName);
    if (
      await anyCandidateTableExists(
        adapter,
        [rawInputSchema, input.table, ...singleCol],
        idxAsSchema,
        isCodeMode,
      )
    ) {
      return {
        input: { ...input, indexName: rawInputSchema, schema: idxAsSchema },
        explicitSchema: idxAsSchema,
      };
    }
  } catch {
    // input.indexName is not a schema
  }

  if (input.condition === undefined) {
    try {
      await resolveScopedTableRef(adapter, rawInputSchema, undefined, isCodeMode);
      const nextInput: CreateIndexInput = {
        ...input,
        table: rawInputSchema,
        condition: input.table,
      };
      Reflect.deleteProperty(nextInput, "schema");
      return { input: nextInput, explicitSchema: undefined };
    } catch {
      // input.schema is not a table either
    }
  }
  throw originalError;
}

async function recoverCreateIndexConditionAsSchema(
  adapter: SqliteAdapter,
  initialInput: CreateIndexInput,
  rawInputCondition: string,
  isCodeMode: boolean,
): Promise<{ input: CreateIndexInput; explicitSchema: string | undefined }> {
  let input = initialInput;
  const cleanCond = unquoteIdentifier(rawInputCondition.trim()).trim();
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(cleanCond)) {
    try {
      const condAsSchema = await resolveExplicitSchema(adapter, rawInputCondition);
      const singleCol =
        input.columns.length === 1 && input.columns[0] !== undefined
          ? [input.columns[0]]
          : [];
      if (
        await anyCandidateTableExists(
          adapter,
          [input.table, input.indexName, ...singleCol],
          condAsSchema,
          isCodeMode,
        )
      ) {
        const nextInput: CreateIndexInput = { ...input, schema: condAsSchema };
        Reflect.deleteProperty(nextInput, "condition");
        return { input: nextInput, explicitSchema: condAsSchema };
      }
    } catch {
      // Not a valid attached schema; check leading schema fallback below
    }
  }

  if (
    input.columns.length < 1 ||
    /[=<>!]|\s+(?:is|in|like|glob|between|and|or|not)\b|^where\b/i.test(
      rawInputCondition.trim(),
    )
  ) {
    return { input, explicitSchema: undefined };
  }

  try {
    await resolveScopedTableRef(adapter, input.table, undefined, isCodeMode);
    return { input, explicitSchema: undefined };
  } catch {
    // Not an existing table
  }

  try {
    const tblAsSchema = await resolveExplicitSchema(adapter, input.table);
    const prevCol0 = input.columns[0];
    const col0IsExpr =
      prevCol0 !== undefined &&
      !isEntirelyQuotedIdentifier(prevCol0.trim()) &&
      /[(),]|\s+(?:ASC|DESC|COLLATE)\b/i.test(prevCol0.trim());
    const nextInput: CreateIndexInput =
      input.columns.length > 1 || col0IsExpr || prevCol0 === undefined
        ? { ...input, schema: tblAsSchema, table: input.indexName, indexName: rawInputCondition }
        : { ...input, schema: tblAsSchema, table: input.indexName, indexName: prevCol0, columns: [rawInputCondition] };
    Reflect.deleteProperty(nextInput, "condition");
    input = nextInput;
    return { input, explicitSchema: tblAsSchema };
  } catch (schemaErr: unknown) {
    if (schemaErr instanceof ResourceNotFoundError) {
      const singleCol =
        input.columns.length === 1 && input.columns[0] !== undefined
          ? [input.columns[0]]
          : [];
      const candidates = [input.indexName, rawInputCondition, ...singleCol];
      if (
        (await anyCandidateTableExists(adapter, candidates, "main", isCodeMode)) ||
        (await anyCandidateTableExists(adapter, candidates, "temp", isCodeMode))
      ) {
        throw schemaErr;
      }
    }
  }
  return { input, explicitSchema: undefined };
}

export async function resolveCreateIndexSchemaAndCondition(
  adapter: SqliteAdapter,
  initialInput: CreateIndexInput,
  isCodeMode = false,
): Promise<{ input: CreateIndexInput; explicitSchema: string | undefined }> {
  if (initialInput.schema !== undefined) {
    const rawInputSchema = initialInput.schema;
    try {
      const explicitSchema = await resolveExplicitSchema(adapter, rawInputSchema);
      return { input: initialInput, explicitSchema };
    } catch (error: unknown) {
      if (!isCodeMode || !(error instanceof ResourceNotFoundError)) {
        throw error;
      }
      return recoverCreateIndexSchemaSwap(
        adapter,
        initialInput,
        rawInputSchema,
        isCodeMode,
        error,
      );
    }
  }

  if (isCodeMode && initialInput.condition !== undefined) {
    return recoverCreateIndexConditionAsSchema(
      adapter,
      initialInput,
      initialInput.condition,
      isCodeMode,
    );
  }

  return { input: initialInput, explicitSchema: undefined };
}
