/**
 * Create JSON Collection Tool
 *
 * Create an optimized JSON document collection table with ID, data column,
 * optional timestamps, and JSON path indexes.
 */

import {
  CreateJsonCollectionOutputSchema,
  CreateJsonCollectionSchema,
  type CreateJsonCollectionInput,
} from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
  validateJsonPath,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
  QueryError,
} from "../../../../utils/errors/index.js";
import {
  parseCollectionInputParams,
  resolveCollectionTargetAndColumns,
} from "./collection-resolution.js";

/**
 * Create a JSON document collection table
 */
export function createJsonCollectionTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_create_json_collection",
    description:
      "Create an optimized JSON document collection table with ID, data column, optional timestamps, and JSON path indexes.",
    group: "json",
    inputSchema: CreateJsonCollectionSchema,
    outputSchema: CreateJsonCollectionOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Create JSON Collection"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let initialInput: CreateJsonCollectionInput;
      let unwrappedParams: unknown;
      try {
        const parsedParams = await parseCollectionInputParams(
          adapter,
          params,
          isCodeMode,
        );
        initialInput = parsedParams.input;
        unwrappedParams = parsedParams.unwrappedParams;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const {
          input,
          resolvedSchema,
          actualTableName,
          safeTableName,
          safeIdCol,
          safeDataCol,
        } = await resolveCollectionTargetAndColumns(
          adapter,
          initialInput,
          unwrappedParams,
          isCodeMode,
        );

        const sqls: string[] = [];

        // Check if table or view already exists using PRAGMA table_info and sqlite_master fallback
        // (wrapping PRAGMA table_info in try/catch handles broken views whose underlying table was dropped)
        const checkSql =
          resolvedSchema !== undefined
            ? `PRAGMA ${quoteSingleIdentifier(resolvedSchema)}.table_info(${quoteSingleIdentifier(actualTableName)})`
            : `PRAGMA table_info(${quoteSingleIdentifier(actualTableName)})`;
        let tableExists = false;
        try {
          const checkResult = await adapter.executeReadQuery(checkSql, []);
          tableExists = (checkResult.rows?.length ?? 0) > 0;
        } catch {
          tableExists = false;
        }
        if (!tableExists) {
          try {
            const masterTable =
              resolvedSchema?.toLowerCase() === "temp"
                ? "sqlite_temp_master"
                : resolvedSchema !== undefined
                  ? `${quoteSingleIdentifier(resolvedSchema)}.sqlite_master`
                  : "sqlite_master";
            const masterCheck = await adapter.executeReadQuery(
              `SELECT type FROM ${masterTable} WHERE lower(name) = lower(?) AND type IN ('table', 'view')`,
              [actualTableName],
            );
            tableExists = (masterCheck.rows?.length ?? 0) > 0;
            if (!tableExists && resolvedSchema === undefined) {
              const tempMasterCheck = await adapter.executeReadQuery(
                "SELECT type FROM sqlite_temp_master WHERE lower(name) = lower(?) AND type IN ('table', 'view')",
                [actualTableName],
              );
              tableExists = (tempMasterCheck.rows?.length ?? 0) > 0;
            }
          } catch {
            // Fall through if metadata query fails
          }
        }

        if (tableExists) {
          throw new QueryError(
            `Table '${input.tableName}' already exists`,
            "TABLE_EXISTS",
            {
              suggestion:
                "Use a different table name or drop the existing table first.",
              details: { resourceType: "table", resourceName: input.tableName },
            },
          );
        }

        // Validate all index paths upfront before creating anything
        if (input.indexes) {
          const seenPaths = new Set<string>();
          for (const idx of input.indexes) {
            validateJsonPath(idx.path);
            const unquotedPath = idx.path.replace(
              /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\["(?:[^"\\]|\\.)*"\]|\['(?:[^'\\]|\\.)*'\]/g,
              "",
            );
            if (unquotedPath.includes("[*]")) {
              throw new ValidationError(
                "SQLite json_extract index expressions do not support wildcard '[*]' paths. Specify a concrete array index like $[0] or a scalar path.",
                "INVALID_JSON_PATH",
              );
            }
            if (/\[-\d+\]/.test(unquotedPath)) {
              throw new ValidationError(
                "SQLite json_extract index expressions do not support negative array indices like $[-1]. Use $[#-1] to index from the end of an array.",
                "INVALID_JSON_PATH",
              );
            }
            if (unquotedPath.includes("[#]")) {
              throw new ValidationError(
                "SQLite json_extract index expressions do not support '[#]' append paths. Use $[#-1] to reference the last element of an array.",
                "INVALID_JSON_PATH",
              );
            }
            if (seenPaths.has(idx.path)) {
              throw new ValidationError(
                `Duplicate index path provided: '${idx.path}'`,
                "VALIDATION_ERROR",
                { suggestion: "Remove duplicate index paths from your request." },
              );
            }
            seenPaths.add(idx.path);
          }
        }

        // Build CREATE TABLE
        const columns = [
          `${safeIdCol} TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16))))`,
          // Use json_type() IS NOT NULL instead of json_valid() to support both text JSON and JSONB
          // ANY affinity prevents SQLite from casting jsonb (BLOB) back to text JSON
          `${safeDataCol} ANY NOT NULL CHECK(json_type(${safeDataCol}) IS NOT NULL)`,
        ];

        if (input.timestamps) {
          columns.push(`created_at TEXT DEFAULT (datetime('now'))`);
          columns.push(`updated_at TEXT DEFAULT (datetime('now'))`);
        }

        const createSql = `CREATE TABLE IF NOT EXISTS ${safeTableName} (\n  ${columns.join(",\n  ")}\n)`;
        sqls.push(createSql);

        // Pre-compute index statements to validate names
        let indexCount = 0;
        if (input.indexes) {
          const cleanTablePrefix = actualTableName.replace(/[^a-zA-Z0-9_]/g, "_");
          const seenIndexes = new Set<string>();
          const existingIndexes = new Set<string>();
          try {
            const masterTable =
              resolvedSchema?.toLowerCase() === "temp"
                ? "sqlite_temp_master"
                : resolvedSchema !== undefined
                  ? `${quoteSingleIdentifier(resolvedSchema)}.sqlite_master`
                  : "sqlite_master";
            const existingRes = await adapter.executeReadQuery(
              `SELECT name FROM ${masterTable} WHERE type = 'index' AND name IS NOT NULL`,
              [],
            );
            for (const row of existingRes.rows ?? []) {
              if (typeof row["name"] === "string") {
                existingIndexes.add(row["name"].toLowerCase());
              }
            }
          } catch {
            // Ignore metadata query failures and rely on SQLite execution check
          }

          const resolveExplicitIdxName = (rawName: string): string => {
            const trimmed = rawName.trim();
            const unquoted = unquoteIdentifier(trimmed);
            const parsedIdx = parseTableReference(trimmed);
            if (parsedIdx.schema !== undefined && parsedIdx.schema !== "") {
              const effSchema = (resolvedSchema ?? "main").toLowerCase();
              if (
                parsedIdx.schema.toLowerCase() ===
                actualTableName.toLowerCase()
              ) {
                return parsedIdx.table;
              }
              if (parsedIdx.schema.toLowerCase() === effSchema) {
                if (parsedIdx.table.trim() === "") {
                  return parsedIdx.table;
                }
                const innerIdx = parseTableReference(parsedIdx.table.trim());
                return innerIdx.schema?.toLowerCase() ===
                  actualTableName.toLowerCase() &&
                  innerIdx.table.trim() !== ""
                  ? innerIdx.table
                  : parsedIdx.table;
              }
              if (
                ["main", "temp"].includes(parsedIdx.schema.toLowerCase()) &&
                parsedIdx.schema.toLowerCase() !== effSchema
              ) {
                throw new ValidationError(
                  `Schema mismatch: index schema '${parsedIdx.schema}' does not match table schema '${resolvedSchema ?? "main"}'`,
                  "VALIDATION_ERROR",
                );
              }
            }
            return unquoted;
          };

          const reservedExplicit = new Set<string>();
          for (const idx of input.indexes) {
            if (idx.name !== undefined) {
              const unquoted = resolveExplicitIdxName(idx.name);
              if (unquoted.trim().length > 0) {
                reservedExplicit.add(unquoted.toLowerCase());
              }
            }
          }

          for (const idx of input.indexes) {
            const explicitName =
              idx.name !== undefined ? resolveExplicitIdxName(idx.name) : undefined;
            if (explicitName?.trim().length === 0) {
              throw new ValidationError(
                "Invalid identifier: must be a non-empty string",
                "INVALID_IDENTIFIER",
              );
            }
            if (explicitName?.toLowerCase().startsWith("sqlite_")) {
              throw new ValidationError(
                `Object name reserved for internal use: '${explicitName}'`,
                "VALIDATION_ERROR",
              );
            }
            let indexName =
              explicitName ??
              `idx_${cleanTablePrefix}_${idx.path.replace(/[^a-zA-Z0-9_]/g, "_")}`;

            if (explicitName !== undefined) {
              if (seenIndexes.has(indexName.toLowerCase())) {
                throw new ValidationError(
                  `Duplicate explicit index name provided: '${idx.name}'`,
                  "INDEX_CREATION_FAILED",
                  { suggestion: "Ensure all explicit index names are unique." },
                );
              }
            } else {
              let counter = 1;
              const baseName = indexName;
              while (
                seenIndexes.has(indexName.toLowerCase()) ||
                existingIndexes.has(indexName.toLowerCase()) ||
                reservedExplicit.has(indexName.toLowerCase())
              ) {
                indexName = `${baseName}_${counter}`;
                counter++;
              }
            }
            seenIndexes.add(indexName.toLowerCase());

            const safeIndexName = quoteSingleIdentifier(indexName);
            const safePath = idx.path.replace(/'/g, "''");
            const safeSchema =
              resolvedSchema !== undefined
                ? `${quoteSingleIdentifier(resolvedSchema)}.`
                : "";
            const safeTableUnqualified = quoteSingleIdentifier(actualTableName);
            const indexSql = `CREATE INDEX ${safeSchema}${safeIndexName} ON ${safeTableUnqualified}(json_extract(${safeDataCol}, '${safePath}'))`;
            sqls.push(indexSql);
            indexCount++;
          }
        }

        // Execute all statements atomically using SAVEPOINT so active caller transactions are preserved
        const script = `SAVEPOINT create_json_collection;\n${sqls.join(";\n")};\nRELEASE SAVEPOINT create_json_collection;`;
        try {
          await adapter.executeScript(script);
        } catch (err: unknown) {
          try {
            await adapter.executeScript(
              "ROLLBACK TO SAVEPOINT create_json_collection; RELEASE SAVEPOINT create_json_collection;",
            );
          } catch {
            // Ignore rollback errors
          }
          const errMsg = err instanceof Error ? err.message : String(err);
          throw new QueryError(
            `Failed to create collection: ${errMsg}`,
            "COLLECTION_CREATION_FAILED",
            {
              suggestion: "Check your JSON paths and index names.",
              details: { error: errMsg },
            },
          );
        }

        return {
          success: true,
          message: `Created collection '${input.tableName}'${indexCount > 0 ? ` with ${indexCount} index(es)` : ""}`,
          sql: sqls,
          indexCount,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
