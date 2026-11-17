/**
 * Index Listing and Dropping Tools
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { destructive } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, parseTableReference, unquoteIdentifier } from "../../../../utils/index.js";
import { formatHandlerError, ValidationError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  DropIndexSchema,
  DropIndexValidationSchema,
  DropIndexCodeModeValidationSchema,
  DropIndexOutputSchema,
} from "../../schemas/schema.js";
import {
  isEntirelyQuotedIdentifier,
  databaseNotFoundError,
  isSpatialiteSystemIndex,
  isSpatialiteSystemTable,
  collectShadowTablesInSchema,
  validateTargetIdentifier,
  getDatabaseSchemas,
} from "./system-filters.js";
import { rowString } from "../../../../utils/row-accessors.js";

export { createGetIndexesTool } from "./indexes-get.js";

/**
 * Drop an index
 */
export function createDropIndexTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_drop_index",
    description: "Drop (delete) an index from the database.",
    group: "schema",
    inputSchema: DropIndexSchema,
    outputSchema: DropIndexOutputSchema,
    requiredScopes: ["admin"],
    annotations: destructive("Drop Index"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let input;
      try {
        // [INVARIANT] Gate Code Mode positional/container/alias/swapping heuristics
        // behind context.isCodeMode === true so direct MCP calls validate literally.
        input = isCodeMode
          ? DropIndexCodeModeValidationSchema.parse(params)
          : DropIndexValidationSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      if (!input.indexName || typeof input.indexName !== "string") {
        return formatHandlerError(new ValidationError(`Invalid index name '${input.indexName}': must be a non-empty string`));
      }
      try {
        validateTargetIdentifier(input.indexName, "Index");
      } catch (err: unknown) {
        const truncated = input.indexName.length > 50 ? input.indexName.substring(0, 50) + "..." : input.indexName;
        const reason = err instanceof Error ? err.message : "must be a valid identifier";
        return formatHandlerError(new ValidationError(`Invalid index name '${truncated}': ${reason}`));
      }

      const schemas = await getDatabaseSchemas(adapter);
      const isKnownSchema = (name: string | null): boolean =>
        name !== null && schemas.some((s) => s.toLowerCase() === name.toLowerCase());
      const buildSchemaQuery = (s: string): string =>
        s.toLowerCase() === "temp"
          ? `SELECT 'temp' as schema_name, tbl_name FROM sqlite_temp_master WHERE type='index' AND name=? COLLATE NOCASE`
          : `SELECT '${s.replace(/'/g, "''")}' as schema_name, tbl_name FROM ${quoteSingleIdentifier(s)}.sqlite_master WHERE type='index' AND name=? COLLATE NOCASE`;
      const buildAllSchemasQuery = (): string => schemas.map(buildSchemaQuery).join(" UNION ALL ");

      let trimmedIndexInput = input.indexName.trim();
      let rawUnquotedIndex = unquoteIdentifier(trimmedIndexInput);
      let entirelyQuoted = isEntirelyQuotedIdentifier(trimmedIndexInput);
      let parsed = parseTableReference(trimmedIndexInput);
      let actualIndexName = entirelyQuoted || parsed.schema === "" ? rawUnquotedIndex : parsed.table;
      let schemaPrefix =
        !entirelyQuoted && parsed.schema !== undefined && parsed.schema !== ""
          ? parsed.schema
          : null;

      if (input.schema !== undefined) {
        const schemaArg = input.schema;
        let rawSchema = unquoteIdentifier(schemaArg.trim()).trim();
        let didSwap = false;
        if (
          isCodeMode &&
          !isKnownSchema(rawSchema) &&
          schemaPrefix === null &&
          rawSchema !== ""
        ) {
          const indexAsSchema = schemas.find(
            (s) => s.toLowerCase() === rawUnquotedIndex.trim().toLowerCase(),
          );
          if (indexAsSchema !== undefined) {
            const swappedIndexInput = schemaArg;
            try {
              validateTargetIdentifier(swappedIndexInput, "Index");
            } catch (err: unknown) {
              const truncated =
                swappedIndexInput.length > 50
                  ? swappedIndexInput.substring(0, 50) + "..."
                  : swappedIndexInput;
              const reason =
                err instanceof Error ? err.message : "must be a valid identifier";
              return formatHandlerError(
                new ValidationError(`Invalid index name '${truncated}': ${reason}`),
              );
            }
            const swappedParsed = parseTableReference(swappedIndexInput.trim());
            const swappedTargetName =
              isEntirelyQuotedIdentifier(swappedIndexInput.trim()) ||
              swappedParsed.schema === ""
                ? unquoteIdentifier(swappedIndexInput.trim())
                : swappedParsed.table;
            const existsInSwapped = await adapter.executeReadQuery(
              buildSchemaQuery(indexAsSchema),
              [swappedTargetName],
            );
            const existsAsIndex = await adapter.executeReadQuery(
              buildAllSchemasQuery(),
              Array.from({ length: schemas.length }, () => rawUnquotedIndex),
            );
            if (
              (existsInSwapped.rows?.length ?? 0) > 0 ||
              (existsAsIndex.rows?.length ?? 0) === 0
            ) {
              input = {
                ...input,
                indexName: swappedIndexInput,
                schema: indexAsSchema,
              };
              trimmedIndexInput = swappedIndexInput.trim();
              rawUnquotedIndex = unquoteIdentifier(trimmedIndexInput);
              entirelyQuoted = isEntirelyQuotedIdentifier(trimmedIndexInput);
              parsed = parseTableReference(trimmedIndexInput);
              actualIndexName =
                entirelyQuoted || parsed.schema === ""
                  ? rawUnquotedIndex
                  : parsed.table;
              schemaPrefix =
                !entirelyQuoted &&
                parsed.schema !== undefined &&
                parsed.schema !== ""
                  ? parsed.schema
                  : null;
              rawSchema = indexAsSchema;
              didSwap = true;
            }
          } else {
            const schemaArgIsKnownIndex =
              isSpatialiteSystemIndex(rawSchema) ||
              rawSchema.toLowerCase().startsWith("sqlite_") ||
              ((
                await adapter.executeReadQuery(
                  buildAllSchemasQuery(),
                  Array.from({ length: schemas.length }, () => rawSchema),
                )
              ).rows?.length ?? 0) > 0;
            const indexArgIsKnownIndex =
              isSpatialiteSystemIndex(rawUnquotedIndex) ||
              rawUnquotedIndex.toLowerCase().startsWith("sqlite_") ||
              ((
                await adapter.executeReadQuery(
                  buildAllSchemasQuery(),
                  Array.from({ length: schemas.length }, () => rawUnquotedIndex),
                )
              ).rows?.length ?? 0) > 0;
            if (schemaArgIsKnownIndex && !indexArgIsKnownIndex) {
              return formatHandlerError(
                databaseNotFoundError(rawUnquotedIndex.trim()),
              );
            }
          }
        }
        if (!didSwap) {
          try {
            validateTargetIdentifier(schemaArg, "Schema");
          } catch (err: unknown) {
            return formatHandlerError(
              new ValidationError(
                err instanceof Error ? err.message : "Invalid schema name",
              ),
            );
          }
        }
        if (!isKnownSchema(rawSchema)) {
          return formatHandlerError(databaseNotFoundError(rawSchema));
        }
        if (schemaPrefix !== null && schemaPrefix.toLowerCase() !== rawSchema.toLowerCase()) {
          const literalInSchema = await adapter.executeReadQuery(buildSchemaQuery(rawSchema), [rawUnquotedIndex]);
          if ((literalInSchema.rows?.length ?? 0) > 0) {
            actualIndexName = rawUnquotedIndex;
          } else if (isKnownSchema(schemaPrefix)) {
            return formatHandlerError(
              new ValidationError(`Schema mismatch: index schema '${schemaPrefix}' does not match schema '${rawSchema}'`),
            );
          } else {
            actualIndexName = rawUnquotedIndex;
          }
        }
        schemaPrefix = rawSchema;
      } else if (schemaPrefix !== null && !isKnownSchema(schemaPrefix)) {
        const literalRes = await adapter.executeReadQuery(
          buildAllSchemasQuery(),
          Array.from({ length: schemas.length }, () => rawUnquotedIndex),
        );
        if ((literalRes.rows?.length ?? 0) > 0) {
          actualIndexName = rawUnquotedIndex;
          schemaPrefix = null;
        } else {
          return formatHandlerError(databaseNotFoundError(schemaPrefix));
        }
      }

      if (isSpatialiteSystemIndex(actualIndexName) || isSpatialiteSystemIndex(rawUnquotedIndex)) {
        return formatHandlerError(new ValidationError(`Cannot drop system index '${input.indexName}'`, "SYSTEM_INDEX_PROTECTED"));
      }
      if (actualIndexName.toLowerCase().startsWith("sqlite_") || rawUnquotedIndex.toLowerCase().startsWith("sqlite_")) {
        return formatHandlerError(
          new ValidationError(
            "Names starting with 'sqlite_' are reserved for internal SQLite use and cannot be dropped.",
            "RESERVED_NAME",
          ),
        );
      }

      const checkQuery = schemaPrefix ? buildSchemaQuery(schemaPrefix) : buildAllSchemasQuery();
      const queryParams = schemaPrefix ? [actualIndexName] : Array.from({ length: schemas.length }, () => actualIndexName);

      let checkResult;
      try {
        checkResult = await adapter.executeReadQuery(checkQuery, queryParams);
      } catch (error: unknown) {
        if (error instanceof Error && error.message.includes(".sqlite_master")) {
          return formatHandlerError(databaseNotFoundError(String(schemaPrefix)));
        }
        return formatHandlerError(error);
      }
      if ((checkResult.rows?.length ?? 0) === 0 && schemaPrefix !== null) {
        const fallbackQuery = input.schema !== undefined ? buildSchemaQuery(schemaPrefix) : buildAllSchemasQuery();
        const fallbackParams =
          input.schema !== undefined ? [rawUnquotedIndex] : Array.from({ length: schemas.length }, () => rawUnquotedIndex);
        const literalRes = await adapter.executeReadQuery(fallbackQuery, fallbackParams);
        if ((literalRes.rows?.length ?? 0) > 0) {
          checkResult = literalRes;
          actualIndexName = rawUnquotedIndex;
          if (input.schema === undefined) schemaPrefix = null;
        }
      }
      if ((checkResult.rows?.length ?? 0) === 0 && entirelyQuoted) {
        const parsedUnquoted = parseTableReference(rawUnquotedIndex);
        if (
          parsedUnquoted.schema !== undefined &&
          parsedUnquoted.schema !== "" &&
          parsedUnquoted.table.trim() !== "" &&
          isKnownSchema(parsedUnquoted.schema)
        ) {
          if (
            input.schema !== undefined &&
            parsedUnquoted.schema.toLowerCase() !== schemaPrefix?.toLowerCase()
          ) {
            return formatHandlerError(
              new ValidationError(
                `Schema mismatch: index schema '${parsedUnquoted.schema}' does not match schema '${schemaPrefix}'`,
              ),
            );
          }
          if (isSpatialiteSystemIndex(parsedUnquoted.table)) {
            return formatHandlerError(
              new ValidationError(`Cannot drop system index '${input.indexName}'`, "SYSTEM_INDEX_PROTECTED"),
            );
          }
          if (parsedUnquoted.table.toLowerCase().startsWith("sqlite_")) {
            return formatHandlerError(
              new ValidationError(
                "Names starting with 'sqlite_' are reserved for internal SQLite use and cannot be dropped.",
                "RESERVED_NAME",
              ),
            );
          }
          const schemaRes = await adapter.executeReadQuery(buildSchemaQuery(parsedUnquoted.schema), [parsedUnquoted.table]);
          if ((schemaRes.rows?.length ?? 0) > 0) {
            checkResult = schemaRes;
            actualIndexName = parsedUnquoted.table;
            schemaPrefix = parsedUnquoted.schema;
          }
        }
      }

      const rows = checkResult.rows ?? [];
      const indexExists = rows.length > 0;
      const selectedRow = rows.find((r) => rowString(r, "schema_name").toLowerCase() === "temp") ?? rows[0];
      const resolvedSchema = schemaPrefix ?? (indexExists && selectedRow ? rowString(selectedRow, "schema_name") : null);

      if (
        indexExists &&
        selectedRow &&
        (isSpatialiteSystemTable(rowString(selectedRow, "tbl_name")) ||
          rowString(selectedRow, "tbl_name").toLowerCase().startsWith("sqlite_"))
      ) {
        return formatHandlerError(new ValidationError(`Cannot drop system index '${input.indexName}'`, "SYSTEM_INDEX_PROTECTED"));
      }
      if (indexExists && selectedRow && resolvedSchema !== null) {
        const targetTable = rowString(selectedRow, "tbl_name");
        const shadowTablesLower = await collectShadowTablesInSchema(
          adapter,
          resolvedSchema,
        );
        if (shadowTablesLower.has(targetTable.toLowerCase())) {
          return formatHandlerError(
            new ValidationError(
              `Cannot drop index '${input.indexName}' on virtual-table shadow table '${targetTable}'`,
              "SHADOW_TABLE_PROTECTED",
              {
                suggestion:
                  "This index belongs to an internal shadow table owned by a virtual table (e.g., FTS5 '_data'/'_idx'/'_config'/'_docsize' or R-Tree '_node'/'_parent'/'_rowid') and cannot be dropped directly.",
              },
            ),
          );
        }
      }

      if (!indexExists) {
        if (input.ifExists) {
          return { success: true, message: `Index '${input.indexName}' does not exist (no changes made)` };
        }
        return formatHandlerError(
          new ResourceNotFoundError(`Index '${input.indexName}' does not exist`, "INDEX_NOT_FOUND", {
            suggestion: "Index not found. Run sqlite_get_indexes to see available indexes.",
            resourceType: "index",
            resourceName: input.indexName,
          }),
        );
      }

      try {
        const ifExistsClause = input.ifExists ? "IF EXISTS " : "";
        const fullIndexName = resolvedSchema
          ? `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(actualIndexName)}`
          : quoteSingleIdentifier(actualIndexName);
        await adapter.executeQuery(`DROP INDEX ${ifExistsClause}${fullIndexName}`);
        return { success: true, message: `Index '${input.indexName}' dropped successfully` };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
