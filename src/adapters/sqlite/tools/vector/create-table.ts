/**
 * Vector Create Table Tool Implementation
 *
 * Create a table optimized for vector storage with JSON vector column.
 */

import { CreateTableOutputSchema } from "../../schemas/schema.js";
import { databaseNotFoundError } from "../schema/system-filters.js";
import { validateDimensions } from "./dimensions.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { idempotent } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  validateColumnType,
  parseTableReference,
  sanitizeIdentifier,
  unquoteIdentifier,
  InvalidIdentifierError,
} from "../../../../utils/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import {
  extractDirectExplicitVectorSchema,
  extractExplicitVectorSchema,
  unwrapVectorTupleOrMapParams,
  VECTOR_CREATE_TABLE_ALIASES,
  VectorCreateTableSchema,
  VectorCreateTableValidationSchema,
  VectorCreateTableDirectValidationSchema,
} from "../../schemas/vector.js";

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
    handler: async (params: unknown, context: RequestContext) => {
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

        const trimmedInputTable = input.tableName.trim();
        const rawUnquotedTable = unquoteIdentifier(trimmedInputTable);
        if (rawUnquotedTable.trim() === "") {
          throw new InvalidIdentifierError(
            input.tableName,
            "Identifier cannot be empty or whitespace",
          );
        }

        let parsed = parseTableReference(trimmedInputTable);
        if (parsed.schema === "") {
          if (/^(""|''|``|\[\])\./.test(trimmedInputTable)) {
            throw new InvalidIdentifierError(
              input.tableName,
              "Schema or table name cannot be empty",
            );
          }
          parsed = { table: rawUnquotedTable };
        }
        if (parsed.table.trim() === "") {
          throw new InvalidIdentifierError(
            input.tableName,
            "Schema or table name cannot be empty",
          );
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

        if (
          parsed.schema !== undefined &&
          parsed.schema.toLowerCase() !== "main" &&
          parsed.schema.toLowerCase() !== "temp"
        ) {
          let dbNames = ["main", "temp"];
          try {
            const dbsResult = await adapter.executeReadQuery("PRAGMA database_list");
            const fetchedNames = (dbsResult.rows ?? [])
              .map((r) => (typeof r["name"] === "string" ? r["name"] : ""))
              .filter(Boolean);
            for (const name of fetchedNames) {
              if (!dbNames.some((n) => n.toLowerCase() === name.toLowerCase())) {
                dbNames.push(name);
              }
            }
          } catch {
            dbNames = ["main", "temp"];
          }
          const matchedDb = dbNames.find(
            (n) => n.toLowerCase() === parsed.schema?.toLowerCase(),
          );
          if (matchedDb) {
            parsed = { schema: matchedDb, table: parsed.table };
          } else {
            const swappedDb = dbNames.find(
              (n) => n.toLowerCase() === parsed.table.toLowerCase(),
            );
            if (isCodeMode && swappedDb && hasExplicitSchemaParam) {
              parsed = { schema: swappedDb, table: parsed.schema };
            } else if (hasExplicitSchemaParam) {
              throw databaseNotFoundError(parsed.schema);
            } else {
              parsed = { table: rawUnquotedTable };
            }
          }
        }

        const isQuotedPart = (part: string): boolean => {
          const t = part.trim();
          return (
            t.length >= 2 &&
            unquoteIdentifier(t) !== t &&
            ((t.startsWith('"') && t.endsWith('"')) ||
              (t.startsWith("'") && t.endsWith("'")) ||
              (t.startsWith("`") && t.endsWith("`")) ||
              (t.startsWith("[") && t.endsWith("]")))
          );
        };
        const isSafePart = (
          rawPart: string,
          unquotedPart: string,
          allowDottedTable = false,
        ): boolean => {
          if (
            unquotedPart.includes("\x00") ||
            /[;'"`\\]|--|\/\*|\*\//.test(unquotedPart)
          ) {
            return false;
          }
          if (isQuotedPart(rawPart)) {
            quoteSingleIdentifier(unquotedPart);
            return true;
          }
          if (allowDottedTable) {
            return /^\.?[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*$/.test(
              rawPart.trim(),
            );
          }
          return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawPart.trim());
        };

        if (parsed.schema !== undefined) {
          const dotIdx = trimmedInputTable.indexOf(".");
          const rawSchemaPart =
            dotIdx !== -1 ? trimmedInputTable.slice(0, dotIdx) : parsed.schema;
          const rawTablePart =
            dotIdx !== -1 ? trimmedInputTable.slice(dotIdx + 1) : parsed.table;
          if (
            !isSafePart(rawSchemaPart, parsed.schema, false) ||
            !isSafePart(rawTablePart, parsed.table, true)
          ) {
            sanitizeIdentifier(trimmedInputTable);
          }
        } else if (!isSafePart(trimmedInputTable, rawUnquotedTable, true)) {
          sanitizeIdentifier(trimmedInputTable);
        }

        const lowerTableName = parsed.table.toLowerCase();
        if (
          lowerTableName.startsWith("sqlite_") ||
          lowerTableName.startsWith("_mcp_")
        ) {
          throw new ValidationError(
            `Table names starting with 'sqlite_' or '_mcp_' are reserved for internal use`,
            "INVALID_IDENTIFIER",
          );
        }

        const tableName = parsed.schema
          ? `${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(parsed.table)}`
          : quoteSingleIdentifier(parsed.table);

        // Check if table already exists
        const unqualifiedName = parsed.table;
        let tableCheck;
        if (parsed.schema?.toLowerCase() === "temp") {
          tableCheck = await adapter.executeReadQuery(
            `SELECT type, name FROM sqlite_temp_master WHERE name COLLATE NOCASE = ?`,
            [unqualifiedName],
          );
        } else if (parsed.schema?.toLowerCase() === "main") {
          tableCheck = await adapter.executeReadQuery(
            `SELECT type, name FROM sqlite_master WHERE name COLLATE NOCASE = ?`,
            [unqualifiedName],
          );
        } else if (parsed.schema) {
          tableCheck = await adapter.executeReadQuery(
            `SELECT type, name FROM ${quoteSingleIdentifier(parsed.schema)}.sqlite_master WHERE name COLLATE NOCASE = ?`,
            [unqualifiedName],
          );
        } else {
          tableCheck = await adapter.executeReadQuery(
            `SELECT type, name FROM sqlite_temp_master WHERE name COLLATE NOCASE = ? UNION ALL SELECT type, name FROM sqlite_master WHERE name COLLATE NOCASE = ?`,
            [unqualifiedName, unqualifiedName],
          );
        }
        const tableExists = tableCheck.rows && tableCheck.rows.length > 0;

        const { expectedDims, hasDimsColumn } = await validateDimensions(
          adapter,
          tableName,
          tableName,
        );

        const columns = [
          `id ${input.idType} PRIMARY KEY`,
          "vector TEXT NOT NULL", // JSON array
          `dimensions INTEGER DEFAULT ${input.dimensions}`,
        ];
        const requestedAdditionalCols: string[] = [];

        if (input.additionalColumns.length > 0) {
          const reservedNames = new Set([
            "id",
            "vector",
            "dimensions",
            "_version",
            "rowid",
            "_rowid_",
            "oid",
          ]);
          const seenCols = new Set<string>();
          for (const col of input.additionalColumns) {
            const rawColTrimmed = col.name.trim();
            let unquotedCol = unquoteIdentifier(rawColTrimmed).trim();
            const colParsed = parseTableReference(rawColTrimmed);
            if (colParsed.schema !== undefined) {
              const tblPrefix = `${unqualifiedName.toLowerCase()}.`;
              const schemaTblPrefix = parsed.schema
                ? `${parsed.schema.toLowerCase()}.${tblPrefix}`
                : "";
              if (
                colParsed.schema.toLowerCase() ===
                  unqualifiedName.toLowerCase() &&
                colParsed.table.trim() !== ""
              ) {
                unquotedCol = colParsed.table.trim();
              } else if (
                colParsed.schema.toLowerCase() === parsed.schema?.toLowerCase()
              ) {
                const subColParsed = parseTableReference(colParsed.table);
                const innerUnquoted = unquoteIdentifier(colParsed.table).trim();
                if (
                  subColParsed.schema?.toLowerCase() ===
                    unqualifiedName.toLowerCase() &&
                  subColParsed.table.trim() !== ""
                ) {
                  unquotedCol = subColParsed.table.trim();
                } else if (
                  innerUnquoted.toLowerCase().startsWith(tblPrefix) &&
                  innerUnquoted.length > tblPrefix.length
                ) {
                  unquotedCol = unquoteIdentifier(
                    innerUnquoted.slice(tblPrefix.length),
                  ).trim();
                }
              } else if (
                schemaTblPrefix !== "" &&
                unquotedCol.toLowerCase().startsWith(schemaTblPrefix) &&
                unquotedCol.length > schemaTblPrefix.length
              ) {
                unquotedCol = unquoteIdentifier(
                  unquotedCol.slice(schemaTblPrefix.length),
                ).trim();
              } else if (
                unquotedCol.toLowerCase().startsWith(tblPrefix) &&
                unquotedCol.length > tblPrefix.length
              ) {
                unquotedCol = unquoteIdentifier(
                  unquotedCol.slice(tblPrefix.length),
                ).trim();
              }
            }
            if (unquotedCol === "") {
              throw new ValidationError(
                `Invalid column name '${col.name}': column name cannot be empty or whitespace`,
                "INVALID_IDENTIFIER",
              );
            }
            if (
              unquotedCol.includes("\x00") ||
              /[;'"`\\]|--|\/\*|\*\//.test(unquotedCol)
            ) {
              throw new ValidationError(
                `Invalid column name '${col.name}': contains prohibited characters`,
                "INVALID_IDENTIFIER",
              );
            }
            const lowerCol = unquotedCol.toLowerCase();
            if (reservedNames.has(lowerCol)) {
              throw new ValidationError(
                `Column name '${col.name}' is reserved in vector tables`,
              );
            }
            if (seenCols.has(lowerCol)) {
              throw new ValidationError(
                `Duplicate column name '${col.name}' in additionalColumns`,
              );
            }
            seenCols.add(lowerCol);
            requestedAdditionalCols.push(unquotedCol);
            const colName = quoteSingleIdentifier(unquotedCol);
            const trimmedType = col.type.trim();
            if (trimmedType === "") {
              throw new ValidationError(
                `Invalid type '${col.type}' for column '${col.name}': Column type cannot be empty`,
              );
            }
            let safeType = "";
            try {
              safeType = validateColumnType(trimmedType);
              const upperType = safeType.toUpperCase();
              const strictTypes = ["INT", "INTEGER", "REAL", "TEXT", "BLOB", "ANY"];
              if (!strictTypes.includes(upperType)) {
                safeType = "ANY";
              } else {
                safeType = upperType;
              }
            } catch (error: unknown) {
              throw new ValidationError(
                `Invalid type '${col.type}' for column '${col.name}': ${error instanceof Error ? error.message : String(error)}`,
              );
            }
            columns.push(`${colName} ${safeType}`);
          }
        }

        if (tableExists) {
          const objType = rowString(tableCheck.rows?.[0], "type");
          if (objType !== "table") {
            throw new ValidationError(
              `Cannot create vector table '${input.tableName}' because an object of type '${objType}' already exists with that name`,
            );
          }
          const pragmaQuery = parsed.schema
            ? `PRAGMA ${quoteSingleIdentifier(parsed.schema)}.table_xinfo(${quoteSingleIdentifier(parsed.table)})`
            : `PRAGMA table_xinfo(${quoteSingleIdentifier(parsed.table)})`;
          const pragma = await adapter.executeReadQuery(pragmaQuery);
          const pragmaRows = Array.isArray(pragma.rows) ? pragma.rows : [];
          const hasPragmaCols =
            pragmaRows.length > 0 && pragmaRows[0]?.["name"] !== undefined;
          const cols = hasPragmaCols
            ? pragmaRows.map((r) =>
                typeof r["name"] === "string" ? r["name"].toLowerCase() : "",
              )
            : [];
          if (
            (hasPragmaCols || expectedDims === undefined) &&
            (!cols.includes("id") || !cols.includes("vector"))
          ) {
            throw new ValidationError(
              `Table '${input.tableName}' already exists but is not a valid vector table (missing 'id' or 'vector' columns)`,
            );
          }
          if (expectedDims !== undefined && expectedDims !== input.dimensions) {
            throw new ValidationError(
              `Vector table '${input.tableName}' already exists with ${expectedDims} dimensions (requested ${input.dimensions})`,
            );
          } else if (expectedDims === undefined && !hasDimsColumn) {
            throw new ValidationError(
              `Table '${input.tableName}' already exists but is missing the 'dimensions' column. Cannot ensure requested dimensions.`,
            );
          }
          if (hasPragmaCols && requestedAdditionalCols.length > 0) {
            const missingAdditional = requestedAdditionalCols.filter(
              (c) => !cols.includes(c.toLowerCase()),
            );
            if (missingAdditional.length > 0) {
              throw new ValidationError(
                `Vector table '${input.tableName}' already exists but is missing requested additional column(s): ${missingAdditional.join(", ")}`,
              );
            }
          }
        }

        const sql = `CREATE TABLE IF NOT EXISTS ${tableName} (${columns.join(", ")}) STRICT`;

        await adapter.executeQuery(sql);

        return {
          success: true,
          message: `Vector table '${input.tableName}' created with ${input.dimensions} dimensions`,
          sql,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
