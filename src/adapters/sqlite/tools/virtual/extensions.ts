/**
 * Virtual Table Extension Tools
 *
 * R*Tree and series table creation.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { idempotent } from "../../../../utils/annotations.js";
import {
  InvalidIdentifierError,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
  parseTableReference,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ExtensionNotAvailableError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { isModuleAvailable } from "./analysis.js";
import {
  CreateRtreeTableSchema,
  CreateSeriesTableSchema,
} from "../../schemas/virtual.js";
import {
  CreateRtreeTableOutputSchema,
  CreateSeriesTableOutputSchema,
} from "../../schemas/virtual.js";

function validateSingleColumnIdentifier(rawInput: string): {
  rawColumnName: string;
  safeColumnName: string;
} {
  const trimmed = rawInput.trim();
  if (
    trimmed === "" ||
    trimmed === "." ||
    trimmed.endsWith(".") ||
    /^(""|''|``|\[\])\s*\./.test(trimmed) ||
    /\.\s*(""|''|``|\[\])$/.test(trimmed)
  ) {
    throw new InvalidIdentifierError(
      rawInput,
      "Column name must be a non-empty string",
    );
  }
  const rawColumnName = unquoteIdentifier(trimmed);
  if (rawColumnName.trim() === "") {
    throw new InvalidIdentifierError(
      rawInput,
      "Column name must be a non-empty string",
    );
  }
  const safeColumnName = quoteSingleIdentifier(rawColumnName);
  return { rawColumnName, safeColumnName };
}

async function resolveTargetTableName(
  adapter: SqliteAdapter,
  input: { tableName: string; schema?: string | undefined },
): Promise<{ safeTableName: string; displayTable: string }> {
  const rawName = input.tableName.trim();
  if (rawName === "" || rawName === "." || rawName.endsWith(".")) {
    throw new InvalidIdentifierError(
      input.tableName,
      "Identifier must be a non-empty string",
    );
  }

  const parsedRaw = parseTableReference(rawName);
  const parsed = {
    schema:
      parsedRaw.schema !== undefined
        ? unquoteIdentifier(parsedRaw.schema.trim())
        : undefined,
    table: unquoteIdentifier(parsedRaw.table.trim()),
  };
  if (parsed.schema !== undefined) {
    if (
      /^(""|''|``|\[\])\s*\./.test(rawName) ||
      (parsedRaw.schema !== "" && parsed.schema.trim() === "")
    ) {
      throw new InvalidIdentifierError(
        input.tableName,
        "Schema name must be a non-empty string",
      );
    }
    if (
      /\.\s*(""|''|``|\[\])$/.test(rawName) ||
      parsed.table.trim() === ""
    ) {
      throw new InvalidIdentifierError(
        input.tableName,
        "Table name must be a non-empty string",
      );
    }
    quoteSingleIdentifier(parsed.table);
    if (parsed.schema !== "") {
      quoteSingleIdentifier(parsed.schema);
    }
  }

  const rawUnquotedTable = unquoteIdentifier(rawName);
  if (rawUnquotedTable.trim() === "") {
    throw new InvalidIdentifierError(
      input.tableName,
      "Identifier must be a non-empty string",
    );
  }
  quoteSingleIdentifier(rawUnquotedTable);
  quoteIdentifier(rawName);

  let requestedSchema: string | undefined;
  if (input.schema !== undefined) {
    const rawSchema = input.schema.trim();
    const isQuotedSchema =
      (rawSchema.startsWith('"') && rawSchema.endsWith('"')) ||
      (rawSchema.startsWith("'") && rawSchema.endsWith("'")) ||
      (rawSchema.startsWith("`") && rawSchema.endsWith("`")) ||
      (rawSchema.startsWith("[") && rawSchema.endsWith("]"));
    if (
      !isQuotedSchema &&
      (rawSchema.startsWith(".") || rawSchema.endsWith("."))
    ) {
      throw new InvalidIdentifierError(
        input.schema,
        "Schema name cannot start or end with a dot",
      );
    }
    requestedSchema = unquoteIdentifier(rawSchema).trim();
    if (requestedSchema === "") {
      throw new InvalidIdentifierError(
        input.schema,
        "Schema name must be a non-empty string",
      );
    }
    quoteSingleIdentifier(requestedSchema);
  }

  const extractNames = (
    res: { rows?: Record<string, unknown>[] } | undefined,
  ): string[] =>
    res?.rows
      ? res.rows
          .map((row: Record<string, unknown>) =>
            typeof row["name"] === "string" ? row["name"] : "",
          )
          .filter(Boolean)
      : [];
  const readDbs = await adapter.executeReadQuery("PRAGMA database_list");
  const rawReadDbNames = extractNames(readDbs);
  let writeDbNames: string[] = [];
  try {
    const writeDbs = await adapter.executeWriteQuery("PRAGMA database_list");
    writeDbNames = extractNames(writeDbs);
  } catch {
    // Fallback if executeWriteQuery is not mocked for PRAGMA database_list
  }
  const dbNames = Array.from(
    new Set(["main", "temp", ...rawReadDbNames, ...writeDbNames]),
  );

  let targetSchema: string | undefined;
  let actualTableName: string;

  if (requestedSchema !== undefined) {
    const matchedDb = dbNames.find(
      (n) => n.toLowerCase() === requestedSchema.toLowerCase(),
    );
    if (!matchedDb) {
      throw new ResourceNotFoundError(
        `Database schema '${requestedSchema}' not found`,
        "DATABASE_NOT_FOUND",
        { resourceType: "database", resourceName: requestedSchema },
      );
    }
    targetSchema = matchedDb;
    actualTableName =
      parsed.schema?.toLowerCase() === requestedSchema.toLowerCase()
        ? parsed.table
        : rawUnquotedTable;
    quoteSingleIdentifier(actualTableName);
  } else if (parsed.schema !== undefined) {
    const matchedDb =
      parsed.schema !== ""
        ? dbNames.find(
            (n) => n.toLowerCase() === parsed.schema?.toLowerCase(),
          )
        : undefined;
    if (matchedDb !== undefined) {
      targetSchema = matchedDb;
      actualTableName = parsed.table;
      quoteSingleIdentifier(actualTableName);
    } else {
      // Unquoted dotted table name whose prefix is not an attached schema (e.g., "dot.rtree", ".leading_dot")
      targetSchema = undefined;
      actualTableName = rawUnquotedTable;
      quoteSingleIdentifier(actualTableName);
    }
  } else {
    targetSchema = undefined;
    actualTableName = parsed.table;
    quoteSingleIdentifier(actualTableName);
  }

  const safeTableName = targetSchema
    ? `${quoteSingleIdentifier(targetSchema)}.${quoteSingleIdentifier(actualTableName)}`
    : quoteSingleIdentifier(actualTableName);

  const displayTable =
    requestedSchema !== undefined
      ? parsed.schema !== undefined &&
        parsed.schema !== "" &&
        parsed.schema.toLowerCase() === requestedSchema.toLowerCase()
        ? `${requestedSchema}.${parsed.table}`
        : `${requestedSchema}.${input.tableName}`
      : input.tableName;

  return { safeTableName, displayTable };
}

export function createRtreeTableTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_create_rtree_table",
    description:
      "Create an R-Tree virtual table for spatial indexing. Supports 1-5 dimensions.",
    group: "admin",
    inputSchema: CreateRtreeTableSchema,
    outputSchema: CreateRtreeTableOutputSchema,
    requiredScopes: ["write"],
    annotations: idempotent("Create R-Tree Table"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = CreateRtreeTableSchema.parse(params);

        // Validate and sanitize identifiers
        const {
          rawColumnName: rawIdColumn,
          safeColumnName: idColumn,
        } = validateSingleColumnIdentifier(input.idColumn);

        // Build column list based on dimensions and check for duplicate column names
        const sqlColumns = [idColumn];
        const resultColumns = [rawIdColumn];
        const dimNames = ["X", "Y", "Z", "W", "V"];
        for (let i = 0; i < input.dimensions; i++) {
          const dim = dimNames[i] ?? `D${i}`;
          const minCol = `min${dim}`;
          const maxCol = `max${dim}`;
          if (
            rawIdColumn.toLowerCase() === minCol.toLowerCase() ||
            rawIdColumn.toLowerCase() === maxCol.toLowerCase()
          ) {
            throw new ValidationError(
              `Write query failed: duplicate column name: ${rawIdColumn}`,
              "DUPLICATE_COLUMN",
              {
                suggestion:
                  "A column with this name already exists in the table definition. Ensure all column names are unique.",
              },
            );
          }
          sqlColumns.push(minCol, maxCol);
          resultColumns.push(minCol, maxCol);
        }

        const { safeTableName, displayTable } = await resolveTargetTableName(
          adapter,
          input,
        );

        // Check if rtree module is available
        const rtreeAvailable = await isModuleAvailable(adapter, "rtree");
        if (!rtreeAvailable) {
          throw new ExtensionNotAvailableError("rtree", {
            suggestion:
              "R-Tree extension not available. Use a SQLite build with R-Tree support.",
            wasmLimitation: true,
          });
        }

        const sql = `CREATE VIRTUAL TABLE ${safeTableName} USING rtree(${sqlColumns.join(", ")})`;
        await adapter.executeWriteQuery(sql);

        return {
          success: true,
          message: `Created R-Tree table '${displayTable}' with ${input.dimensions} dimensions`,
          sql,
          columns: resultColumns,
        };
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
        };
      }
    },
  };
}

/**
 * Create persistent series table
 */
export function createSeriesTableTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_create_series_table",
    description:
      "Create a table populated with a series of numbers. Unlike generate_series, this creates a persistent table.",
    group: "admin",
    inputSchema: CreateSeriesTableSchema,
    outputSchema: CreateSeriesTableOutputSchema,
    requiredScopes: ["write"],
    annotations: idempotent("Create Series Table"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = CreateSeriesTableSchema.parse(params);

        // Validate and quote identifiers
        const { safeColumnName: columnName } = validateSingleColumnIdentifier(
          input.columnName,
        );
        const { safeTableName, displayTable } = await resolveTargetTableName(
          adapter,
          input,
        );

        const MAX_SERIES_LENGTH = 100000;
        const diff = BigInt(input.stop) - BigInt(input.start);
        const stepBig = BigInt(input.step);
        const sameDirection =
          (diff >= 0n && stepBig > 0n) || (diff <= 0n && stepBig < 0n);
        const estimatedLength = sameDirection
          ? Number(diff / stepBig + 1n)
          : 0;
        if (estimatedLength > MAX_SERIES_LENGTH) {
          throw new ValidationError(
            `Series length ${estimatedLength} exceeds maximum allowed of ${MAX_SERIES_LENGTH}`,
            "VALIDATION_ERROR",
            { suggestion: `Reduce the range between start and stop, or increase the step size to keep the series under ${MAX_SERIES_LENGTH} rows.` }
          );
        }

        // Create table
        await adapter.executeWriteQuery(
          `CREATE TABLE ${safeTableName} (${columnName} INTEGER PRIMARY KEY) STRICT`,
        );

        // Insert values using a recursive CTE for optimal performance
        // This avoids the AST explosion and parsing overhead of massive VALUES clauses
        const operator = input.step > 0 ? "<=" : ">=";
        try {
          await adapter.executeWriteQuery(
            `
            WITH RECURSIVE
              cnt(x) AS (
                 SELECT ${input.start} WHERE ${input.start} ${operator} ${input.stop}
                 UNION ALL
                 SELECT x + (${input.step}) FROM cnt
                  WHERE x + (${input.step}) ${operator} ${input.stop}
              )
            INSERT OR IGNORE INTO ${safeTableName} (${columnName})
            SELECT x FROM cnt;
            `
          );
        } catch (error) {
          // If insertion fails, drop the table we just created to rollback
          try {
            await adapter.executeWriteQuery(`DROP TABLE IF EXISTS ${safeTableName}`);
          } catch {
            // Ignore rollback errors to ensure we throw the original insertion error
          }
          throw error;
        }

        // Count rows
        const countResult = await adapter.executeReadQuery(
          `SELECT COUNT(*) as cnt FROM ${safeTableName}`,
        );
        const rowCount =
          typeof countResult.rows?.[0]?.["cnt"] === "number"
            ? countResult.rows[0]["cnt"]
            : 0;

        return {
          success: true,
          message: `Created series table '${displayTable}' with ${rowCount} rows`,
          rowCount,
        };
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
        };
      }
    },
  };
}
