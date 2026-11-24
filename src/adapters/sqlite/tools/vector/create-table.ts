/**
 * Vector Create Table Tool Implementation
 *
 * Create a table optimized for vector storage with JSON vector column.
 */

import { CreateTableOutputSchema } from "../../schemas/schema.js";
import { validateDimensions } from "./dimensions.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { idempotent } from "../../../../utils/annotations.js";
import {
  type ErrorResponse,
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  extractDirectExplicitVectorSchema,
  extractExplicitVectorSchema,
  unwrapVectorTupleOrMapParams,
  VECTOR_CREATE_TABLE_ALIASES,
  VectorCreateTableSchema,
  VectorCreateTableValidationSchema,
  VectorCreateTableDirectValidationSchema,
} from "../../schemas/vector.js";
import {
  resolveCreateTableReference,
  lookupExistingTableRow,
  buildAdditionalColumnDefs,
  verifyExistingVectorTable,
} from "./create-table-helpers.js";

async function handleVectorCreateTable(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const isCodeMode = context.isCodeMode === true;
    const input = (
      isCodeMode
        ? VectorCreateTableValidationSchema
        : VectorCreateTableDirectValidationSchema
    ).parse(params);

    if (input.dimensions < 1) {
      throw new ValidationError("Dimensions must be at least 1");
    }

    const hasExplicitSchemaParam =
      (isCodeMode
        ? extractExplicitVectorSchema(
            params,
            (p) => unwrapVectorTupleOrMapParams(p, "createTable", "tableName"),
            VECTOR_CREATE_TABLE_ALIASES,
            true,
          )
        : extractDirectExplicitVectorSchema(params)) !== undefined;

    const { schema, table, quotedTableName } =
      await resolveCreateTableReference(
        adapter,
        input.tableName,
        hasExplicitSchemaParam,
        isCodeMode,
      );

    const existingRow = await lookupExistingTableRow(adapter, schema, table);
    const { expectedDims, hasDimsColumn } = await validateDimensions(
      adapter,
      quotedTableName,
      quotedTableName,
    );

    const columns = [
      `id ${input.idType} PRIMARY KEY`,
      "vector TEXT NOT NULL",
      `dimensions INTEGER DEFAULT ${input.dimensions}`,
    ];
    let requestedAdditionalCols: string[] = [];
    if (input.additionalColumns.length > 0) {
      const built = buildAdditionalColumnDefs(
        input.additionalColumns,
        table,
        schema,
      );
      columns.push(...built.columnDefs);
      requestedAdditionalCols = built.requestedAdditionalCols;
    }

    if (existingRow !== undefined) {
      await verifyExistingVectorTable(
        adapter,
        existingRow,
        input.tableName,
        schema,
        table,
        input.dimensions,
        expectedDims,
        hasDimsColumn,
        requestedAdditionalCols,
      );
    }

    const sql = `CREATE TABLE IF NOT EXISTS ${quotedTableName} (${columns.join(", ")}) STRICT`;
    await adapter.executeQuery(sql);

    return {
      success: true,
      message: `Vector table '${input.tableName}' created with ${input.dimensions} dimensions`,
      sql,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Create a table for vector storage
 */
export function createVectorCreateTableTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_vector_create_table",
    description:
      "Create a table optimized for vector storage with JSON vector column.",
    group: "vector",
    inputSchema: VectorCreateTableSchema,
    outputSchema: CreateTableOutputSchema,
    requiredScopes: ["write"],
    annotations: idempotent("Create Vector Table"),
    handler: (params: unknown, context: RequestContext) =>
      handleVectorCreateTable(adapter, params, context),
  };
}
