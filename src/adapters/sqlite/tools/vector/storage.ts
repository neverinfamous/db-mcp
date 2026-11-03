import { CreateTableOutputSchema } from "../../schemas/schema.js";
/**
 * Vector Storage Tool Implementations
 *
 * Create, store, batch store, and delete vectors.
 */

import {
  parseVector,
  getVectorSelectExpression,
  getJsonArrayValidCondition,
  getBlobVectorValidCondition,
} from "./helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";

import {
  write,
  idempotent,
  destructive,
} from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  validateColumnType,
  parseTableReference,
  sanitizeIdentifier,
  unquoteIdentifier,
  InvalidIdentifierError,
} from "../../../../utils/index.js";
import { rowString, rowStringOrNull } from "../../../../utils/row-accessors.js";
import { formatHandlerError, ValidationError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import { resolveConvenienceTableTarget } from "../core/convenience-schemas.js";
import {
  quoteTableColumn,
  normalizeConvenienceConditions,
} from "../core/convenience.js";
import { normalizeBindValue } from "../core/bind-values.js";
import {
  VectorStoreOutputSchema,
  VectorBatchStoreOutputSchema,
  VectorDeleteOutputSchema,
} from "../../schemas/vector.js";
import {
  VectorStoreSchema,
  VectorCreateTableSchema,
  VectorBatchStoreSchema,
  VectorDeleteSchema,
} from "../../schemas/vector.js";

/**
 * Resolve a table reference for vector tools, supporting literal dotted table names
 * and schema-qualified tables while avoiding extra queries for simple table names.
 */
export async function resolveVectorTableTarget(
  adapter: SqliteAdapter,
  tableName: string,
): Promise<{ safeTable: string; schema?: string; table: string }> {
  const trimmedTable = tableName.trim();
  const rawUnquoted = unquoteIdentifier(trimmedTable);
  if (rawUnquoted.trim() === "") {
    throw new InvalidIdentifierError(tableName, "Table name cannot be empty");
  }
  quoteSingleIdentifier(rawUnquoted);
  const parsed = parseTableReference(trimmedTable);
  if (parsed.table.trim() === "") {
    throw new InvalidIdentifierError(tableName, "Table name cannot be empty");
  }
  if (parsed.schema === "") {
    if (/^(""|''|``|\[\])\./.test(trimmedTable)) {
      throw new InvalidIdentifierError(tableName, "Schema name cannot be empty");
    }
    try {
      const resolved = await resolveConvenienceTableTarget(adapter, trimmedTable);
      return {
        safeTable: resolved.safeTable,
        ...(resolved.schema !== undefined ? { schema: resolved.schema } : {}),
        table: resolved.table,
      };
    } catch {
      return {
        safeTable: quoteSingleIdentifier(rawUnquoted),
        table: rawUnquoted,
      };
    }
  }
  if (parsed.schema !== undefined) {
    quoteSingleIdentifier(parsed.schema);
    quoteSingleIdentifier(parsed.table);
    try {
      const resolved = await resolveConvenienceTableTarget(adapter, trimmedTable);
      return {
        safeTable: resolved.safeTable,
        ...(resolved.schema !== undefined ? { schema: resolved.schema } : {}),
        table: resolved.table,
      };
    } catch {
      return {
        safeTable: `${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(parsed.table)}`,
        schema: parsed.schema,
        table: parsed.table,
      };
    }
  }
  if (parsed.table.includes(".")) {
    try {
      const literalCheck = await adapter.executeReadQuery(
        `SELECT schema FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?)`,
        [parsed.table],
      );
      const literalRows = literalCheck.rows ?? [];
      if (literalRows.length === 0) {
        const innerParsed = parseTableReference(parsed.table);
        if (
          innerParsed.schema !== undefined &&
          innerParsed.schema !== "" &&
          innerParsed.table.trim() !== ""
        ) {
          const innerCheck = await adapter.executeReadQuery(
            `SELECT 1 FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?) LIMIT 1`,
            [innerParsed.table, innerParsed.schema],
          );
          if ((innerCheck.rows?.length ?? 0) > 0) {
            quoteSingleIdentifier(innerParsed.schema);
            quoteSingleIdentifier(innerParsed.table);
            return {
              safeTable: `${quoteSingleIdentifier(innerParsed.schema)}.${quoteSingleIdentifier(innerParsed.table)}`,
              schema: innerParsed.schema,
              table: innerParsed.table,
            };
          }
        }
      } else {
        const resolved = await resolveConvenienceTableTarget(adapter, trimmedTable);
        return {
          safeTable: resolved.safeTable,
          ...(resolved.schema !== undefined ? { schema: resolved.schema } : {}),
          table: resolved.table,
        };
      }
    } catch {
      // Fall through to default single-identifier quoting
    }
  }
  return {
    safeTable: quoteSingleIdentifier(parsed.table),
    table: parsed.table,
  };
}

/**
 * Resolve a column reference against a resolved vector table, preserving literal
 * table-prefixed column names (e.g. "tbl.id" when the column itself is named "tbl.id")
 * without issuing extra queries for normal column names.
 */
export async function resolveVectorColumn(
  adapter: SqliteAdapter,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  colRef: string,
): Promise<string> {
  const defaultQuoted = quoteTableColumn(
    colRef,
    resolvedTable.table,
    resolvedTable.schema,
  );
  const trimmedCol = colRef.trim();
  const rawFull = unquoteIdentifier(trimmedCol);
  const rawStripped = unquoteIdentifier(defaultQuoted);
  if (rawStripped.toLowerCase() === rawFull.toLowerCase()) {
    return defaultQuoted;
  }
  const colParsed = parseTableReference(trimmedCol);
  if (
    resolvedTable.schema === undefined &&
    colParsed.schema !== undefined &&
    colParsed.schema !== "" &&
    colParsed.schema.toLowerCase() !== resolvedTable.table.toLowerCase() &&
    !rawFull
      .toLowerCase()
      .startsWith(`${resolvedTable.table.toLowerCase()}.`)
  ) {
    try {
      const schemaCheck = await adapter.executeReadQuery(
        `PRAGMA ${quoteSingleIdentifier(colParsed.schema)}.table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
      );
      if (!schemaCheck.rows || schemaCheck.rows.length === 0) {
        return quoteSingleIdentifier(rawFull);
      }
    } catch {
      return quoteSingleIdentifier(rawFull);
    }
  }
  const schemaPrefix = resolvedTable.schema
    ? `${quoteSingleIdentifier(resolvedTable.schema)}.`
    : "";
  try {
    const pragma = await adapter.executeReadQuery(
      `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
    );
    if (
      pragma.rows &&
      pragma.rows.length > 0 &&
      pragma.rows[0]?.["name"] !== undefined
    ) {
      const cols = pragma.rows.map((r) => String(r["name"]));
      const exactFull = cols.find(
        (c) => c.toLowerCase() === rawFull.toLowerCase(),
      );
      const exactStripped = cols.find(
        (c) => c.toLowerCase() === rawStripped.toLowerCase(),
      );
      const isSingleOuterQuoted =
        rawFull !== trimmedCol &&
        colParsed.schema === undefined;
      if (
        exactFull !== undefined &&
        (isSingleOuterQuoted ||
          (exactStripped === undefined &&
            !["rowid", "_rowid_", "oid"].includes(rawStripped.toLowerCase())))
      ) {
        return quoteSingleIdentifier(exactFull);
      }
    }
  } catch {
    // Fall back to defaultQuoted
  }
  return defaultQuoted;
}

/**
 * Normalize condition column identifiers for vector tools, preserving literal
 * table-prefixed column names (e.g. "tbl.cat" when the column itself is named "tbl.cat").
 */
export async function resolveVectorConditions<
  T extends { column: string; isExpression?: boolean | undefined },
>(
  adapter: SqliteAdapter,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  conditions: T[],
): Promise<T[]> {
  const resolvedColumnMap = new Map<string, string>();
  for (const cond of conditions) {
    if (!cond.isExpression && !resolvedColumnMap.has(cond.column)) {
      const quoted = await resolveVectorColumn(
        adapter,
        resolvedTable,
        cond.column,
      );
      resolvedColumnMap.set(cond.column, unquoteIdentifier(quoted));
    }
  }
  return normalizeConvenienceConditions(
    conditions,
    resolvedTable.table,
    resolvedColumnMap,
  );
}

function isPragmaTableInfoRows(
  rows: Record<string, unknown>[] | undefined,
): rows is Record<string, unknown>[] {
  return (
    Array.isArray(rows) &&
    rows.length > 0 &&
    rows.every(
      (r) =>
        typeof r["name"] === "string" &&
        ("cid" in r ||
          "type" in r ||
          "dflt_value" in r ||
          "pk" in r ||
          "notnull" in r ||
          "hidden" in r),
    )
  );
}

/**
 * Verify that specified columns exist on a resolved vector table so that backends
 * with SQLITE_DQS enabled (e.g. sql.js WASM) do not silently treat missing
 * double-quoted columns as string literals.
 */
export async function verifyVectorColumnsExist(
  adapter: SqliteAdapter,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  columns: { rawCol: string; allowRowid?: boolean }[],
  existingPragmaRows?: Record<string, unknown>[],
): Promise<void> {
  if (columns.length === 0) return;
  let pragmaRows = existingPragmaRows;
  if (pragmaRows === undefined) {
    const schemaPrefix = resolvedTable.schema
      ? `${quoteSingleIdentifier(resolvedTable.schema)}.`
      : "";
    const pragma = await adapter.executeReadQuery(
      `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
    );
    pragmaRows = pragma.rows;
  }
  if (isPragmaTableInfoRows(pragmaRows)) {
    const cols = pragmaRows.map((r) => String(r["name"]));
    for (const { rawCol, allowRowid } of columns) {
      if (!cols.some((c) => c.toLowerCase() === rawCol.toLowerCase())) {
        if (
          allowRowid === true &&
          ["rowid", "_rowid_", "oid"].includes(rawCol.toLowerCase())
        ) {
          try {
            await adapter.executeReadQuery(
              `SELECT rowid FROM ${resolvedTable.safeTable} LIMIT 0`,
            );
            continue;
          } catch {
            // Table is WITHOUT ROWID and has no explicit rowid column
          }
        }
        throw new ResourceNotFoundError(
          `Column '${rawCol}' not found in table '${resolvedTable.table}'`,
          "COLUMN_NOT_FOUND",
          { resourceType: "column", resourceName: rawCol },
        );
      }
    }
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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorCreateTableSchema.parse(params);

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
          typeof params === "object" &&
          params !== null &&
          (["schema", "database", "db", "alias"] as const).some((k) => {
            const v: unknown = Reflect.get(params, k);
            return typeof v === "string" && v.trim() !== "";
          });

        if (
          parsed.schema !== undefined &&
          parsed.schema.toLowerCase() !== "main" &&
          parsed.schema.toLowerCase() !== "temp"
        ) {
          try {
            const dbsResult = await adapter.executeReadQuery("PRAGMA database_list");
            const dbNames = (dbsResult.rows ?? [])
              .map((r) => (typeof r["name"] === "string" ? r["name"] : ""))
              .filter(Boolean);
            const matchedDb = dbNames.find(
              (n) => n.toLowerCase() === parsed.schema?.toLowerCase(),
            );
            if (matchedDb) {
              parsed = { schema: matchedDb, table: parsed.table };
            } else {
              const swappedDb = hasExplicitSchemaParam
                ? dbNames.find(
                    (n) => n.toLowerCase() === parsed.table.toLowerCase(),
                  )
                : undefined;
              if (swappedDb) {
                parsed = { schema: swappedDb, table: parsed.schema };
              } else if (!hasExplicitSchemaParam) {
                parsed = { table: rawUnquotedTable };
              }
            }
          } catch {
            if (!hasExplicitSchemaParam) {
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
                if (
                  subColParsed.schema?.toLowerCase() ===
                    unqualifiedName.toLowerCase() &&
                  subColParsed.table.trim() !== ""
                ) {
                  unquotedCol = subColParsed.table.trim();
                }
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

/**
 * Validate vector dimensions against table schema.
 * Returns expected dimensions and whether the table has a dimensions column.
 */
export async function validateDimensions(
  adapter: SqliteAdapter,
  tableName: string,
  quotedTable: string,
  vectorColumn?: string,
  idColumn?: string,
): Promise<{
  expectedDims?: number;
  hasDimsColumn: boolean;
  isDimsGenerated?: boolean;
  hasStandardVectorCol?: boolean;
  inferred: boolean;
  uniform?: boolean;
  tableExists?: boolean;
  idColExists?: boolean;
  vecColExists?: boolean;
  idColType?: string;
  swappedIdAndVecCols?: boolean;
}> {
  let expectedDims: number | undefined;
  let dimsDefaultDims: number | undefined;
  let hasDimsColumn = false;
  let isDimsGenerated = false;
  let hasStandardVectorCol = false;
  let inferred = false;
  let tableExists = false;
  let idColExists = false;
  let vecColExists = false;
  let idColType: string | undefined;
  let swappedIdAndVecCols = false;

  const { schema, table } = parseTableReference(quotedTable || tableName);
  const schemaPrefix = schema ? `${quoteSingleIdentifier(schema)}.` : "";
  const rawVectorCol = vectorColumn ? unquoteIdentifier(vectorColumn) : undefined;
  const rawIdCol = idColumn ? unquoteIdentifier(idColumn) : "id";
  const isCustomNonStandardVecCol =
    rawVectorCol !== undefined && rawVectorCol.toLowerCase() !== "vector";

  // Safely check for dimensions column using PRAGMA table_xinfo (supports generated columns)
  let pragmaResult:
    | Awaited<ReturnType<typeof adapter.executeReadQuery>>
    | undefined;
  try {
    pragmaResult = await adapter.executeReadQuery(
      `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(table)})`,
    );
  } catch {
    // Unknown schema or invalid pragma target — tableExists remains false
  }
  
  if (pragmaResult && isPragmaTableInfoRows(pragmaResult.rows)) {
    tableExists = true;
    const rawIdLower = rawIdCol.toLowerCase();
    const idColRow = pragmaResult.rows.find(
      (r: Record<string, unknown>) =>
        typeof r["name"] === "string" &&
        r["name"].toLowerCase() === rawIdLower,
    );
    idColExists =
      idColRow !== undefined ||
      (tableExists &&
        (rawIdLower === "rowid" ||
          rawIdLower === "_rowid_" ||
          rawIdLower === "oid"));
    if (idColRow && typeof idColRow["type"] === "string") {
      idColType = idColRow["type"].trim().toUpperCase();
    }
    if (rawVectorCol !== undefined) {
      const vecColRow = pragmaResult.rows.find(
        (r: Record<string, unknown>) =>
          typeof r["name"] === "string" &&
          r["name"].toLowerCase() === rawVectorCol.toLowerCase(),
      );
      vecColExists = vecColRow !== undefined;
      if (
        vecColRow !== undefined &&
        idColRow !== undefined &&
        rawIdLower !== rawVectorCol.toLowerCase() &&
        ((Number(vecColRow["pk"]) > 0 && Number(idColRow["pk"]) === 0) ||
          (rawIdLower === "vector" &&
            rawVectorCol.toLowerCase() !== "vector"))
      ) {
        swappedIdAndVecCols = true;
      }
      if (vecColRow && typeof vecColRow["type"] === "string") {
        const pragmaTypeMatch =
          /^(?:FLOAT32|FLOAT|NUMERIC|VECTOR)\s*\(\s*(\d+)\s*\)$/i.exec(
            vecColRow["type"].trim(),
          );
        if (pragmaTypeMatch?.[1]) {
          expectedDims = parseInt(pragmaTypeMatch[1], 10);
        }
      }
    } else {
      vecColExists = tableExists;
    }
    hasStandardVectorCol = pragmaResult.rows.some(
      (r: Record<string, unknown>) =>
        typeof r["name"] === "string" && r["name"].toLowerCase() === "vector",
    );
    const dimsAppliesToCol =
      !rawVectorCol ||
      rawVectorCol.toLowerCase() === "vector" ||
      !hasStandardVectorCol;
    const dimsCol = dimsAppliesToCol
      ? pragmaResult.rows.find(
          (r: Record<string, unknown>) =>
            typeof r["name"] === "string" &&
            r["name"].toLowerCase() === "dimensions",
        )
      : undefined;
    if (dimsCol) {
      hasDimsColumn = true;
      const hiddenVal = Number(dimsCol["hidden"]);
      isDimsGenerated = hiddenVal === 2 || hiddenVal === 3;
      if (dimsCol["dflt_value"] !== undefined && dimsCol["dflt_value"] !== null) {
        // dflt_value might be a string like "'3'", "3", or "(3)"
        const dfltValueStr =
          typeof dimsCol["dflt_value"] === "string"
            ? dimsCol["dflt_value"]
            : typeof dimsCol["dflt_value"] === "number"
              ? dimsCol["dflt_value"].toString()
              : "";
        const defaultMatch = /^\s*\(*\s*'?(\d+)'?\s*\)*\s*$/.exec(dfltValueStr);
        if (defaultMatch?.[1]) {
          dimsDefaultDims = parseInt(defaultMatch[1], 10);
          if (!isCustomNonStandardVecCol && expectedDims === undefined) {
            expectedDims = dimsDefaultDims;
          }
        }
      }
    }
  }

  // Try DDL-based check first (works even on empty tables)
  let ddlSql: string | undefined;
  if (tableExists) {
    try {
      if (schema && schema.toLowerCase() !== "main" && schema.toLowerCase() !== "temp") {
        const ddlResult = await adapter.executeReadQuery(
          `SELECT sql FROM ${quoteSingleIdentifier(schema)}.sqlite_master WHERE type='table' AND name COLLATE NOCASE = ?`,
          [table],
        );
        ddlSql = rowStringOrNull(ddlResult.rows?.[0], "sql") ?? undefined;
      } else if (schema?.toLowerCase() === "temp") {
        const ddlResult = await adapter.executeReadQuery(
          `SELECT sql FROM sqlite_temp_master WHERE type='table' AND name COLLATE NOCASE = ?`,
          [table],
        );
        ddlSql = rowStringOrNull(ddlResult.rows?.[0], "sql") ?? undefined;
      } else if (schema?.toLowerCase() === "main") {
        const ddlResult = await adapter.executeReadQuery(
          `SELECT sql FROM sqlite_master WHERE type='table' AND name COLLATE NOCASE = ?`,
          [table],
        );
        ddlSql = rowStringOrNull(ddlResult.rows?.[0], "sql") ?? undefined;
      } else {
        const ddlResult = await adapter.executeReadQuery(
          `SELECT sql FROM sqlite_temp_master WHERE type='table' AND name COLLATE NOCASE = ? UNION ALL SELECT sql FROM sqlite_master WHERE type='table' AND name COLLATE NOCASE = ?`,
          [table, table],
        );
        ddlSql = rowStringOrNull(ddlResult.rows?.[0], "sql") ?? undefined;
      }
    } catch {
      // Ignore DDL query errors if schema does not exist
    }
  }

  if (ddlSql) {
    if (expectedDims === undefined && rawVectorCol) {
      const escapedCol = rawVectorCol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const typeMatch = new RegExp(
        `(?:^|[(,]\\s*)(?:"${escapedCol}"|'${escapedCol}'|\\[${escapedCol}\\]|\`${escapedCol}\`|${escapedCol})\\s+(?:FLOAT32|FLOAT|NUMERIC|VECTOR)\\s*\\(\\s*(\\d+)\\s*\\)`,
        "i",
      ).exec(ddlSql);
      if (typeMatch?.[1]) {
        expectedDims = parseInt(typeMatch[1], 10);
      }
    }
    if (
      dimsDefaultDims === undefined &&
      hasDimsColumn &&
      (!rawVectorCol ||
        rawVectorCol.toLowerCase() === "vector" ||
        !hasStandardVectorCol)
    ) {
      const dimsDefaultMatch =
        /(?:^|[(,]\s*)(?:"dimensions"|'dimensions'|\[dimensions\]|`dimensions`|dimensions)\b\s+(?:INTEGER|INT|REAL|NUMERIC|ANY)?\s*[^,)]*\bDEFAULT\s+\(*\s*'?(\d+)'?\s*\)*\b/i.exec(
          ddlSql,
        );
      if (dimsDefaultMatch?.[1]) {
        dimsDefaultDims = parseInt(dimsDefaultMatch[1], 10);
        if (!isCustomNonStandardVecCol && expectedDims === undefined) {
          expectedDims = dimsDefaultDims;
        }
      }
    }
  }

  // Fallback: infer from existing vector data in the vector column
  if (expectedDims === undefined && rawVectorCol) {
    try {
      const quotedVecCol = quoteSingleIdentifier(rawVectorCol);
      const validVecCond = `CASE WHEN ${getJsonArrayValidCondition(quotedVecCol)} THEN json_array_length(${quotedVecCol}) > 0 AND NOT EXISTS (SELECT 1 FROM json_each(${quotedVecCol}) WHERE type NOT IN ('integer', 'real')) WHEN ${getBlobVectorValidCondition(quotedVecCol)} THEN length(${quotedVecCol}) % 4 = 0 AND length(${quotedVecCol}) > 0 ELSE 0 END`;
      const vecCheck = await adapter.executeReadQuery(
        `SELECT ${getVectorSelectExpression(quotedVecCol)} as _vec FROM ${quotedTable} WHERE ${quotedVecCol} IS NOT NULL ORDER BY CASE WHEN ${validVecCond} THEN 0 ELSE 1 END LIMIT 50`,
      );
      if (vecCheck.rows && vecCheck.rows.length > 0) {
        let inferredDim: number | undefined;
        let uniform = true;
        for (const row of vecCheck.rows) {
          const rawVec = row["_vec"];
          if (rawVec !== undefined && rawVec !== null) {
            try {
              const parsed = parseVector(rawVec);
              if (parsed.length > 0) {
                if (inferredDim === undefined) {
                  inferredDim = parsed.length;
                } else if (inferredDim !== parsed.length) {
                  uniform = false;
                  break;
                }
              }
            } catch {
              // Not valid format — skip inference, try next row
            }
          }
        }
        if (!uniform) {
          return {
            hasDimsColumn,
            ...(isDimsGenerated ? { isDimsGenerated: true } : {}),
            hasStandardVectorCol,
            inferred: false,
            uniform: false,
            tableExists,
            idColExists,
            vecColExists,
            ...(idColType !== undefined ? { idColType } : {}),
            ...(swappedIdAndVecCols ? { swappedIdAndVecCols: true } : {}),
          };
        }
        if (inferredDim !== undefined) {
          expectedDims = inferredDim;
          inferred = true;
          return {
            expectedDims,
            hasDimsColumn,
            ...(isDimsGenerated ? { isDimsGenerated: true } : {}),
            hasStandardVectorCol,
            inferred,
            uniform: true,
            tableExists,
            idColExists,
            vecColExists,
            ...(idColType !== undefined ? { idColType } : {}),
            ...(swappedIdAndVecCols ? { swappedIdAndVecCols: true } : {}),
          };
        }
        return {
          ...(dimsDefaultDims !== undefined
            ? { expectedDims: dimsDefaultDims }
            : {}),
          hasDimsColumn,
          ...(isDimsGenerated ? { isDimsGenerated: true } : {}),
          hasStandardVectorCol,
          inferred: false,
          tableExists,
          idColExists,
          vecColExists,
          ...(idColType !== undefined ? { idColType } : {}),
          ...(swappedIdAndVecCols ? { swappedIdAndVecCols: true } : {}),
        };
      }
    } catch {
      // Table or column does not exist — fall through
    }
  }

  if (expectedDims === undefined && dimsDefaultDims !== undefined) {
    expectedDims = dimsDefaultDims;
  }

  // Fallback: check existing row data in dimensions column (when column applies to target vectorColumn)
  if (expectedDims === undefined && hasDimsColumn) {
    try {
      const dimCheck = await adapter.executeReadQuery(
        `SELECT DISTINCT dimensions AS _dims FROM ${quotedTable} WHERE dimensions IS NOT NULL AND typeof(dimensions) IN ('integer', 'real') AND dimensions > 0 LIMIT 2`,
      );
      if (dimCheck.rows && dimCheck.rows.length > 1) {
        return {
          hasDimsColumn,
          ...(isDimsGenerated ? { isDimsGenerated: true } : {}),
          hasStandardVectorCol,
          inferred: false,
          uniform: false,
          tableExists,
          idColExists,
          vecColExists,
          ...(idColType !== undefined ? { idColType } : {}),
          ...(swappedIdAndVecCols ? { swappedIdAndVecCols: true } : {}),
        };
      }
      const rowDimsVal = dimCheck.rows?.[0]?.["_dims"];
      if (rowDimsVal !== undefined && rowDimsVal !== null) {
        const parsedDim = Number(rowDimsVal);
        if (Number.isFinite(parsedDim) && parsedDim > 0) {
          expectedDims = Math.floor(parsedDim);
          inferred = true;
        }
      }
    } catch {
      hasDimsColumn = false;
    }
  }

  return {
    ...(expectedDims !== undefined ? { expectedDims } : {}),
    hasDimsColumn,
    ...(isDimsGenerated ? { isDimsGenerated: true } : {}),
    hasStandardVectorCol,
    inferred,
    tableExists,
    idColExists,
    vecColExists,
    ...(idColType !== undefined ? { idColType } : {}),
    ...(swappedIdAndVecCols ? { swappedIdAndVecCols: true } : {}),
  };
}

export async function tryResolveSwappedAttachedStoreTarget(
  adapter: SqliteAdapter,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  rawIdCol: string,
  rawVectorCol: string,
  requireVectorColumn = true,
  requireIdColumn = true,
): Promise<{
  resolvedTable: { safeTable: string; schema?: string; table: string };
  idColumn: string;
  vectorColumn: string;
  rawIdCol: string;
  rawVectorCol: string;
} | null> {
  if (
    resolvedTable.schema === "" ||
    (resolvedTable.schema === undefined &&
      rawVectorCol.toLowerCase() === "vector" &&
      rawIdCol.toLowerCase() === "id")
  ) {
    return null;
  }
  try {
    const dbList = await adapter.executeReadQuery("PRAGMA database_list");
    const dbNames = (dbList.rows ?? [])
      .map((r) => (typeof r["name"] === "string" ? r["name"] : ""))
      .filter(Boolean);
    let matchedSchema: string | undefined;
    let candidateTable = "";
    let remainingCol = "";
    let altPragma:
      | Awaited<ReturnType<typeof adapter.executeReadQuery>>
      | undefined;

    if (resolvedTable.schema !== undefined) {
      const schemaFromResolved = dbNames.find(
        (n) => n.toLowerCase() === resolvedTable.schema?.toLowerCase(),
      );
      if (schemaFromResolved !== undefined && resolvedTable.table.includes(".")) {
        const subParsed = parseTableReference(resolvedTable.table);
        if (
          subParsed.schema !== undefined &&
          subParsed.schema.trim() !== "" &&
          subParsed.table.trim() !== ""
        ) {
          const checkPragma = await adapter.executeReadQuery(
            `PRAGMA ${quoteSingleIdentifier(schemaFromResolved)}.table_xinfo(${quoteSingleIdentifier(subParsed.schema)})`,
          );
          if (checkPragma.rows && checkPragma.rows.length > 0) {
            matchedSchema = schemaFromResolved;
            candidateTable = subParsed.schema;
            altPragma = checkPragma;
            remainingCol = subParsed.table;
          }
        }
      } else if (
        schemaFromResolved === undefined &&
        !resolvedTable.table.includes(".")
      ) {
        for (const searchSchema of ["temp", "main"]) {
          const foundDb = dbNames.find(
            (n) => n.toLowerCase() === searchSchema,
          );
          if (foundDb === undefined) continue;
          const checkPragma = await adapter.executeReadQuery(
            `PRAGMA ${quoteSingleIdentifier(foundDb)}.table_xinfo(${quoteSingleIdentifier(resolvedTable.schema)})`,
          );
          if (checkPragma.rows && checkPragma.rows.length > 0) {
            matchedSchema = foundDb;
            candidateTable = resolvedTable.schema;
            altPragma = checkPragma;
            remainingCol = resolvedTable.table;
            break;
          }
        }
      }
    } else {
      matchedSchema = dbNames.find(
        (n) => n.toLowerCase() === resolvedTable.table.toLowerCase(),
      );
      if (matchedSchema !== undefined) {
        candidateTable =
          rawIdCol.toLowerCase() === "id" ? rawVectorCol : rawIdCol;
        altPragma = await adapter.executeReadQuery(
          `PRAGMA ${quoteSingleIdentifier(matchedSchema)}.table_xinfo(${quoteSingleIdentifier(candidateTable)})`,
        );
        if (altPragma.rows && altPragma.rows.length > 0) {
          remainingCol =
            rawIdCol.toLowerCase() === "id" ? "vector" : rawVectorCol;
        } else if (rawVectorCol.toLowerCase() !== candidateTable.toLowerCase()) {
          altPragma = await adapter.executeReadQuery(
            `PRAGMA ${quoteSingleIdentifier(matchedSchema)}.table_xinfo(${quoteSingleIdentifier(rawVectorCol)})`,
          );
          if (altPragma.rows && altPragma.rows.length > 0) {
            candidateTable = rawVectorCol;
            remainingCol = rawIdCol;
          }
        }
        if (
          (!altPragma?.rows || altPragma.rows.length === 0) &&
          (rawIdCol.includes(".") || rawVectorCol.includes("."))
        ) {
          for (const colCandidate of [rawIdCol, rawVectorCol]) {
            if (!colCandidate.includes(".")) continue;
            const parsedCol = parseTableReference(colCandidate.trim());
            if (
              parsedCol.schema !== undefined &&
              parsedCol.schema.trim() !== "" &&
              parsedCol.table.trim() !== ""
            ) {
              const checkPragma = await adapter.executeReadQuery(
                `PRAGMA ${quoteSingleIdentifier(matchedSchema)}.table_xinfo(${quoteSingleIdentifier(parsedCol.schema)})`,
              );
              if (checkPragma.rows && checkPragma.rows.length > 0) {
                candidateTable = parsedCol.schema;
                altPragma = checkPragma;
                if (rawIdCol.includes(".")) {
                  const pId = parseTableReference(rawIdCol.trim());
                  if (
                    pId.schema?.toLowerCase() ===
                      candidateTable.toLowerCase() &&
                    pId.table.trim() !== ""
                  ) {
                    rawIdCol = pId.table;
                  }
                }
                if (rawVectorCol.includes(".")) {
                  const pVec = parseTableReference(rawVectorCol.trim());
                  if (
                    pVec.schema?.toLowerCase() ===
                      candidateTable.toLowerCase() &&
                    pVec.table.trim() !== ""
                  ) {
                    rawVectorCol = pVec.table;
                  }
                }
                remainingCol =
                  rawIdCol.toLowerCase() !== "id" ? rawIdCol : rawVectorCol;
                break;
              }
            }
          }
        }
      } else {
        const schemaFromId =
          rawIdCol.toLowerCase() !== "id"
            ? dbNames.find((n) => n.toLowerCase() === rawIdCol.toLowerCase())
            : undefined;
        const schemaFromVec =
          rawVectorCol.toLowerCase() !== "vector"
            ? dbNames.find((n) => n.toLowerCase() === rawVectorCol.toLowerCase())
            : undefined;
        const candidateSchema = schemaFromId ?? schemaFromVec;
        if (candidateSchema !== undefined) {
          const checkPragma = await adapter.executeReadQuery(
            `PRAGMA ${quoteSingleIdentifier(candidateSchema)}.table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
          );
          if (checkPragma.rows && checkPragma.rows.length > 0) {
            matchedSchema = candidateSchema;
            candidateTable = resolvedTable.table;
            altPragma = checkPragma;
            remainingCol = schemaFromId !== undefined ? rawVectorCol : rawIdCol;
          }
        }
      }
    }

    if (
      matchedSchema === undefined ||
      !altPragma?.rows ||
      altPragma.rows.length === 0
    ) {
      return null;
    }
    const newResolvedTable = {
      safeTable: `${quoteSingleIdentifier(matchedSchema)}.${quoteSingleIdentifier(candidateTable)}`,
      schema: matchedSchema,
      table: candidateTable,
    };
    const preservedIdCol =
      rawIdCol.toLowerCase() !== "id" &&
      rawIdCol.toLowerCase() !== matchedSchema.toLowerCase() &&
      rawIdCol.toLowerCase() !== candidateTable.toLowerCase() &&
      rawIdCol.toLowerCase() !== remainingCol.toLowerCase()
        ? rawIdCol
        : "id";
    const preservedVecCol =
      rawVectorCol.toLowerCase() !== "vector" &&
      rawVectorCol.toLowerCase() !== matchedSchema.toLowerCase() &&
      rawVectorCol.toLowerCase() !== candidateTable.toLowerCase() &&
      rawVectorCol.toLowerCase() !== remainingCol.toLowerCase()
        ? rawVectorCol
        : "vector";
    let nextIdColName = preservedIdCol;
    let nextVecColName =
      remainingCol.toLowerCase() === "id" ? preservedVecCol : remainingCol;
    if (
      remainingCol.toLowerCase() !== "id" &&
      remainingCol.toLowerCase() !== "vector"
    ) {
      const colLower = remainingCol.toLowerCase();
      const matchedRow = altPragma.rows.find(
        (r) =>
          typeof r["name"] === "string" && r["name"].toLowerCase() === colLower,
      );
      const hasVectorCol = altPragma.rows.some(
        (r) =>
          typeof r["name"] === "string" && r["name"].toLowerCase() === "vector",
      );
      const hasIdCol = altPragma.rows.some(
        (r) =>
          typeof r["name"] === "string" && r["name"].toLowerCase() === "id",
      );
      const isPkOrId =
        (matchedRow !== undefined && Number(matchedRow["pk"]) > 0) ||
        (matchedRow !== undefined && !hasIdCol && hasVectorCol) ||
        colLower === "id" ||
        colLower === "rowid" ||
        colLower === "_rowid_" ||
        colLower === "oid" ||
        colLower === "pk" ||
        colLower === "key" ||
        colLower === "uuid" ||
        colLower.endsWith(".id") ||
        colLower.endsWith("_id") ||
        colLower.endsWith(".pk") ||
        colLower.endsWith("_pk") ||
        colLower.endsWith(".key") ||
        colLower.endsWith("_key") ||
        colLower.endsWith(".uuid") ||
        colLower.endsWith("_uuid");
      if (
        (!requireVectorColumn && matchedRow !== undefined) ||
        (isPkOrId &&
          (hasVectorCol || !hasIdCol || preservedVecCol !== "vector") &&
          colLower !== "vector")
      ) {
        nextIdColName = remainingCol;
        nextVecColName = preservedVecCol;
      }
    }
    const targetVecExists =
      !requireVectorColumn ||
      altPragma.rows.some(
        (r) =>
          typeof r["name"] === "string" &&
          r["name"].toLowerCase() === nextVecColName.toLowerCase(),
      );
    const nextIdLower = nextIdColName.toLowerCase();
    const targetIdExists =
      !requireIdColumn ||
      nextIdLower === "rowid" ||
      nextIdLower === "_rowid_" ||
      nextIdLower === "oid" ||
      altPragma.rows.some(
        (r) =>
          typeof r["name"] === "string" &&
          r["name"].toLowerCase() === nextIdLower,
      );
    if (!targetVecExists || !targetIdExists) {
      return null;
    }
    const newIdColumn = await resolveVectorColumn(
      adapter,
      newResolvedTable,
      nextIdColName,
    );
    const newVectorColumn = await resolveVectorColumn(
      adapter,
      newResolvedTable,
      nextVecColName,
    );
    return {
      resolvedTable: newResolvedTable,
      idColumn: newIdColumn,
      vectorColumn: newVectorColumn,
      rawIdCol: unquoteIdentifier(newIdColumn),
      rawVectorCol: unquoteIdentifier(newVectorColumn),
    };
  } catch {
    return null;
  }
}

function normalizeVectorStoreId(
  rawId: string | number,
  idColType: string | undefined,
): { bindId: string | number; useIntCast: boolean } {
  const upperType = (idColType ?? "").toUpperCase();
  const isTextCol =
    upperType.includes("TEXT") ||
    upperType.includes("CHAR") ||
    upperType.includes("CLOB");
  const isIntCol = upperType === "INTEGER" || upperType === "INT";

  if (isTextCol && typeof rawId === "number") {
    return { bindId: String(rawId), useIntCast: false };
  }
  if (!isTextCol && typeof rawId === "string" && /^-?\d+$/.test(rawId)) {
    try {
      const b = BigInt(rawId);
      if (b >= -9223372036854775808n && b <= 9223372036854775807n) {
        if (
          b < BigInt(Number.MIN_SAFE_INTEGER) ||
          b > BigInt(Number.MAX_SAFE_INTEGER)
        ) {
          return { bindId: rawId, useIntCast: true };
        }
        if (isIntCol) {
          return { bindId: Number(rawId), useIntCast: false };
        }
      }
    } catch {
      // Not a valid BigInt — bind as-is
    }
  }
  return { bindId: rawId, useIntCast: false };
}

/**
 * Store a vector
 */
export function createVectorStoreTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vector_store",
    description: "Store or update a vector in the database.",
    group: "vector",
    inputSchema: VectorStoreSchema,
    outputSchema: VectorStoreOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Store Vector"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorStoreSchema.parse(params);

        if (input.vector.length === 0) {
          throw new ValidationError(
            "vector is required and must be a non-empty array of numbers",
          );
        }
        if (typeof input.id === "number" && !Number.isFinite(input.id)) {
          throw new ValidationError(
            "id must be a finite number",
            "VALIDATION_ERROR",
          );
        }

        // Validate and quote identifiers (supports literal dotted tables and quoted/qualified columns)
        let resolvedTable = await resolveVectorTableTarget(adapter, input.table);
        let table = resolvedTable.safeTable;
        let idColumn = await resolveVectorColumn(
          adapter,
          resolvedTable,
          input.idColumn,
        );
        let vectorColumn = await resolveVectorColumn(
          adapter,
          resolvedTable,
          input.vectorColumn,
        );
        let rawIdCol = unquoteIdentifier(idColumn);
        let rawVectorCol = unquoteIdentifier(vectorColumn);

        if (rawIdCol.toLowerCase() === rawVectorCol.toLowerCase()) {
          throw new ValidationError(
            "idColumn and vectorColumn cannot refer to the same column",
            "INVALID_IDENTIFIER",
          );
        }

        // Validate dimensions against table schema
        let hasDimsColumn = false;
        let hasAnyDimsColumn = false;
        let expectedDims: number | undefined;
        let idColType: string | undefined;
        try {
          let dims = await validateDimensions(
            adapter,
            input.table,
            table,
            rawVectorCol,
            rawIdCol,
          );
          if (!dims.tableExists || !dims.vecColExists || !dims.idColExists) {
            if (
              dims.tableExists &&
              !dims.idColExists &&
              dims.vecColExists &&
              dims.hasStandardVectorCol &&
              rawIdCol.toLowerCase() === "id" &&
              rawVectorCol.toLowerCase() !== "vector"
            ) {
              idColumn = vectorColumn;
              rawIdCol = rawVectorCol;
              vectorColumn = quoteSingleIdentifier("vector");
              rawVectorCol = "vector";
              dims = await validateDimensions(
                adapter,
                table,
                table,
                rawVectorCol,
                rawIdCol,
              );
            } else {
              const swapped = await tryResolveSwappedAttachedStoreTarget(
                adapter,
                resolvedTable,
                rawIdCol,
                rawVectorCol,
              );
              if (swapped) {
                resolvedTable = swapped.resolvedTable;
                table = resolvedTable.safeTable;
                idColumn = swapped.idColumn;
                vectorColumn = swapped.vectorColumn;
                rawIdCol = swapped.rawIdCol;
                rawVectorCol = swapped.rawVectorCol;
                if (rawIdCol.toLowerCase() === rawVectorCol.toLowerCase()) {
                  throw new ValidationError(
                    "idColumn and vectorColumn cannot refer to the same column",
                    "INVALID_IDENTIFIER",
                  );
                }
                dims = await validateDimensions(
                  adapter,
                  table,
                  table,
                  rawVectorCol,
                  rawIdCol,
                );
              }
            }
          }
          if (dims.swappedIdAndVecCols === true) {
            const prevIdCol = idColumn;
            const prevRawId = rawIdCol;
            idColumn = vectorColumn;
            rawIdCol = rawVectorCol;
            vectorColumn = prevIdCol;
            rawVectorCol = prevRawId;
            dims = await validateDimensions(
              adapter,
              table,
              table,
              rawVectorCol,
              rawIdCol,
            );
          }
          hasAnyDimsColumn = dims.hasDimsColumn;
          hasDimsColumn = dims.hasDimsColumn && !dims.isDimsGenerated;
          expectedDims = dims.expectedDims;
          idColType = dims.idColType;
        } catch (err: unknown) {
          if (err instanceof ValidationError) {
            throw err;
          }
          // Table lacks dimensions column — skip validation
        }

        if (
          expectedDims !== undefined &&
          input.vector.length !== expectedDims
        ) {
          throw new ValidationError(
            `Dimension mismatch: vector has ${input.vector.length} dimensions but table expects ${expectedDims}`,
            "DIMENSION_MISMATCH"
          );
        }

        const vectorJson = JSON.stringify(input.vector);
        const { bindId, useIntCast } = normalizeVectorStoreId(
          input.id,
          idColType,
        );
        const idValExpr = useIntCast ? "CAST(? AS INTEGER)" : "?";

        let metadataCols = "";
        let metadataVals = "";
        let metadataUpdates = "";
        const quotedMetaCols: string[] = [];
        const metadataParams: unknown[] = [];
        
        const metadataEntries = input.metadata
          ? Object.entries(input.metadata).filter(([, v]) => v !== undefined)
          : [];
        if (metadataEntries.length > 0) {
          const coreCols = new Set([
            ...(hasAnyDimsColumn ? ["dimensions"] : []),
            "rowid",
            "_rowid_",
            "oid",
            rawIdCol.toLowerCase(),
            rawVectorCol.toLowerCase(),
          ]);
          const seenMetaCols = new Set<string>();

          for (const [key, rawVal] of metadataEntries) {
            const quotedKey = await resolveVectorColumn(
              adapter,
              resolvedTable,
              key,
            );
            const rawKey = unquoteIdentifier(quotedKey);
            const lowerKey = rawKey.toLowerCase();

            if (lowerKey === "_version") {
              throw new ValidationError(
                "Cannot manually update _version column in metadata. It is managed automatically by OCC triggers.",
                "INVALID_METADATA",
              );
            }
            if (coreCols.has(lowerKey)) {
              throw new ValidationError(
                `Metadata key '${key}' conflicts with core column`,
                "INVALID_METADATA",
              );
            }
            if (seenMetaCols.has(lowerKey)) {
              throw new ValidationError(
                `Duplicate metadata key '${key}' (case-insensitive conflict)`,
                "INVALID_METADATA",
              );
            }
            seenMetaCols.add(lowerKey);
            quotedMetaCols.push(quotedKey);

            if (typeof rawVal === "number" && !Number.isFinite(rawVal)) {
              throw new ValidationError(
                `Invalid numeric value for metadata key '${key}': must be a finite number`,
                "VALIDATION_ERROR",
              );
            }
            if (rawVal instanceof Date && isNaN(rawVal.getTime())) {
              throw new ValidationError(
                `Invalid date value for metadata key '${key}'`,
                "VALIDATION_ERROR",
              );
            }
            metadataParams.push(normalizeBindValue(rawVal));
          }

          metadataCols = ", " + quotedMetaCols.join(", ");
          metadataVals = ", " + quotedMetaCols.map(() => "?").join(", ");
          metadataUpdates =
            ", " +
            quotedMetaCols
              .map((qCol) => `${qCol} = excluded.${qCol}`)
              .join(", ");
        }

        // Use UPSERT to atomically insert or update, preserving other columns and avoiding race conditions
        const sql = hasDimsColumn
          ? `INSERT INTO ${table} (${idColumn}, ${vectorColumn}, dimensions${metadataCols}) VALUES (${idValExpr}, ?, ?${metadataVals}) ON CONFLICT(${idColumn}) DO UPDATE SET ${vectorColumn} = excluded.${vectorColumn}, dimensions = excluded.dimensions${metadataUpdates}`
          : `INSERT INTO ${table} (${idColumn}, ${vectorColumn}${metadataCols}) VALUES (${idValExpr}, ?${metadataVals}) ON CONFLICT(${idColumn}) DO UPDATE SET ${vectorColumn} = excluded.${vectorColumn}${metadataUpdates}`;
          
        const sqlParams = hasDimsColumn
          ? [bindId, vectorJson, input.vector.length, ...metadataParams]
          : [bindId, vectorJson, ...metadataParams];

        try {
          await adapter.executeWriteQuery(sql, sqlParams);
        } catch (err: unknown) {
          const errMsg = err instanceof Error ? err.message : String(err);
          if (
            errMsg.includes(
              "ON CONFLICT clause does not match any PRIMARY KEY or UNIQUE constraint",
            )
          ) {
            await verifyVectorColumnsExist(adapter, resolvedTable, [
              { rawCol: rawIdCol, allowRowid: true },
              { rawCol: rawVectorCol },
            ]);
            const fallbackMetaSet =
              quotedMetaCols.length > 0
                ? ", " + quotedMetaCols.map((qCol) => `${qCol} = ?`).join(", ")
                : "";
            const updateSql = hasDimsColumn
              ? `UPDATE ${table} SET ${vectorColumn} = ?, dimensions = ?${fallbackMetaSet} WHERE ${idColumn} = ${idValExpr}`
              : `UPDATE ${table} SET ${vectorColumn} = ?${fallbackMetaSet} WHERE ${idColumn} = ${idValExpr}`;
            const updateParams = hasDimsColumn
              ? [vectorJson, input.vector.length, ...metadataParams, bindId]
              : [vectorJson, ...metadataParams, bindId];
            const updateRes = await adapter.executeWriteQuery(
              updateSql,
              updateParams,
            );
            if ((updateRes.rowsAffected ?? 0) === 0) {
              const insertSql = hasDimsColumn
                ? `INSERT INTO ${table} (${idColumn}, ${vectorColumn}, dimensions${metadataCols}) VALUES (${idValExpr}, ?, ?${metadataVals})`
                : `INSERT INTO ${table} (${idColumn}, ${vectorColumn}${metadataCols}) VALUES (${idValExpr}, ?${metadataVals})`;
              await adapter.executeWriteQuery(insertSql, sqlParams);
            }
          } else {
            throw err;
          }
        }

        return {
          success: true,
          id: input.id,
          dimensions: input.vector.length,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Batch store vectors
 */
export function createVectorBatchStoreTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_vector_batch_store",
    description: "Store multiple vectors in a batch operation.",
    group: "vector",
    inputSchema: VectorBatchStoreSchema,
    outputSchema: VectorBatchStoreOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Batch Store Vectors"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorBatchStoreSchema.parse(params);

        // Validate and quote identifiers (supports literal dotted tables and quoted/qualified columns)
        let resolvedTable = await resolveVectorTableTarget(adapter, input.table);
        let table = resolvedTable.safeTable;
        let idColumn = await resolveVectorColumn(
          adapter,
          resolvedTable,
          input.idColumn,
        );
        let vectorColumn = await resolveVectorColumn(
          adapter,
          resolvedTable,
          input.vectorColumn,
        );
        let rawIdCol = unquoteIdentifier(idColumn);
        let rawVectorCol = unquoteIdentifier(vectorColumn);

        if (rawIdCol.toLowerCase() === rawVectorCol.toLowerCase()) {
          throw new ValidationError(
            "idColumn and vectorColumn cannot refer to the same column",
            "INVALID_IDENTIFIER",
          );
        }

        // Validate table and core columns exist before early-returning for empty items
        if (input.items.length === 0) {
          const checkEmptyTarget = async (): Promise<void> => {
            const checkSql = `SELECT 1 FROM ${table} LIMIT 0`;
            await adapter.executeReadQuery(checkSql, []);
            await verifyVectorColumnsExist(adapter, resolvedTable, [
              { rawCol: rawIdCol, allowRowid: true },
              { rawCol: rawVectorCol },
            ]);
          };
          try {
            await checkEmptyTarget();
          } catch (emptyErr: unknown) {
            const emptyDims = await validateDimensions(
              adapter,
              input.table,
              table,
              rawVectorCol,
              rawIdCol,
            );
            if (
              emptyDims.tableExists &&
              !emptyDims.idColExists &&
              emptyDims.vecColExists &&
              emptyDims.hasStandardVectorCol &&
              rawIdCol.toLowerCase() === "id" &&
              rawVectorCol.toLowerCase() !== "vector"
            ) {
              idColumn = vectorColumn;
              rawIdCol = rawVectorCol;
              vectorColumn = quoteSingleIdentifier("vector");
              rawVectorCol = "vector";
              await checkEmptyTarget();
            } else {
              const swapped = await tryResolveSwappedAttachedStoreTarget(
                adapter,
                resolvedTable,
                rawIdCol,
                rawVectorCol,
              );
              if (swapped) {
                resolvedTable = swapped.resolvedTable;
                table = resolvedTable.safeTable;
                idColumn = swapped.idColumn;
                vectorColumn = swapped.vectorColumn;
                rawIdCol = swapped.rawIdCol;
                rawVectorCol = swapped.rawVectorCol;
                if (rawIdCol.toLowerCase() === rawVectorCol.toLowerCase()) {
                  throw new ValidationError(
                    "idColumn and vectorColumn cannot refer to the same column",
                    "INVALID_IDENTIFIER",
                  );
                }
                await checkEmptyTarget();
              } else if (emptyErr instanceof ResourceNotFoundError) {
                throw emptyErr;
              } else {
                throw new ResourceNotFoundError(
                  `Table '${input.table}' does not exist`,
                  "TABLE_NOT_FOUND",
                  { resourceType: "table", resourceName: input.table },
                );
              }
            }
          }
          return {
            success: true,
            stored: 0,
            message: "No items provided",
          };
        }

        // Validate dimensions against table schema
        let hasDimsColumn = false;
        let hasAnyDimsColumn = false;
        let expectedDims: number | undefined;
        let idColType: string | undefined;
        try {
          let dims = await validateDimensions(
            adapter,
            input.table,
            table,
            rawVectorCol,
            rawIdCol,
          );
          if (!dims.tableExists || !dims.vecColExists || !dims.idColExists) {
            if (
              dims.tableExists &&
              !dims.idColExists &&
              dims.vecColExists &&
              dims.hasStandardVectorCol &&
              rawIdCol.toLowerCase() === "id" &&
              rawVectorCol.toLowerCase() !== "vector"
            ) {
              idColumn = vectorColumn;
              rawIdCol = rawVectorCol;
              vectorColumn = quoteSingleIdentifier("vector");
              rawVectorCol = "vector";
              dims = await validateDimensions(
                adapter,
                table,
                table,
                rawVectorCol,
                rawIdCol,
              );
            } else {
              const swapped = await tryResolveSwappedAttachedStoreTarget(
                adapter,
                resolvedTable,
                rawIdCol,
                rawVectorCol,
              );
              if (swapped) {
                resolvedTable = swapped.resolvedTable;
                table = resolvedTable.safeTable;
                idColumn = swapped.idColumn;
                vectorColumn = swapped.vectorColumn;
                rawIdCol = swapped.rawIdCol;
                rawVectorCol = swapped.rawVectorCol;
                if (rawIdCol.toLowerCase() === rawVectorCol.toLowerCase()) {
                  throw new ValidationError(
                    "idColumn and vectorColumn cannot refer to the same column",
                    "INVALID_IDENTIFIER",
                  );
                }
                dims = await validateDimensions(
                  adapter,
                  table,
                  table,
                  rawVectorCol,
                  rawIdCol,
                );
              }
            }
          }
          if (dims.swappedIdAndVecCols === true) {
            const prevIdCol = idColumn;
            const prevRawId = rawIdCol;
            idColumn = vectorColumn;
            rawIdCol = rawVectorCol;
            vectorColumn = prevIdCol;
            rawVectorCol = prevRawId;
            dims = await validateDimensions(
              adapter,
              table,
              table,
              rawVectorCol,
              rawIdCol,
            );
          }
          hasAnyDimsColumn = dims.hasDimsColumn;
          hasDimsColumn = dims.hasDimsColumn && !dims.isDimsGenerated;
          expectedDims = dims.expectedDims;
          idColType = dims.idColType;
        } catch (err: unknown) {
          if (err instanceof ValidationError) {
            throw err;
          }
          // Table lacks dimensions column — skip validation
        }

        if (input.items.length > 0 && expectedDims === undefined) {
          const firstItem = input.items[0];
          if (firstItem) {
            expectedDims = firstItem.vector.length;
          }
        }

        if (expectedDims !== undefined) {
          for (let i = 0; i < input.items.length; i++) {
            const item = input.items[i];
            if (item && item.vector.length !== expectedDims) {
              throw new ValidationError(
                `Dimension mismatch at item[${i}]: vector has ${item.vector.length} dimensions but table expects ${expectedDims}`,
                "DIMENSION_MISMATCH",
              );
            }
          }
        }

        let stored = 0;

        const coreCols = new Set([
          ...(hasAnyDimsColumn ? ["dimensions"] : []),
          "rowid",
          "_rowid_",
          "oid",
          rawIdCol.toLowerCase(),
          rawVectorCol.toLowerCase(),
        ]);

        interface NormalizedBatchGroup {
          quotedCols: string[];
          rows: {
            id: string | number;
            useIntCast: boolean;
            vectorJson: string;
            dims: number;
            metaVals: unknown[];
          }[];
        }

        // Group items by their normalized metadata columns while preserving write order for repeated IDs
        const groups: NormalizedBatchGroup[] = [];
        const groupIndexByKey = new Map<string, number>();
        const lastGroupIndexById = new Map<string, number>();
        const resolvedMetaColCache = new Map<string, string>();
        for (const item of input.items) {
          if (typeof item.id === "number" && !Number.isFinite(item.id)) {
            throw new ValidationError(
              "id must be a finite number",
              "VALIDATION_ERROR",
            );
          }

          const metadataEntries = item.metadata
            ? Object.entries(item.metadata).filter(([, v]) => v !== undefined)
            : [];
          const seenMetaCols = new Set<string>();
          const parsedMeta: {
            lowerKey: string;
            quotedKey: string;
            bindVal: unknown;
          }[] = [];

          for (const [key, rawVal] of metadataEntries) {
            let quotedKey = resolvedMetaColCache.get(key);
            if (quotedKey === undefined) {
              quotedKey = await resolveVectorColumn(
                adapter,
                resolvedTable,
                key,
              );
              resolvedMetaColCache.set(key, quotedKey);
            }
            const rawKey = unquoteIdentifier(quotedKey);
            const lowerKey = rawKey.toLowerCase();

            if (lowerKey === "_version") {
              throw new ValidationError(
                "Cannot manually update _version column in metadata. It is managed automatically by OCC triggers.",
                "INVALID_METADATA",
              );
            }
            if (coreCols.has(lowerKey)) {
              throw new ValidationError(
                `Metadata key '${key}' conflicts with core column`,
                "INVALID_METADATA",
              );
            }
            if (seenMetaCols.has(lowerKey)) {
              throw new ValidationError(
                `Duplicate metadata key '${key}' (case-insensitive conflict)`,
                "INVALID_METADATA",
              );
            }
            seenMetaCols.add(lowerKey);

            if (typeof rawVal === "number" && !Number.isFinite(rawVal)) {
              throw new ValidationError(
                `Invalid numeric value for metadata key '${key}': must be a finite number`,
                "VALIDATION_ERROR",
              );
            }
            if (rawVal instanceof Date && isNaN(rawVal.getTime())) {
              throw new ValidationError(
                `Invalid date value for metadata key '${key}'`,
                "VALIDATION_ERROR",
              );
            }

            parsedMeta.push({
              lowerKey,
              quotedKey,
              bindVal: normalizeBindValue(rawVal),
            });
          }

          parsedMeta.sort((a, b) => a.lowerKey.localeCompare(b.lowerKey));
          const groupKey = JSON.stringify(parsedMeta.map((m) => m.lowerKey));
          const { bindId, useIntCast } = normalizeVectorStoreId(
            item.id,
            idColType,
          );
          const idKey = String(bindId);
          const minGroupIdx = lastGroupIndexById.get(idKey) ?? 0;
          const existingIdx = groupIndexByKey.get(groupKey);
          let targetIdx: number;
          if (existingIdx !== undefined && existingIdx >= minGroupIdx) {
            targetIdx = existingIdx;
          } else {
            targetIdx = groups.length;
            groups.push({
              quotedCols: parsedMeta.map((m) => m.quotedKey),
              rows: [],
            });
            groupIndexByKey.set(groupKey, targetIdx);
          }
          lastGroupIndexById.set(idKey, targetIdx);
          const group = groups[targetIdx];
          if (group) {
            group.rows.push({
              id: bindId,
              useIntCast,
              vectorJson: JSON.stringify(item.vector),
              dims: item.vector.length,
              metaVals: parsedMeta.map((m) => m.bindVal),
            });
          }
        }

        const isTxnSupported = adapter.getCapabilities().transactions;
        let inTxn = false;
        if (isTxnSupported) {
          try {
            await adapter.executeWriteQuery("BEGIN IMMEDIATE;");
            inTxn = true;
          } catch {
            // Already in a transaction, or BEGIN not supported
          }
        }

        try {
          for (const group of groups) {
            const { quotedCols, rows } = group;
            let metadataCols = "";
            let metadataUpdates = "";

            if (quotedCols.length > 0) {
              metadataCols = ", " + quotedCols.join(", ");
              metadataUpdates =
                ", " +
                quotedCols.map((qCol) => `${qCol} = excluded.${qCol}`).join(", ");
            }

            const colsPerRow = (hasDimsColumn ? 3 : 2) + quotedCols.length;
            const maxRowsPerChunk = Math.max(1, Math.floor(900 / colsPerRow));
            const restPlaceholders = Array.from(
              { length: colsPerRow - 1 },
              () => "?",
            ).join(", ");

            for (let offset = 0; offset < rows.length; offset += maxRowsPerChunk) {
              const chunk = rows.slice(offset, offset + maxRowsPerChunk);
              const placeholders = chunk
                .map(
                  (r) =>
                    `(${r.useIntCast ? "CAST(? AS INTEGER)" : "?"}, ${restPlaceholders})`,
                )
                .join(", ");
              const chunkParams: unknown[] = [];

              for (const row of chunk) {
                chunkParams.push(row.id, row.vectorJson);
                if (hasDimsColumn) {
                  chunkParams.push(row.dims);
                }
                chunkParams.push(...row.metaVals);
              }

              const sql = hasDimsColumn
                ? `INSERT INTO ${table} (${idColumn}, ${vectorColumn}, dimensions${metadataCols}) VALUES ${placeholders} ON CONFLICT(${idColumn}) DO UPDATE SET ${vectorColumn} = excluded.${vectorColumn}, dimensions = excluded.dimensions${metadataUpdates}`
                : `INSERT INTO ${table} (${idColumn}, ${vectorColumn}${metadataCols}) VALUES ${placeholders} ON CONFLICT(${idColumn}) DO UPDATE SET ${vectorColumn} = excluded.${vectorColumn}${metadataUpdates}`;

              try {
                await adapter.executeWriteQuery(sql, chunkParams);
              } catch (err: unknown) {
                const errMsg = err instanceof Error ? err.message : String(err);
                if (
                  errMsg.includes(
                    "ON CONFLICT clause does not match any PRIMARY KEY or UNIQUE constraint",
                  )
                ) {
                  await verifyVectorColumnsExist(adapter, resolvedTable, [
                    { rawCol: rawIdCol, allowRowid: true },
                    { rawCol: rawVectorCol },
                  ]);
                  const fallbackMetaSet =
                    quotedCols.length > 0
                      ? ", " + quotedCols.map((qCol) => `${qCol} = ?`).join(", ")
                      : "";
                  const fallbackMetaVals =
                    quotedCols.length > 0
                      ? ", " + quotedCols.map(() => "?").join(", ")
                      : "";

                  for (const row of chunk) {
                    const idExpr = row.useIntCast ? "CAST(? AS INTEGER)" : "?";
                    const updateSql = hasDimsColumn
                      ? `UPDATE ${table} SET ${vectorColumn} = ?, dimensions = ?${fallbackMetaSet} WHERE ${idColumn} = ${idExpr}`
                      : `UPDATE ${table} SET ${vectorColumn} = ?${fallbackMetaSet} WHERE ${idColumn} = ${idExpr}`;
                    const insertSql = hasDimsColumn
                      ? `INSERT INTO ${table} (${idColumn}, ${vectorColumn}, dimensions${metadataCols}) VALUES (${idExpr}, ?, ?${fallbackMetaVals})`
                      : `INSERT INTO ${table} (${idColumn}, ${vectorColumn}${metadataCols}) VALUES (${idExpr}, ?${fallbackMetaVals})`;
                    const updateParams = hasDimsColumn
                      ? [row.vectorJson, row.dims, ...row.metaVals, row.id]
                      : [row.vectorJson, ...row.metaVals, row.id];
                    const updateRes = await adapter.executeWriteQuery(
                      updateSql,
                      updateParams,
                    );
                    if ((updateRes.rowsAffected ?? 0) === 0) {
                      const insertParams = hasDimsColumn
                        ? [row.id, row.vectorJson, row.dims, ...row.metaVals]
                        : [row.id, row.vectorJson, ...row.metaVals];
                      await adapter.executeWriteQuery(insertSql, insertParams);
                    }
                  }
                } else {
                  throw err;
                }
              }
              stored += chunk.length;
            }
          }

          if (inTxn) {
            await adapter.executeWriteQuery("COMMIT;");
          }
        } catch (error: unknown) {
          if (inTxn) {
            try {
              await adapter.executeWriteQuery("ROLLBACK;");
            } catch {
              // Ignore rollback errors
            }
          }
          throw error;
        }

        return {
          success: true,
          stored,
          dimensions: input.items[0]?.vector.length,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Delete vectors by ID
 */
export function createVectorDeleteTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vector_delete",
    description: "Delete vectors by their IDs.",
    group: "vector",
    inputSchema: VectorDeleteSchema,
    outputSchema: VectorDeleteOutputSchema,
    requiredScopes: ["write"],
    annotations: destructive("Delete Vectors"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorDeleteSchema.parse(params);

        // Validate and quote identifiers (supports literal dotted tables and quoted/qualified columns)
        let resolvedTable = await resolveVectorTableTarget(adapter, input.table);
        let table = resolvedTable.safeTable;
        let idColumn = await resolveVectorColumn(
          adapter,
          resolvedTable,
          input.idColumn,
        );
        let rawIdCol = unquoteIdentifier(idColumn);

        const tryResolveAttachedSwap = async (): Promise<boolean> => {
          const swapped = await tryResolveSwappedAttachedStoreTarget(
            adapter,
            resolvedTable,
            rawIdCol,
            "vector",
            false,
          );
          if (!swapped) return false;
          resolvedTable = swapped.resolvedTable;
          table = resolvedTable.safeTable;
          idColumn = swapped.idColumn;
          rawIdCol = swapped.rawIdCol;
          return true;
        };

        const verifyIdColumnExists = async (): Promise<void> => {
          const schemaPrefix = resolvedTable.schema
            ? `${quoteSingleIdentifier(resolvedTable.schema)}.`
            : "";
          const pragma = await adapter.executeReadQuery(
            `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
          );
          if (
            pragma.rows &&
            pragma.rows.length > 0 &&
            pragma.rows[0]?.["name"] !== undefined
          ) {
            const cols = pragma.rows.map((r) => String(r["name"]));
            if (!cols.some((c) => c.toLowerCase() === rawIdCol.toLowerCase())) {
              if (["rowid", "_rowid_", "oid"].includes(rawIdCol.toLowerCase())) {
                try {
                  await adapter.executeReadQuery(
                    `SELECT rowid FROM ${table} LIMIT 0`,
                  );
                  return;
                } catch {
                  throw new ResourceNotFoundError(
                    `Column '${rawIdCol}' not found in table '${resolvedTable.table}'`,
                    "COLUMN_NOT_FOUND",
                    { resourceType: "column", resourceName: rawIdCol },
                  );
                }
              }
              throw new ResourceNotFoundError(
                `Column '${rawIdCol}' not found in table '${resolvedTable.table}'`,
                "COLUMN_NOT_FOUND",
                { resourceType: "column", resourceName: rawIdCol },
              );
            }
          }
        };

        if (input.ids.length === 0) {
          try {
            const checkSql = `SELECT ${idColumn} FROM ${table} LIMIT 0`;
            await adapter.executeReadQuery(checkSql, []);
            await verifyIdColumnExists();
          } catch (error: unknown) {
            if (await tryResolveAttachedSwap()) {
              const checkSql = `SELECT ${idColumn} FROM ${table} LIMIT 0`;
              await adapter.executeReadQuery(checkSql, []);
              await verifyIdColumnExists();
            } else {
              throw error;
            }
          }
          return {
            success: true,
            deleted: 0,
          };
        }

        const buildExpandedDeleteParams = (
          idsList: (string | number)[],
        ): {
          expandedIds: (string | number)[];
          unsafeIntStrings: string[];
          sqlParams: string[];
        } => {
          const expIds: (string | number)[] = [];
          const unsafeInts: string[] = [];
          const seenIds = new Set<string>();
          const seenUnsafeInts = new Set<string>();
          const minInt64 = -9223372036854775808n;
          const maxInt64 = 9223372036854775807n;
          for (const id of idsList) {
            if (typeof id === "number" && !Number.isFinite(id)) {
              throw new ValidationError(
                "ids must contain only finite numbers or strings",
                "VALIDATION_ERROR",
              );
            }
            const key = `${typeof id}:${String(id)}`;
            if (!seenIds.has(key)) {
              seenIds.add(key);
              expIds.push(id);
            }
            if (typeof id === "number") {
              const strId = String(id);
              const strKey = `string:${strId}`;
              if (!seenIds.has(strKey)) {
                seenIds.add(strKey);
                expIds.push(strId);
              }
              if (Number.isInteger(id)) {
                const floatStrId = `${String(id)}.0`;
                const floatKey = `string:${floatStrId}`;
                if (!seenIds.has(floatKey)) {
                  seenIds.add(floatKey);
                  expIds.push(floatStrId);
                }
              }
            } else if (typeof id === "string") {
              const trimmedId = id.trim();
              if (
                trimmedId !== "" &&
                !/^0[xbo]/i.test(trimmedId) &&
                Number.isFinite(Number(trimmedId))
              ) {
                const isIntegerLiteral = /^[+-]?\d+$/.test(trimmedId);
                const numId = Number(trimmedId);
                if (!isIntegerLiteral || Number.isSafeInteger(numId)) {
                  const numKey = `number:${String(numId)}`;
                  if (!seenIds.has(numKey)) {
                    seenIds.add(numKey);
                    expIds.push(numId);
                  }
                  const strId = String(numId);
                  const strKey = `string:${strId}`;
                  if (!seenIds.has(strKey)) {
                    seenIds.add(strKey);
                    expIds.push(strId);
                  }
                  if (Number.isInteger(numId)) {
                    const floatStrId = `${strId}.0`;
                    const floatKey = `string:${floatStrId}`;
                    if (!seenIds.has(floatKey)) {
                      seenIds.add(floatKey);
                      expIds.push(floatStrId);
                    }
                  }
                } else {
                  try {
                    const bigVal = BigInt(trimmedId);
                    if (bigVal >= minInt64 && bigVal <= maxInt64) {
                      const canonicalInt = bigVal.toString();
                      const canonicalKey = `string:${canonicalInt}`;
                      if (!seenIds.has(canonicalKey)) {
                        seenIds.add(canonicalKey);
                        expIds.push(canonicalInt);
                      }
                      if (!seenUnsafeInts.has(canonicalInt)) {
                        seenUnsafeInts.add(canonicalInt);
                        unsafeInts.push(canonicalInt);
                      }
                    }
                  } catch {
                    // Not a valid BigInt
                  }
                }
              }
            }
          }
          return {
            expandedIds: expIds,
            unsafeIntStrings: unsafeInts,
            sqlParams:
              unsafeInts.length > 0
                ? [JSON.stringify(expIds), JSON.stringify(unsafeInts)]
                : [JSON.stringify(expIds)],
          };
        };

        let { expandedIds, unsafeIntStrings, sqlParams } =
          buildExpandedDeleteParams(input.ids);

        const tryResolveLeadingIdColFromIds = async (): Promise<boolean> => {
          if (
            rawIdCol.toLowerCase() !== "id" ||
            input.ids.length < 2 ||
            typeof input.ids[0] !== "string"
          ) {
            return false;
          }
          const candidateColInput = input.ids[0].trim();
          if (candidateColInput === "") return false;
          try {
            const schemaPrefix = resolvedTable.schema
              ? `${quoteSingleIdentifier(resolvedTable.schema)}.`
              : "";
            const pragma = await adapter.executeReadQuery(
              `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
            );
            if (!pragma.rows || pragma.rows.length === 0) return false;
            const cols = pragma.rows
              .map((r) => (typeof r["name"] === "string" ? r["name"] : ""))
              .filter(Boolean);
            const quotedCandidate = await resolveVectorColumn(
              adapter,
              resolvedTable,
              candidateColInput,
            );
            const rawCandidate = unquoteIdentifier(quotedCandidate);
            const rawCandidateLower = rawCandidate.toLowerCase();
            if (
              rawCandidateLower === "id" ||
              rawCandidateLower === "vector" ||
              rawCandidateLower === "dimensions"
            ) {
              return false;
            }
            const colExists =
              cols.some((c) => c.toLowerCase() === rawCandidateLower) ||
              ["rowid", "_rowid_", "oid"].includes(rawCandidateLower);
            if (!colExists) return false;
            idColumn = quotedCandidate;
            rawIdCol = rawCandidate;
            const rebuilt = buildExpandedDeleteParams(input.ids.slice(1));
            expandedIds = rebuilt.expandedIds;
            unsafeIntStrings = rebuilt.unsafeIntStrings;
            sqlParams = rebuilt.sqlParams;
            return true;
          } catch {
            return false;
          }
        };

        // Parameterized to prevent SQL injection, using json_each to bypass variables limit
        const buildDeleteSql = (): string =>
          unsafeIntStrings.length > 0
            ? `DELETE FROM ${table} WHERE ${idColumn} IN (SELECT value FROM json_each(?) UNION ALL SELECT CAST(value AS INTEGER) FROM json_each(?))`
            : `DELETE FROM ${table} WHERE ${idColumn} IN (SELECT value FROM json_each(?))`;
        let result;
        try {
          if (
            expandedIds.some(
              (v) =>
                typeof v === "string" &&
                v.toLowerCase() === rawIdCol.toLowerCase(),
            )
          ) {
            await verifyIdColumnExists();
          }
          result = await adapter.executeWriteQuery(buildDeleteSql(), sqlParams);
        } catch (error: unknown) {
          if ((await tryResolveAttachedSwap()) || (await tryResolveLeadingIdColFromIds())) {
            if (
              expandedIds.some(
                (v) =>
                  typeof v === "string" &&
                  v.toLowerCase() === rawIdCol.toLowerCase(),
              )
            ) {
              await verifyIdColumnExists();
            }
            result = await adapter.executeWriteQuery(buildDeleteSql(), sqlParams);
          } else {
            throw error;
          }
        }
        if (result.rowsAffected === 0) {
          try {
            await verifyIdColumnExists();
            if (await tryResolveLeadingIdColFromIds()) {
              result = await adapter.executeWriteQuery(
                buildDeleteSql(),
                sqlParams,
              );
            }
          } catch (error: unknown) {
            if (
              (await tryResolveAttachedSwap()) ||
              (await tryResolveLeadingIdColFromIds())
            ) {
              await verifyIdColumnExists();
              result = await adapter.executeWriteQuery(
                buildDeleteSql(),
                sqlParams,
              );
              if (result.rowsAffected === 0) {
                await verifyIdColumnExists();
              }
            } else {
              throw error;
            }
          }
        }

        return {
          success: true,
          deleted: result.rowsAffected,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
