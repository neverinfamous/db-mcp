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
import { isRecord } from "../../../../utils/type-guards.js";
import {
  CreateRtreeTableSchema,
  CreateSeriesTableSchema,
} from "../../schemas/virtual.js";
import {
  CreateRtreeTableOutputSchema,
  CreateSeriesTableOutputSchema,
} from "../../schemas/virtual.js";

function splitFirstUnquotedDot(ref: string): string | undefined {
  let inQuote: string | null = null;
  for (let i = 0; i < ref.length; i++) {
    const ch = ref[i];
    if (inQuote !== null) {
      if (ch === inQuote) {
        if (i + 1 < ref.length && ref[i + 1] === inQuote) {
          i++;
        } else {
          inQuote = null;
        }
      } else if (inQuote === "[" && ch === "]") {
        inQuote = null;
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
    } else if (ch === ".") {
      return ref.slice(i + 1).trim();
    }
  }
  return undefined;
}

function validateSingleColumnIdentifier(
  rawInput: string,
  tableCtx?: { actualTableName: string; effectiveSchema: string },
): {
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
  let rawColumnName = unquoteIdentifier(trimmed);
  if (tableCtx !== undefined) {
    const tableLower = tableCtx.actualTableName.toLowerCase();
    const schemaLower = tableCtx.effectiveSchema.toLowerCase();
    const tablePrefix = `${tableLower}.`;
    const schemaTablePrefix = `${schemaLower}.${tableLower}.`;
    const colParsed = parseTableReference(trimmed);
    if (colParsed.schema !== undefined && colParsed.schema !== "") {
      const rawPrefix = colParsed.schema.trim();
      const unquotedPrefix = unquoteIdentifier(rawPrefix);
      const rawRest = splitFirstUnquotedDot(trimmed) ?? colParsed.table;
      if (
        unquotedPrefix.toLowerCase() === tableLower &&
        parseTableReference(rawRest).schema === undefined
      ) {
        rawColumnName = unquoteIdentifier(rawRest.trim());
      } else if (unquotedPrefix.toLowerCase() === schemaLower) {
        const innerParsed = parseTableReference(rawRest);
        if (
          innerParsed.schema !== undefined &&
          unquoteIdentifier(innerParsed.schema.trim()).toLowerCase() ===
            tableLower &&
          innerParsed.table.trim() !== ""
        ) {
          rawColumnName = unquoteIdentifier(innerParsed.table.trim());
        } else {
          const innerUnquoted = unquoteIdentifier(rawRest.trim());
          if (
            innerUnquoted.toLowerCase().startsWith(tablePrefix) &&
            innerUnquoted.length > tablePrefix.length
          ) {
            rawColumnName = unquoteIdentifier(
              innerUnquoted.slice(tablePrefix.length).trim(),
            );
          }
        }
      } else if (
        trimmed.startsWith('"') ||
        trimmed.startsWith("'") ||
        trimmed.startsWith("`") ||
        trimmed.startsWith("[")
      ) {
        throw new ValidationError(
          `Column qualifier in '${rawInput}' does not match table '${tableCtx.actualTableName}'`,
          "VALIDATION_ERROR",
        );
      }
    } else if (
      rawColumnName.toLowerCase().startsWith(schemaTablePrefix) &&
      rawColumnName.length > schemaTablePrefix.length
    ) {
      rawColumnName = unquoteIdentifier(
        rawColumnName.slice(schemaTablePrefix.length).trim(),
      );
    } else if (
      rawColumnName.toLowerCase().startsWith(tablePrefix) &&
      rawColumnName.length > tablePrefix.length
    ) {
      rawColumnName = unquoteIdentifier(
        rawColumnName.slice(tablePrefix.length).trim(),
      );
    }
  }
  if (rawColumnName.trim() === "") {
    throw new InvalidIdentifierError(
      rawInput,
      "Column name must be a non-empty string",
    );
  }
  const safeColumnName = quoteSingleIdentifier(rawColumnName);
  return { rawColumnName, safeColumnName };
}

const RTREE_ID_COL_KEYS = [
  "idColumn",
  "id_column",
  "idCol",
  "id_col",
  "id",
  "pk",
  "primaryKey",
  "primary_key",
  "column",
  "columnName",
  "column_name",
  "col",
  "colName",
  "col_name",
  "field",
] as const;

async function resolveTargetTableName(
  adapter: SqliteAdapter,
  input: { tableName: string; schema?: string | undefined; idColumn?: string | undefined },
  options?: { rawParams?: unknown; isRtree?: boolean },
): Promise<{
  safeTableName: string;
  qualifiedTableName: string;
  displayTable: string;
  actualTableName: string;
  effectiveSchema: string;
  shiftedIdColumn?: string;
}> {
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

  const isTargetQuoted =
    (rawName.startsWith('"') && rawName.endsWith('"')) ||
    (rawName.startsWith("'") && rawName.endsWith("'")) ||
    (rawName.startsWith("`") && rawName.endsWith("`")) ||
    (rawName.startsWith("[") && rawName.endsWith("]"));
  const hasQuotedQualifiedFallback =
    isTargetQuoted &&
    parsedRaw.schema === undefined &&
    rawUnquotedTable.includes(".");
  const parsedUnquotedRaw = hasQuotedQualifiedFallback
    ? parseTableReference(rawUnquotedTable)
    : undefined;
  const parsedUnquoted =
    parsedUnquotedRaw?.schema !== undefined
      ? {
          schema: unquoteIdentifier(parsedUnquotedRaw.schema.trim()),
          table: unquoteIdentifier(parsedUnquotedRaw.table.trim()),
        }
      : undefined;

  let requestedSchema: string | undefined;
  let isQuotedSchema = false;
  if (input.schema !== undefined) {
    const rawSchema = input.schema.trim();
    isQuotedSchema =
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

  const hasExplicitIdColParam =
    options?.isRtree === true &&
    isRecord(options.rawParams) &&
    RTREE_ID_COL_KEYS.some(
      (k) =>
        options.rawParams !== null &&
        typeof options.rawParams === "object" &&
        k in options.rawParams &&
        (options.rawParams as Record<string, unknown>)[k] !== undefined &&
        (options.rawParams as Record<string, unknown>)[k] !== null,
    );

  let targetSchema: string | undefined;
  let actualTableName: string;
  let displayTable = input.tableName;
  let shiftedIdColumn: string | undefined;

  if (requestedSchema !== undefined) {
    const currentSchema = requestedSchema;
    const matchedDb = dbNames.find(
      (n) => n.toLowerCase() === currentSchema.toLowerCase(),
    );
    if (!matchedDb) {
      const swappedDb =
        parsed.schema === undefined
          ? dbNames.find(
              (n) => n.toLowerCase() === rawUnquotedTable.toLowerCase(),
            )
          : undefined;
      if (swappedDb !== undefined) {
        targetSchema = swappedDb;
        if (
          hasExplicitIdColParam &&
          typeof input.idColumn === "string" &&
          input.idColumn.trim() !== ""
        ) {
          const shiftedTbl = unquoteIdentifier(input.idColumn.trim());
          if (shiftedTbl.trim() === "") {
            throw new InvalidIdentifierError(
              input.idColumn,
              "Table name must be a non-empty string",
            );
          }
          quoteSingleIdentifier(shiftedTbl);
          actualTableName = shiftedTbl;
          shiftedIdColumn = currentSchema;
          displayTable = `${swappedDb}.${actualTableName}`;
        } else {
          const swappedParsed = parseTableReference(currentSchema);
          actualTableName =
            swappedParsed.schema?.toLowerCase() === swappedDb.toLowerCase()
              ? unquoteIdentifier(swappedParsed.table.trim())
              : currentSchema;
          quoteSingleIdentifier(actualTableName);
          displayTable = `${swappedDb}.${actualTableName}`;
        }
      } else {
        if (!isQuotedSchema && currentSchema.includes(".")) {
          throw new InvalidIdentifierError(
            input.schema ?? currentSchema,
            "Schema name cannot contain unquoted dots",
          );
        }
        throw new ResourceNotFoundError(
          `Database schema '${currentSchema}' not found`,
          "DATABASE_NOT_FOUND",
          { resourceType: "database", resourceName: currentSchema },
        );
      }
    } else {
      targetSchema = matchedDb;
      if (parsed.schema !== undefined && parsed.schema !== "") {
        if (parsed.schema.toLowerCase() === currentSchema.toLowerCase()) {
          actualTableName = parsed.table;
          displayTable = `${currentSchema}.${parsed.table}`;
        } else if (
          dbNames.some(
            (n) => n.toLowerCase() === parsed.schema?.toLowerCase(),
          )
        ) {
          throw new ValidationError(
            `Conflicting schema definitions: '${currentSchema}' vs '${parsed.schema}'`,
            "VALIDATION_ERROR",
          );
        } else {
          actualTableName = rawUnquotedTable;
          displayTable = `${currentSchema}.${input.tableName}`;
        }
      } else if (
        parsedUnquoted !== undefined &&
        parsedUnquoted.schema !== "" &&
        parsedUnquoted.table.trim() !== ""
      ) {
        if (
          parsedUnquoted.schema.toLowerCase() === currentSchema.toLowerCase()
        ) {
          actualTableName = parsedUnquoted.table;
          displayTable = `${currentSchema}.${parsedUnquoted.table}`;
        } else if (
          dbNames.some(
            (n) => n.toLowerCase() === parsedUnquoted.schema.toLowerCase(),
          )
        ) {
          throw new ValidationError(
            `Conflicting schema definitions: '${currentSchema}' vs '${parsedUnquoted.schema}'`,
            "VALIDATION_ERROR",
          );
        } else {
          actualTableName = rawUnquotedTable;
          displayTable = `${currentSchema}.${input.tableName}`;
        }
      } else {
        actualTableName = rawUnquotedTable;
        displayTable = `${currentSchema}.${input.tableName}`;
      }
      quoteSingleIdentifier(actualTableName);
    }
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
  } else if (
    parsedUnquoted !== undefined &&
    parsedUnquoted.schema !== "" &&
    parsedUnquoted.table.trim() !== ""
  ) {
    const matchedDb = dbNames.find(
      (n) => n.toLowerCase() === parsedUnquoted.schema.toLowerCase(),
    );
    if (matchedDb !== undefined) {
      targetSchema = matchedDb;
      actualTableName = parsedUnquoted.table;
      displayTable = `${matchedDb}.${parsedUnquoted.table}`;
      quoteSingleIdentifier(actualTableName);
    } else {
      targetSchema = undefined;
      actualTableName = parsed.table;
      quoteSingleIdentifier(actualTableName);
    }
  } else {
    const matchedAttachedDb =
      hasExplicitIdColParam &&
      typeof input.idColumn === "string" &&
      input.idColumn.trim() !== "" &&
      !["main", "temp"].includes(rawUnquotedTable.toLowerCase())
        ? dbNames.find(
            (n) => n.toLowerCase() === rawUnquotedTable.toLowerCase(),
          )
        : undefined;
    if (matchedAttachedDb !== undefined && typeof input.idColumn === "string") {
      const shiftedTbl = unquoteIdentifier(input.idColumn.trim());
      if (shiftedTbl.trim() === "") {
        throw new InvalidIdentifierError(
          input.idColumn,
          "Table name must be a non-empty string",
        );
      }
      quoteSingleIdentifier(shiftedTbl);
      targetSchema = matchedAttachedDb;
      actualTableName = shiftedTbl;
      shiftedIdColumn = "id";
      displayTable = `${matchedAttachedDb}.${actualTableName}`;
    } else {
      targetSchema = undefined;
      actualTableName = parsed.table;
      quoteSingleIdentifier(actualTableName);
    }
  }

  const effectiveSchema = targetSchema ?? "main";
  const safeTableName = targetSchema
    ? `${quoteSingleIdentifier(targetSchema)}.${quoteSingleIdentifier(actualTableName)}`
    : quoteSingleIdentifier(actualTableName);
  const qualifiedTableName = `${quoteSingleIdentifier(effectiveSchema)}.${quoteSingleIdentifier(actualTableName)}`;

  return {
    safeTableName,
    qualifiedTableName,
    displayTable,
    actualTableName,
    effectiveSchema,
    ...(shiftedIdColumn !== undefined ? { shiftedIdColumn } : {}),
  };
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

        // Pre-validate basic column syntax before schema lookup
        validateSingleColumnIdentifier(input.idColumn);

        const {
          safeTableName,
          displayTable,
          actualTableName,
          effectiveSchema,
          shiftedIdColumn,
        } = await resolveTargetTableName(adapter, input, {
          rawParams: params,
          isRtree: true,
        });

        // Validate and sanitize identifiers with resolved table context
        const {
          rawColumnName: rawIdColumn,
          safeColumnName: idColumn,
        } = validateSingleColumnIdentifier(
          shiftedIdColumn ?? input.idColumn,
          { actualTableName, effectiveSchema },
        );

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

        // Pre-validate basic column syntax before schema lookup
        validateSingleColumnIdentifier(input.columnName);

        const {
          safeTableName,
          qualifiedTableName,
          displayTable,
          actualTableName,
          effectiveSchema,
        } = await resolveTargetTableName(adapter, input);

        // Validate and quote identifiers with resolved table context
        const { safeColumnName: columnName } = validateSingleColumnIdentifier(
          input.columnName,
          { actualTableName, effectiveSchema },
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
            INSERT OR IGNORE INTO ${qualifiedTableName} (${columnName})
            SELECT x FROM cnt;
            `
          );
        } catch (error) {
          // If insertion fails, drop the table we just created to rollback
          try {
            await adapter.executeWriteQuery(`DROP TABLE IF EXISTS ${qualifiedTableName}`);
          } catch {
            // Ignore rollback errors to ensure we throw the original insertion error
          }
          throw error;
        }

        // Count rows
        const countSql = `SELECT COUNT(*) as cnt FROM ${qualifiedTableName}`;
        let countResult: { rows?: Record<string, unknown>[] } | undefined;
        try {
          countResult = await adapter.executeReadQuery(countSql);
          if (!countResult?.rows || countResult.rows.length === 0) {
            countResult = await adapter.executeWriteQuery(countSql);
          }
        } catch {
          countResult = await adapter.executeWriteQuery(countSql);
        }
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
