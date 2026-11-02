import {
  CreateTableSchema,
  ListTablesSchema,
  DescribeTableSchema,
} from "../../schemas/schema.js";
/**
 * Core Table Management Tools
 *
 * Create, list, describe, and drop tables.
 * Includes SpatiaLite system table/view/index filtering.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import {
  readOnly,
  idempotent,
} from "../../../../utils/annotations.js";
import { validateColumnType, quoteIdentifier, parseTableReference, quoteSingleIdentifier, needsQuoting, unquoteIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import { isArrayBuffer } from "../../../../utils/type-guards.js";
import { rowNumber, rowString } from "../../../../utils/row-accessors.js";
import {
  CreateTableOutputSchema,
  ListTablesOutputSchema,
  DescribeTableOutputSchema,
} from "../../schemas/schema.js";
import { validateQuery } from "../../../query-validation.js";
import { collectVirtualAndShadowTables } from "../introspection/diagnostics/helpers.js";
import { extractVirtualTableModule } from "../virtual/helpers.js";

import {
  isSpatialiteSystemTable,
  isSpatialiteSystemIndex,
  isSpatialiteSystemView,
  resolveExplicitSchema,
  getDatabaseSchemas,
  databaseNotFoundError,
  dottedNameSuggestion,
  isEntirelyQuotedIdentifier,
  stripRedundantColumnQualifier,
} from "./system-filters.js";
import {
  SQLITE_PRAGMA_COLUMN_HIDDEN_VIRTUAL,
  SQLITE_PRAGMA_COLUMN_HIDDEN_STORED,
  SQLITE_PRAGMA_NULLABLE,
  SQLITE_PRAGMA_IS_PK,
} from "../../../../constants/sqlite-pragmas.js";

export {
  isSpatialiteSystemTable,
  isSpatialiteSystemIndex,
  isSpatialiteSystemView,
};

function validateParenthesizedDdlExpression(expr: string, label: string): void {
  if (expr.trim() === "" || expr.includes("\x00")) {
    throw new ValidationError(
      `Invalid ${label}: expression cannot be empty or contain null bytes`,
    );
  }
  let depth = 0;
  let inQuote: string | null = null;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i] ?? "";
    const next = expr[i + 1] ?? "";
    if (inQuote !== null) {
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (next === inQuote) {
          i++;
        } else {
          inQuote = null;
        }
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      inQuote = ch;
    } else if (ch === "-" && next === "-") {
      const nlIdx = expr.indexOf("\n", i + 2);
      if (nlIdx === -1) {
        throw new ValidationError(
          `Invalid ${label}: cannot end with an unterminated SQL line comment`,
        );
      }
      i = nlIdx;
    } else if (ch === "/" && next === "*") {
      const closeIdx = expr.indexOf("*/", i + 2);
      if (closeIdx === -1) {
        throw new ValidationError(
          `Invalid ${label}: contains an unclosed block comment`,
        );
      }
      i = closeIdx + 1;
    } else if (ch === ";") {
      throw new ValidationError(
        "Multiple stacked statements are not allowed.",
        "DB_DANGEROUS_PATTERN",
      );
    } else if (ch === "," && depth === 0) {
      throw new ValidationError(
        `Invalid ${label}: contains an unparenthesized comma outside of function arguments`,
        "DB_DANGEROUS_PATTERN",
      );
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth < 0) {
        throw new ValidationError(
          `Invalid ${label}: contains unbalanced parentheses`,
        );
      }
    }
  }
  if (inQuote !== null || depth !== 0) {
    throw new ValidationError(
      `Invalid ${label}: contains unbalanced parentheses or quotes`,
    );
  }
}

function findMatchingClosingParen(text: string, openIdx: number): number {
  let depth = 0;
  let i = openIdx;
  while (i < text.length) {
    const nextIdx = skipDdlQuotedOrComment(text, i);
    if (nextIdx > i) {
      i = nextIdx;
      continue;
    }
    const ch = text[i];
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
    i++;
  }
  return -1;
}

function unwrapOuterConstraintKeyword(
  expr: string,
  kind: "check" | "generated",
): { expr: string; inferredGeneratedType?: "STORED" | "VIRTUAL" } {
  const trimmed = expr.trim();
  const prefixMatch =
    kind === "check"
      ? /^CHECK\s*\(/i.exec(trimmed)
      : /^(?:(?:GENERATED\s+ALWAYS\s+)?AS\s*)?\(/i.exec(trimmed);
  if (!prefixMatch) {
    return { expr };
  }
  const hasKeywordPrefix = prefixMatch[0].length > 1;
  const openIdx = prefixMatch[0].length - 1;
  const closeIdx = findMatchingClosingParen(trimmed, openIdx);
  if (closeIdx === -1) {
    return { expr };
  }
  const afterClose = trimmed.slice(closeIdx + 1).trim();
  if (afterClose === "" && hasKeywordPrefix) {
    return { expr: trimmed.slice(openIdx + 1, closeIdx).trim() };
  }
  if (kind === "generated" && /^(?:STORED|VIRTUAL)$/i.test(afterClose)) {
    const inferredGeneratedType =
      afterClose.toUpperCase() === "STORED" ? "STORED" : "VIRTUAL";
    return {
      expr: trimmed.slice(openIdx + 1, closeIdx).trim(),
      inferredGeneratedType,
    };
  }
  return { expr };
}

// =============================================================================
// Tool Creators
// =============================================================================

/**
 * Create a new table
 */
export function createCreateTableTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_create_table",
    description:
      "Create a new table in the database with specified columns and constraints. Idempotent if ifNotExists is set to true.",
    group: "schema",
    inputSchema: CreateTableSchema,
    outputSchema: CreateTableOutputSchema,
    requiredScopes: ["write"],
    annotations: idempotent("Create Table"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = CreateTableSchema.parse(
          resolveAliases(params, {
            tableName: "table",
            name: "table",
            tbl: "table",
            database: "schema",
            db: "schema",
            alias: "schema",
            temp: "temporary",
          }),
        );
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      let explicitSchema: string | undefined;
      if (input.schema !== undefined) {
        try {
          try {
            explicitSchema = await resolveExplicitSchema(adapter, input.schema);
          } catch (err: unknown) {
            if (
              err instanceof ResourceNotFoundError &&
              parseTableReference(input.table).schema === undefined
            ) {
              try {
                const swappedSchema = await resolveExplicitSchema(
                  adapter,
                  input.table,
                );
                const originalSchema = input.schema;
                explicitSchema = swappedSchema;
                input = {
                  ...input,
                  schema: swappedSchema,
                  table: originalSchema,
                };
              } catch {
                throw err;
              }
            } else {
              throw err;
            }
          }
          if (input.temporary && explicitSchema.toLowerCase() !== "temp") {
            throw new ValidationError(
              `Conflicting schema definitions: cannot specify temporary: true with schema '${input.schema}'`,
            );
          }
        } catch (err: unknown) {
          return { ...formatHandlerError(err), sql: "" };
        }
      }

      // Validate and resolve table name (including dotted, leading-dot, and schema-qualified names)
      let safeTable: string;
      let parsed: { schema?: string; table: string };
      let rawUnquotedTable: string;
      try {
        rawUnquotedTable = unquoteIdentifier(input.table);
        if (rawUnquotedTable.trim() === "") {
          throw new Error("Identifier cannot be empty or whitespace");
        }
        quoteSingleIdentifier(rawUnquotedTable);
        quoteIdentifier(input.table);

        parsed = parseTableReference(input.table);
        if (parsed.schema?.trim() === "") {
          if (
            parsed.schema === "" &&
            input.table.trim().startsWith(".") &&
            rawUnquotedTable.slice(1).trim() !== "" &&
            (isEntirelyQuotedIdentifier(input.table.trim()) ||
              !/^[.\s]+$/.test(rawUnquotedTable))
          ) {
            parsed = { table: rawUnquotedTable };
          } else {
            throw new Error("Schema or table name cannot be empty");
          }
        } else if (
          parsed.schema !== undefined &&
          !isEntirelyQuotedIdentifier(input.table.trim()) &&
          /^[.\s]+$/.test(parsed.schema)
        ) {
          throw new Error("Schema or table name cannot be empty");
        }
        if (
          parsed.table.trim() === "" ||
          (!isEntirelyQuotedIdentifier(input.table.trim()) &&
            /^[.\s]+$/.test(parsed.table))
        ) {
          throw new Error("Table name cannot be empty or whitespace");
        }
      } catch (err: unknown) {
        const truncatedTable =
          input.table.length > 50
            ? input.table.substring(0, 50) + "..."
            : input.table;
        return {
          ...formatHandlerError(
            new ValidationError(
              `Invalid table name '${truncatedTable}': ${err instanceof Error ? err.message : String(err)}`,
            ),
          ),
          sql: "",
        };
      }

      try {
        if (explicitSchema !== undefined) {
          if (parsed.schema !== undefined) {
            if (parsed.schema.toLowerCase() !== explicitSchema.toLowerCase()) {
              const schemas = await getDatabaseSchemas(adapter);
              if (
                schemas.some(
                  (s) => s.toLowerCase() === parsed.schema?.toLowerCase(),
                )
              ) {
                throw new ValidationError(
                  `Conflicting schema definitions: '${input.schema}' vs '${parsed.schema}'`,
                );
              }
              parsed = { schema: explicitSchema, table: rawUnquotedTable };
            } else {
              parsed = { schema: explicitSchema, table: parsed.table };
            }
          } else {
            parsed = { schema: explicitSchema, table: parsed.table };
          }
        } else if (input.temporary) {
          if (
            parsed.schema !== undefined &&
            parsed.schema.toLowerCase() !== "temp"
          ) {
            const schemas = await getDatabaseSchemas(adapter);
            if (
              schemas.some(
                (s) => s.toLowerCase() === parsed.schema?.toLowerCase(),
              )
            ) {
              throw new ValidationError(
                `Conflicting schema definitions: cannot specify temporary: true with schema '${parsed.schema}'`,
              );
            }
            parsed = { schema: "temp", table: rawUnquotedTable };
          } else {
            parsed = { schema: "temp", table: parsed.table };
          }
        } else if (parsed.schema && parsed.schema.toLowerCase() !== "main") {
          let resolvedToMainLiteral = false;
          try {
            const mainCheck = await adapter.executeQuery(
              "SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE",
              [rawUnquotedTable],
            );
            if ((mainCheck.rows?.length ?? 0) > 0) {
              parsed = { table: rawUnquotedTable };
              resolvedToMainLiteral = true;
            }
          } catch {
            // ignore
          }
          if (!resolvedToMainLiteral && parsed.schema) {
            let knownSchemas: string[];
            try {
              knownSchemas = await getDatabaseSchemas(adapter);
            } catch {
              knownSchemas = ["main", "temp"];
            }
            const matchedDb = knownSchemas.find(
              (n) => n.toLowerCase() === parsed.schema?.toLowerCase(),
            );
            if (matchedDb === undefined) {
              // Unquoted `prefix.name` with an unattached prefix: reject instead of
              // silently creating a main table literally named "prefix.name".
              throw databaseNotFoundError(
                parsed.schema,
                dottedNameSuggestion(parsed.schema, parsed.table),
              );
            }
            parsed = { schema: matchedDb, table: parsed.table };
          }
        }

        if (
          parsed.table.toLowerCase().startsWith("sqlite_") ||
          unquoteIdentifier(parseTableReference(parsed.table).table)
            .trim()
            .toLowerCase()
            .startsWith("sqlite_")
        ) {
          throw new ValidationError(
            `Invalid table name '${input.table}': Table names starting with 'sqlite_' are reserved for internal use`,
          );
        }

        safeTable = parsed.schema
          ? `${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(parsed.table)}`
          : quoteSingleIdentifier(parsed.table);
      } catch (err: unknown) {
        return { ...formatHandlerError(err), sql: "" };
      }

      if (isSpatialiteSystemTable(parsed.table)) {
        return {
          ...formatHandlerError(
            new ValidationError(
              `Cannot create system table '${input.table}'`,
              "SYSTEM_TABLE_PROTECTED",
            ),
          ),
          sql: "",
        };
      }

      // Check if table or view already exists in target schema
      let tableExisted = false;
      const targetSchemaLower = parsed.schema?.toLowerCase() ?? "main";
      const targetMaster =
        targetSchemaLower === "temp"
          ? "sqlite_temp_master"
          : targetSchemaLower === "main"
            ? "sqlite_master"
            : `${quoteSingleIdentifier(parsed.schema ?? "main")}.sqlite_master`;
      try {
        const existsResult = await adapter.executeQuery(
          `SELECT type FROM ${targetMaster} WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE`,
          [parsed.table],
        );
        const existingType = existsResult.rows?.[0]?.["type"];
        if (existingType === "view") {
          return {
            ...formatHandlerError(
              new ResourceNotFoundError(
                `view "${parsed.table}" already exists`,
                "VIEW_ALREADY_EXISTS",
                {
                  suggestion:
                    "View already exists. Use replace: true or drop the existing view first.",
                  resourceType: "view",
                  resourceName: parsed.table,
                },
              ),
            ),
            sql: "",
          };
        }
        if (existingType === "table" && input.ifNotExists) {
          tableExisted = true;
        }
      } catch {
        // If querying sqlite_master fails (e.g. unknown schema), assume it doesn't exist
      }

      // Build column definitions
      let columnDefs: string[];
      const seenColNamesLower = new Set<string>();
      let hasColumnPrimaryKey = false;
      try {
        for (const col of input.columns) {
          const rawColName = unquoteIdentifier(col.name);
          if (rawColName.trim() === "") {
            throw new ValidationError(
              `Invalid column name '${col.name}': column name cannot be empty or whitespace`,
            );
          }
          const lowerColName = rawColName.toLowerCase();
          if (seenColNamesLower.has(lowerColName)) {
            throw new ValidationError(
              `Duplicate column name '${rawColName}'`,
              "DUPLICATE_COLUMN",
            );
          }
          seenColNamesLower.add(lowerColName);
        }

        columnDefs = await Promise.all(input.columns.map(async (col) => {
          const rawColName = unquoteIdentifier(col.name);
          let safeColName: string;
          try {
            safeColName = quoteSingleIdentifier(rawColName);
          } catch (error: unknown) {
            throw new ValidationError(
              `Invalid column name '${col.name}': ${error instanceof Error ? error.message : String(error)}`,
            );
          }

          let safeType: string;
          try {
            safeType = validateColumnType(col.type);
          } catch (error: unknown) {
            throw new ValidationError(
              `Invalid type '${col.type}' for column '${col.name}': ${error instanceof Error ? error.message : String(error)}`,
            );
          }

          const hasInlinePk = /\bPRIMARY\s+KEY\b/i.test(safeType);
          const hasInlineAutoInc = /\bAUTOINCREMENT\b/i.test(safeType);
          const hasInlineUnique = /\bUNIQUE\b/i.test(safeType);
          const hasInlineNotNull = /\bNOT\s+NULL\b/i.test(safeType);
          const baseType = safeType
            .replace(/\b(?:PRIMARY\s+KEY|AUTOINCREMENT|UNIQUE|NOT\s+NULL)\b/gi, " ")
            .trim();

          const isColPk = (col.primaryKey ?? false) || hasInlinePk;
          const isColAutoInc = (col.autoIncrement ?? false) || hasInlineAutoInc;
          if (isColPk) {
            hasColumnPrimaryKey = true;
          }

          if (isColAutoInc) {
            if (input.withoutRowid) {
              throw new ValidationError(
                `AUTOINCREMENT is not allowed on WITHOUT ROWID tables (column '${col.name}')`,
              );
            }
            if (!isColPk) {
              throw new ValidationError(`AUTOINCREMENT requires PRIMARY KEY for column '${col.name}'`);
            }
            if (baseType.toUpperCase() !== "INTEGER") {
              throw new ValidationError(`AUTOINCREMENT requires INTEGER type for column '${col.name}'`);
            }
          }

          if (input.strict && !/^(?:INT|INTEGER|REAL|TEXT|BLOB|ANY)$/i.test(baseType)) {
            throw new ValidationError(
              `Invalid type '${col.type}' for column '${col.name}' in STRICT mode: only INT, INTEGER, REAL, TEXT, BLOB, or ANY are allowed`,
              "INVALID_DATATYPE",
            );
          }

          const parts = [`${safeColName} ${safeType}`];
          if (col.primaryKey && !hasInlinePk) parts.push("PRIMARY KEY");
          if (col.autoIncrement && !hasInlineAutoInc) parts.push("AUTOINCREMENT");
          if (col.unique && !isColPk && !hasInlineUnique) parts.push("UNIQUE");
          if (!col.nullable && !hasInlineNotNull) parts.push("NOT NULL");
          
          if (col.generatedAs && col.defaultValue !== undefined) {
            throw new ValidationError(`Column '${col.name}' cannot have both generatedAs and defaultValue`);
          }
          if (col.generatedType && !col.generatedAs) {
            throw new ValidationError(`Column '${col.name}' cannot have generatedType without generatedAs`);
          }
          
          if (col.generatedAs) {
            const { expr: cleanedGeneratedAs, inferredGeneratedType } =
              unwrapOuterConstraintKeyword(col.generatedAs, "generated");
            if (
              col.generatedType !== undefined &&
              inferredGeneratedType !== undefined &&
              col.generatedType !== inferredGeneratedType
            ) {
              throw new ValidationError(
                `Conflicting generatedType for column '${col.name}': '${col.generatedType}' conflicts with '${inferredGeneratedType}' in generatedAs`,
              );
            }
            validateParenthesizedDdlExpression(
              cleanedGeneratedAs,
              `generatedAs expression for column '${col.name}'`,
            );
            const type =
              (col.generatedType ?? inferredGeneratedType) === "STORED"
                ? "STORED"
                : "VIRTUAL";
            parts.push(`GENERATED ALWAYS AS (${cleanedGeneratedAs}) ${type}`);
          } else if (col.defaultValue !== undefined) {
            let defaultVal: string;
            if (typeof col.defaultValue === "string") {
              if (col.defaultValue.includes("\x00")) {
                throw new ValidationError(
                  `Invalid defaultValue for column '${col.name}': cannot contain null bytes`,
                );
              }
              const trimmedDefault = col.defaultValue.trim();
              // Check if it's a SQL expression (contains function call or keywords)
              const normalized = trimmedDefault.toUpperCase();
              const isSqlExpression =
                normalized === "DATETIME('NOW')" ||
                normalized === "(DATETIME('NOW'))" ||
                /^(CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME|NULL)$/.test(normalized);
              
              if (isSqlExpression) {
                defaultVal = normalized.startsWith("(") ? trimmedDefault : `(${trimmedDefault})`;
              } else if (normalized.startsWith("(") && normalized.endsWith(")")) {
                const unquotedDefault = trimmedDefault.replace(
                  /('(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\/)/g,
                  " ",
                );
                if (/\bSELECT\b/i.test(unquotedDefault)) {
                  throw new ValidationError(
                    `Invalid defaultValue for column '${col.name}': subqueries are not allowed in DEFAULT expressions`,
                  );
                }
                const closeIdx = findMatchingClosingParen(trimmedDefault, 0);
                const candidateExpr =
                  closeIdx === trimmedDefault.length - 1
                    ? trimmedDefault
                    : `(${trimmedDefault})`;
                // If it starts and ends with parentheses, assume it's an expression like (strftime('%s','now'))
                try {
                  validateQuery(`SELECT 1 WHERE ${candidateExpr}`, true);
                  await adapter.executeReadQuery(`EXPLAIN SELECT 1 WHERE ${candidateExpr}`);
                  defaultVal = candidateExpr;
                } catch {
                  // Fallback to literal string if it doesn't validate as an expression
                  defaultVal = `'${col.defaultValue.replace(/'/g, "''")}'`;
                }
              } else {
                // Literal string value - quote it
                defaultVal = `'${col.defaultValue.replace(/'/g, "''")}'`;
              }
            } else if (typeof col.defaultValue === "number") {
              if (!Number.isFinite(col.defaultValue)) {
                throw new ValidationError(
                  `Invalid numeric defaultValue '${String(col.defaultValue)}' for column '${col.name}': value must be a finite number`,
                );
              }
              defaultVal = String(col.defaultValue);
            } else if (typeof col.defaultValue === "bigint") {
              if (
                col.defaultValue < -9223372036854775808n ||
                col.defaultValue > 9223372036854775807n
              ) {
                throw new ValidationError(
                  `Invalid BigInt defaultValue for column '${col.name}': value exceeds 64-bit signed integer range`,
                );
              }
              defaultVal = String(col.defaultValue);
            } else if (typeof col.defaultValue === "boolean") {
              defaultVal = String(col.defaultValue);
            } else if (col.defaultValue === null) {
              defaultVal = "NULL";
            } else if (ArrayBuffer.isView(col.defaultValue)) {
              // Covers Node.js Buffers, TypedArrays and DataViews (realm-independent)
              const view = col.defaultValue;
              const hex = Buffer.from(view.buffer, view.byteOffset, view.byteLength)
                .toString("hex")
                .toUpperCase();
              defaultVal = `X'${hex}'`;
            } else if (isArrayBuffer(col.defaultValue)) {
              const hex = Buffer.from(col.defaultValue).toString("hex").toUpperCase();
              defaultVal = `X'${hex}'`;
            } else if (
              col.defaultValue instanceof Date ||
              Object.prototype.toString.call(col.defaultValue) === "[object Date]"
            ) {
              const time = Date.prototype.getTime.call(col.defaultValue);
              if (isNaN(time)) {
                throw new ValidationError(
                  `Invalid Date provided for defaultValue of column '${col.name}'`,
                );
              }
              defaultVal = `'${new Date(time).toISOString()}'`;
            } else {
              let toSerialize: unknown = col.defaultValue;
              if (
                col.defaultValue instanceof Set ||
                Object.prototype.toString.call(col.defaultValue) ===
                  "[object Set]"
              ) {
                toSerialize = Array.from(col.defaultValue as Iterable<unknown>);
              } else if (
                col.defaultValue instanceof Map ||
                Object.prototype.toString.call(col.defaultValue) ===
                  "[object Map]"
              ) {
                toSerialize = Object.fromEntries(
                  col.defaultValue as Iterable<readonly [PropertyKey, unknown]>,
                );
              }
              const jsonStr = JSON.stringify(toSerialize) as string | undefined;
              if (jsonStr === undefined || jsonStr.includes("\x00")) {
                throw new ValidationError(
                  `Invalid defaultValue for column '${col.name}': cannot serialize value or contains null bytes`,
                );
              }
              defaultVal = `'${jsonStr.replace(/'/g, "''")}'`;
            }
            parts.push(`DEFAULT ${defaultVal}`);
          }
          if (col.check !== undefined) {
            const { expr: cleanedColCheck } = unwrapOuterConstraintKeyword(
              col.check,
              "check",
            );
            validateParenthesizedDdlExpression(
              cleanedColCheck,
              `CHECK constraint for column '${col.name}'`,
            );
            parts.push(`CHECK (${cleanedColCheck})`);
          }
          return parts.join(" ");
        }));
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      // Build table-level constraints
      const tableConstraints: string[] = [];
      try {
        const hasTablePrimaryKey =
          input.primaryKey !== undefined && input.primaryKey.length > 0;
        if (input.withoutRowid && !hasColumnPrimaryKey && !hasTablePrimaryKey) {
          throw new ValidationError(
            `A PRIMARY KEY is required for WITHOUT ROWID table '${parsed.table}'`,
            "MISSING_PRIMARY_KEY",
          );
        }

        if (input.foreignKeys && input.foreignKeys.length > 0) {
          const effectiveTableSchema = (parsed.schema ?? "main").toLowerCase();
          for (const fk of input.foreignKeys) {
            let rawFkCol = unquoteIdentifier(fk.column);
            if (rawFkCol.trim() === "") {
              throw new ValidationError("Foreign key column name cannot be empty or whitespace");
            }
            if (!seenColNamesLower.has(rawFkCol.toLowerCase())) {
              const strippedFkCol = stripRedundantColumnQualifier(
                fk.column,
                seenColNamesLower,
                parsed.table,
                parsed.schema,
              );
              if (strippedFkCol !== undefined) {
                rawFkCol = strippedFkCol;
              } else {
                throw new ValidationError(
                  `Foreign key column '${rawFkCol}' does not exist in table column definitions`,
                );
              }
            }
            const safeColumn = quoteSingleIdentifier(rawFkCol);

            const trimmedTargetTable = fk.targetTable.trim();
            const parsedTarget = parseTableReference(trimmedTargetTable);
            let rawTargetTable: string;
            if (
              !isEntirelyQuotedIdentifier(trimmedTargetTable) &&
              parsedTarget.schema !== undefined &&
              parsedTarget.schema.trim() !== ""
            ) {
              const targetSchemaRaw = unquoteIdentifier(parsedTarget.schema.trim());
              const targetSchemaLower = targetSchemaRaw.toLowerCase();
              if (targetSchemaLower === effectiveTableSchema) {
                rawTargetTable = unquoteIdentifier(parsedTarget.table);
              } else {
                const knownSchemas = await getDatabaseSchemas(adapter);
                if (knownSchemas.some((s) => s.toLowerCase() === targetSchemaLower)) {
                  throw new ValidationError(
                    `Cross-schema foreign keys are not supported in SQLite: table in schema '${parsed.schema ?? "main"}' cannot reference '${fk.targetTable}' in schema '${targetSchemaRaw}'`,
                  );
                }
                rawTargetTable = unquoteIdentifier(fk.targetTable);
              }
            } else {
              rawTargetTable = unquoteIdentifier(fk.targetTable);
            }
            if (rawTargetTable.trim() === "") {
              throw new ValidationError("Foreign key targetTable cannot be empty or whitespace");
            }
            const safeTargetTable = quoteSingleIdentifier(rawTargetTable);

            let fkStr = `FOREIGN KEY (${safeColumn}) REFERENCES ${safeTargetTable}`;
            if (fk.targetColumn) {
              let rawTargetCol = unquoteIdentifier(fk.targetColumn);
              if (!isEntirelyQuotedIdentifier(fk.targetColumn.trim())) {
                const strippedTargetCol = stripRedundantColumnQualifier(
                  fk.targetColumn,
                  new Set(),
                  rawTargetTable,
                  parsed.schema,
                );
                if (strippedTargetCol !== undefined) {
                  rawTargetCol = strippedTargetCol;
                }
              }
              if (rawTargetCol.trim() === "") {
                throw new ValidationError("Foreign key targetColumn cannot be empty or whitespace");
              }
              const safeTargetColumn = quoteSingleIdentifier(rawTargetCol);
              fkStr += `(${safeTargetColumn})`;
            }
            if (fk.onDelete) fkStr += ` ON DELETE ${fk.onDelete}`;
            if (fk.onUpdate) fkStr += ` ON UPDATE ${fk.onUpdate}`;
            tableConstraints.push(fkStr);
          }
        }

        if (input.primaryKey && input.primaryKey.length > 0) {
          const seenPkColsLower = new Set<string>();
          const pkCols = input.primaryKey
            .map((col) => {
              let rawPkCol = unquoteIdentifier(col);
              if (rawPkCol.trim() === "") {
                throw new ValidationError("Primary key column name cannot be empty or whitespace");
              }
              if (!seenColNamesLower.has(rawPkCol.toLowerCase())) {
                const strippedPkCol = stripRedundantColumnQualifier(
                  col,
                  seenColNamesLower,
                  parsed.table,
                  parsed.schema,
                );
                if (strippedPkCol !== undefined) {
                  rawPkCol = strippedPkCol;
                }
              }
              const lowerPkCol = rawPkCol.toLowerCase();
              if (!seenColNamesLower.has(lowerPkCol)) {
                throw new ResourceNotFoundError(
                  `Column '${rawPkCol}' not found`,
                  "COLUMN_NOT_FOUND",
                  {
                    suggestion:
                      "Primary key column must be defined in the table columns array.",
                    resourceType: "column",
                    resourceName: rawPkCol,
                  },
                );
              }
              if (seenPkColsLower.has(lowerPkCol)) {
                throw new ValidationError(
                  `Duplicate column '${rawPkCol}' in table PRIMARY KEY constraint`,
                  "DUPLICATE_COLUMN",
                );
              }
              seenPkColsLower.add(lowerPkCol);
              return quoteSingleIdentifier(rawPkCol);
            })
            .join(", ");
          tableConstraints.push(`PRIMARY KEY (${pkCols})`);
        }

        if (input.checkConstraints && input.checkConstraints.length > 0) {
          for (const chk of input.checkConstraints) {
            const { expr: cleanedChk } = unwrapOuterConstraintKeyword(
              chk,
              "check",
            );
            validateParenthesizedDdlExpression(cleanedChk, "table CHECK constraint");
            tableConstraints.push(`CHECK (${cleanedChk})`);
          }
        }
      } catch (error: unknown) {
        return {
          ...formatHandlerError(
            error instanceof ValidationError ||
              error instanceof ResourceNotFoundError
              ? error
              : new ValidationError(error instanceof Error ? error.message : String(error)),
          ),
          sql: "",
        };
      }

      const allDefs = [...columnDefs, ...tableConstraints];
      const ifNotExists = input.ifNotExists ? "IF NOT EXISTS " : "";
      
      const tableOptions: string[] = [];
      if (input.withoutRowid) tableOptions.push("WITHOUT ROWID");
      if (input.strict) tableOptions.push("STRICT");
      const optionsSuffix = tableOptions.length > 0 ? ` ${tableOptions.join(", ")}` : "";

      const sql = `CREATE TABLE ${ifNotExists}${safeTable} (\n  ${allDefs.join(",\n  ")}\n)${optionsSuffix}`;

      try {
        await adapter.executeQuery(sql);

        return {
          success: true,
          message: tableExisted
            ? `Table '${input.table}' already exists (no changes made)`
            : `Table '${input.table}' created successfully`,
          sql,
        };
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql };
      }
    },
  };
}

/**
 * List all tables in the database
 */
export function createListTablesTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_list_tables",
    description:
      "List all tables and views in the database with their column counts.",
    group: "schema",
    inputSchema: ListTablesSchema,
    outputSchema: ListTablesOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("List Tables"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = ListTablesSchema.parse(
          resolveAliases(params, {
            pattern: "search",
            filter: "search",
            like: "search",
            query: "search",
            name: "search",
            table: "search",
            tableName: "search",
            tbl: "search",
            excludeSystem: "excludeSystemTables",
            database: "schema",
            db: "schema",
            alias: "schema",
          }),
        );
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          count: 0,
          tables: [],
        };
      }

      if (input.search?.includes("\x00")) {
        return {
          ...formatHandlerError(
            new ValidationError(
              "Invalid search pattern: cannot contain null bytes",
            ),
          ),
          count: 0,
          tables: [],
        };
      }

      let explicitSchema: string | undefined;
      let effectiveSearch = input.search;
      if (input.schema !== undefined) {
        try {
          explicitSchema = await resolveExplicitSchema(adapter, input.schema);
        } catch (error: unknown) {
          if (
            error instanceof ResourceNotFoundError &&
            effectiveSearch !== undefined
          ) {
            try {
              const swappedSchema = await resolveExplicitSchema(
                adapter,
                effectiveSearch,
              );
              explicitSchema = swappedSchema;
              effectiveSearch = input.schema;
            } catch {
              return {
                ...formatHandlerError(error),
                count: 0,
                tables: [],
              };
            }
          } else {
            return {
              ...formatHandlerError(error),
              count: 0,
              tables: [],
            };
          }
        }
      }

      if (
        explicitSchema === undefined &&
        effectiveSearch !== undefined &&
        !isEntirelyQuotedIdentifier(effectiveSearch.trim())
      ) {
        const trimmedSearch = effectiveSearch.trim();
        const parsedSearch = parseTableReference(trimmedSearch);
        if (
          parsedSearch.schema !== undefined &&
          parsedSearch.schema.trim() !== "" &&
          parsedSearch.table.trim() !== ""
        ) {
          try {
            const knownSchemas = await getDatabaseSchemas(adapter);
            const matchedSchema = knownSchemas.find(
              (s) =>
                s.toLowerCase() ===
                unquoteIdentifier(parsedSearch.schema ?? "").trim().toLowerCase(),
            );
            if (matchedSchema !== undefined) {
              const mainLiteralCheck = await adapter.executeReadQuery(
                "SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE",
                [unquoteIdentifier(trimmedSearch)],
              );
              if ((mainLiteralCheck.rows?.length ?? 0) === 0) {
                explicitSchema = matchedSchema;
                effectiveSearch = parsedSearch.table;
              }
            }
          } catch {
            // ignore and treat as regular search
          }
        } else if (
          !trimmedSearch.includes("%") &&
          !trimmedSearch.includes("*")
        ) {
          try {
            const knownSchemas = await getDatabaseSchemas(adapter);
            const candidateSchema = unquoteIdentifier(trimmedSearch).trim();
            const matchedSchema = knownSchemas.find(
              (s) => s.toLowerCase() === candidateSchema.toLowerCase(),
            );
            if (matchedSchema !== undefined) {
              const mainTables = await adapter.listTables();
              const lowerTerm = candidateSchema.toLowerCase();
              const hasMatchingTable = mainTables.some((t) =>
                t.name.toLowerCase().includes(lowerTerm),
              );
              if (!hasMatchingTable) {
                explicitSchema = matchedSchema;
                effectiveSearch = undefined;
              }
            }
          } catch {
            // ignore
          }
        }
      }

      let tables: {
        name: string;
        type: "table" | "view" | "materialized_view";
        rowCount?: number | undefined;
        columns?: { name: string; type: string }[] | undefined;
      }[];

      if (
        explicitSchema !== undefined &&
        explicitSchema.toLowerCase() !== "main"
      ) {
        const masterTable =
          explicitSchema.toLowerCase() === "temp"
            ? "sqlite_temp_master"
            : `${quoteSingleIdentifier(explicitSchema)}.sqlite_master`;
        const rawRes = await adapter.executeQuery(
          `SELECT name, type, sql FROM ${masterTable} WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`,
        );
        const rawRows = rawRes.rows ?? [];
        const ftsTables = new Set<string>();
        for (const r of rawRows) {
          const rName = rowString(r, "name");
          const rSql = rowString(r, "sql");
          const strippedSql = rSql.replace(
            /^(?:\s*(?:--[^\r\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/))*\s*/,
            "",
          );
          if (
            /^CREATE\s+VIRTUAL\s+TABLE\b/i.test(strippedSql) &&
            extractVirtualTableModule(rSql).toLowerCase() === "fts5"
          ) {
            ftsTables.add(rName);
          }
        }
        const scopedTables: {
          name: string;
          type: "table" | "view";
          columns: { name: string; type: string }[];
        }[] = [];
        for (const r of rawRows) {
          const rName = rowString(r, "name");
          const rType = r["type"] === "view" ? "view" : "table";
          let isShadow = false;
          for (const suffix of [
            "_data",
            "_idx",
            "_content",
            "_docsize",
            "_config",
          ]) {
            if (
              rName.endsWith(suffix) &&
              ftsTables.has(rName.slice(0, -suffix.length))
            ) {
              isShadow = true;
              break;
            }
          }
          if (ftsTables.has(rName) || isShadow) continue;
          const cols: { name: string; type: string }[] = [];
          try {
            const xinfo = await adapter.executeQuery(
              `PRAGMA ${quoteSingleIdentifier(explicitSchema)}.table_xinfo(${quoteSingleIdentifier(rName)})`,
            );
            for (const cRow of xinfo.rows ?? []) {
              if (rowNumber(cRow, "hidden") === 1) continue;
              cols.push({
                name: rowString(cRow, "name"),
                type: rowString(cRow, "type", "UNKNOWN"),
              });
            }
          } catch {
            // ignore broken view/virtual table column lookup
          }
          scopedTables.push({ name: rName, type: rType, columns: cols });
        }
        tables = scopedTables;
      } else {
        tables = await adapter.listTables();
      }

      // Filter out SpatiaLite system tables/views, internal db-mcp tables, and actual virtual table shadow tables
      if (input.excludeSystemTables) {
        const schemaPrefix =
          explicitSchema !== undefined &&
          explicitSchema.toLowerCase() !== "main"
            ? `${quoteSingleIdentifier(explicitSchema)}.`
            : "";
        const { shadowTables } = await collectVirtualAndShadowTables(
          adapter,
          schemaPrefix,
        );
        tables = tables.filter((t) => {
          if (
            isSpatialiteSystemTable(t.name) ||
            isSpatialiteSystemView(t.name) ||
            t.name.startsWith("_mcp_") ||
            shadowTables.has(t.name)
          ) {
            return false;
          }
          return true;
        });
      }
      
      if (
        explicitSchema !== undefined &&
        effectiveSearch !== undefined &&
        !isEntirelyQuotedIdentifier(effectiveSearch.trim())
      ) {
        const parsedSearch = parseTableReference(effectiveSearch.trim());
        const searchSchemaLower = unquoteIdentifier(parsedSearch.schema ?? "")
          .trim()
          .toLowerCase();
        if (
          searchSchemaLower !== "" &&
          parsedSearch.table.trim() !== "" &&
          searchSchemaLower === explicitSchema.toLowerCase() &&
          !tables.some((t) =>
            t.name.toLowerCase().startsWith(`${searchSchemaLower}.`),
          )
        ) {
          effectiveSearch = parsedSearch.table;
        }
      }

      if (effectiveSearch) {
        const term = effectiveSearch.toLowerCase();
        const rawUnquoted = unquoteIdentifier(effectiveSearch);
        const unquotedTerm = rawUnquoted.toLowerCase();
        if (effectiveSearch.includes("%") || effectiveSearch.includes("*")) {
          const regexStr =
            "^" +
            effectiveSearch
              .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
              .replace(/[%*]/g, "[\\s\\S]*")
              .replace(/_/g, "[\\s\\S]") +
            "$";
          const regex = new RegExp(regexStr, "i");
          const unquotedRegex =
            rawUnquoted !== effectiveSearch
              ? new RegExp(
                  "^" +
                    rawUnquoted
                      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
                      .replace(/[%*]/g, "[\\s\\S]*")
                      .replace(/_/g, "[\\s\\S]") +
                    "$",
                  "i",
                )
              : null;
          tables = tables.filter((t) => {
            const quotedName = needsQuoting(t.name) ? quoteSingleIdentifier(t.name) : t.name;
            return (
              regex.test(t.name) ||
              regex.test(quotedName) ||
              (unquotedRegex !== null &&
                (unquotedRegex.test(t.name) || unquotedRegex.test(quotedName))) ||
              t.name.toLowerCase().includes(term) ||
              quotedName.toLowerCase().includes(term)
            );
          });
        } else {
          const underscoreRegex = effectiveSearch.includes("_")
            ? new RegExp(
                "^" +
                  effectiveSearch
                    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
                    .replace(/_/g, "[\\s\\S]") +
                  "$",
                "i",
              )
            : null;
          const unquotedUnderscoreRegex =
            rawUnquoted !== effectiveSearch && rawUnquoted.includes("_")
              ? new RegExp(
                  "^" +
                    rawUnquoted
                      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
                      .replace(/_/g, "[\\s\\S]") +
                    "$",
                  "i",
                )
              : null;
          tables = tables.filter((t) => {
            const quotedName = needsQuoting(t.name) ? quoteSingleIdentifier(t.name) : t.name;
            const lowerName = t.name.toLowerCase();
            const lowerQuoted = quotedName.toLowerCase();
            return (
              lowerName.includes(term) ||
              lowerQuoted.includes(term) ||
              (unquotedTerm !== "" && lowerName.includes(unquotedTerm)) ||
              (underscoreRegex !== null &&
                (underscoreRegex.test(t.name) ||
                  underscoreRegex.test(quotedName))) ||
              (unquotedUnderscoreRegex !== null &&
                (unquotedUnderscoreRegex.test(t.name) ||
                  unquotedUnderscoreRegex.test(quotedName)))
            );
          });
        }
      }
      
      const totalCount = tables.length;
      
      if (input.limit !== undefined || input.offset !== undefined) {
        const offset = input.offset ?? 0;
        const limit = input.limit ?? 100;
        tables = tables.slice(offset, offset + limit);
      }

      return {
        success: true,
        count: totalCount,
        tables: tables.map((t) => ({
          name: needsQuoting(t.name) ? quoteSingleIdentifier(t.name) : t.name,
          type: t.type,
          rowCount: t.rowCount,
          columnCount: t.columns?.length ?? 0,
        })),
      };
    },
  };
}

function skipDdlQuotedOrComment(ddl: string, idx: number): number {
  const ch = ddl[idx];
  const next = ddl[idx + 1] ?? "";
  if (ch === "'" || ch === '"' || ch === "`") {
    let i = idx + 1;
    while (i < ddl.length) {
      if (ddl[i] === ch) {
        if (ddl[i + 1] === ch) {
          i += 2;
          continue;
        }
        return i + 1;
      }
      i++;
    }
    return i;
  }
  if (ch === "[") {
    let i = idx + 1;
    while (i < ddl.length) {
      if (ddl[i] === "]") {
        if (ddl[i + 1] === "]") {
          i += 2;
          continue;
        }
        return i + 1;
      }
      i++;
    }
    return i;
  }
  if (ch === "-" && next === "-") {
    let i = idx + 2;
    while (i < ddl.length && ddl[i] !== "\n" && ddl[i] !== "\r") i++;
    return i;
  }
  if (ch === "/" && next === "*") {
    let i = idx + 2;
    while (i < ddl.length && !(ddl[i] === "*" && ddl[i + 1] === "/")) i++;
    return Math.min(ddl.length, i + 2);
  }
  return idx;
}

/**
 * Extract generated column expression from SQLite table DDL.
 * Supports:
 * - Both `GENERATED ALWAYS AS (...)` and shorthand `AS (...)`
 * - Parameterized types with commas like `DECIMAL(10, 2)` or untyped columns
 * - Column names quoted with quotes, backticks, brackets, or unquoted (including Unicode)
 * - Arbitrary parenthesis nesting before `AS (...)` and quoted string literals
 */
export function extractGeneratedExpression(
  ddl: string,
  colName: string,
): string | undefined {
  if (!ddl || !colName) return undefined;

  let i = 0;
  let bodyStart = -1;
  while (i < ddl.length) {
    const nextIdx = skipDdlQuotedOrComment(ddl, i);
    if (nextIdx > i) {
      i = nextIdx;
      continue;
    }
    if (ddl[i] === "(") {
      bodyStart = i + 1;
      break;
    }
    i++;
  }
  if (bodyStart === -1) return undefined;

  const items: string[] = [];
  let depth = 1;
  let itemStart = bodyStart;
  i = bodyStart;
  while (i < ddl.length && depth > 0) {
    const nextIdx = skipDdlQuotedOrComment(ddl, i);
    if (nextIdx > i) {
      i = nextIdx;
      continue;
    }
    const ch = ddl[i];
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) {
        items.push(ddl.slice(itemStart, i));
        break;
      }
    } else if (ch === "," && depth === 1) {
      items.push(ddl.slice(itemStart, i));
      itemStart = i + 1;
    }
    i++;
  }

  for (const item of items) {
    let pos = 0;
    while (pos < item.length) {
      if (/\s/.test(item[pos] ?? "")) {
        pos++;
        continue;
      }
      if (
        (item[pos] === "-" && item[pos + 1] === "-") ||
        (item[pos] === "/" && item[pos + 1] === "*")
      ) {
        pos = skipDdlQuotedOrComment(item, pos);
        continue;
      }
      break;
    }
    if (pos >= item.length) continue;

    let ident: string;
    const firstCh = item[pos];
    if (
      firstCh === '"' ||
      firstCh === "'" ||
      firstCh === "`" ||
      firstCh === "["
    ) {
      const endToken = skipDdlQuotedOrComment(item, pos);
      ident = unquoteIdentifier(item.slice(pos, endToken));
      pos = endToken;
    } else {
      const startToken = pos;
      while (pos < item.length && !/[\s,()"'`[\]]/.test(item[pos] ?? "")) {
        if (
          (item[pos] === "-" && item[pos + 1] === "-") ||
          (item[pos] === "/" && item[pos + 1] === "*")
        ) {
          break;
        }
        pos++;
      }
      ident = item.slice(startToken, pos);
    }

    if (ident.toLowerCase() !== colName.toLowerCase()) continue;

    let colDepth = 0;
    while (pos < item.length) {
      const nextIdx = skipDdlQuotedOrComment(item, pos);
      if (nextIdx > pos) {
        pos = nextIdx;
        continue;
      }
      const ch = item[pos];
      if (ch === "(") {
        colDepth++;
        pos++;
        continue;
      }
      if (ch === ")") {
        colDepth = Math.max(0, colDepth - 1);
        pos++;
        continue;
      }
      if (colDepth === 0) {
        const prevCh = pos > 0 ? (item[pos - 1] ?? "") : " ";
        if (/[\s)/"'`\]]/.test(prevCh) && /^AS(?=[\s(]|--|\/\*)/i.test(item.slice(pos))) {
          let lookahead = pos + 2;
          while (lookahead < item.length) {
            if (/\s/.test(item[lookahead] ?? "")) {
              lookahead++;
              continue;
            }
            if (
              (item[lookahead] === "-" && item[lookahead + 1] === "-") ||
              (item[lookahead] === "/" && item[lookahead + 1] === "*")
            ) {
              lookahead = skipDdlQuotedOrComment(item, lookahead);
              continue;
            }
            break;
          }
          if (item[lookahead] === "(") {
            const exprStart = lookahead + 1;
            let exprDepth = 1;
            let k = exprStart;
            while (k < item.length && exprDepth > 0) {
              const nextK = skipDdlQuotedOrComment(item, k);
              if (nextK > k) {
                k = nextK;
                continue;
              }
              if (item[k] === "(") exprDepth++;
              else if (item[k] === ")") {
                exprDepth--;
                if (exprDepth === 0) {
                  return item.slice(exprStart, k).trim();
                }
              }
              k++;
            }
          }
        }
      }
      pos++;
    }
  }

  return undefined;
}

/**
 * Describe a table's structure
 */
export function createDescribeTableTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_describe_table",
    description:
      "Get detailed schema information for a table including columns, types, and constraints.",
    group: "schema",
    inputSchema: DescribeTableSchema,
    outputSchema: DescribeTableOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Describe Table"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = DescribeTableSchema.parse(
          resolveAliases(params, {
            tableName: "table",
            name: "table",
            tbl: "table",
            database: "schema",
            db: "schema",
            alias: "schema",
          }),
        );
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          table: "",
          columns: [],
        };
      }

      let parsed: { schema?: string; table: string };
      let rawUnquotedTable: string;
      try {
        rawUnquotedTable = unquoteIdentifier(input.table);
        if (rawUnquotedTable.trim() === "") {
          throw new Error("Identifier cannot be empty or whitespace");
        }
        quoteSingleIdentifier(rawUnquotedTable);
        quoteIdentifier(input.table);

        parsed = parseTableReference(input.table);
        if (parsed.schema?.trim() === "") {
          if (
            parsed.schema === "" &&
            input.table.trim().startsWith(".") &&
            rawUnquotedTable.slice(1).trim() !== "" &&
            (isEntirelyQuotedIdentifier(input.table.trim()) ||
              !/^[.\s]+$/.test(rawUnquotedTable))
          ) {
            parsed = { table: rawUnquotedTable };
          } else {
            throw new Error("Schema or table name cannot be empty");
          }
        } else if (
          parsed.schema !== undefined &&
          !isEntirelyQuotedIdentifier(input.table.trim()) &&
          /^[.\s]+$/.test(parsed.schema)
        ) {
          throw new Error("Schema or table name cannot be empty");
        } else if (
          parsed.table.trim() === "" ||
          (!isEntirelyQuotedIdentifier(input.table.trim()) &&
            /^[.\s]+$/.test(parsed.table))
        ) {
          throw new Error("Table name cannot be empty or whitespace");
        }
      } catch (err: unknown) {
        return {
          ...formatHandlerError(
            new ValidationError(
              `Invalid table name: ${err instanceof Error ? err.message : String(err)}`
            )
          ),
          table: input.table.substring(0, 50) + (input.table.length > 50 ? "..." : ""),
          columns: [],
        };
      }

      try {
        const checkTableOrViewInSchema = async (
          schemaName: string,
          tblName: string,
        ): Promise<boolean> => {
          const master =
            schemaName.toLowerCase() === "temp"
              ? "sqlite_temp_master"
              : schemaName.toLowerCase() === "main"
                ? "sqlite_master"
                : `${quoteSingleIdentifier(schemaName)}.sqlite_master`;
          try {
            const res = await adapter.executeReadQuery(
              `SELECT 1 FROM ${master} WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
              [tblName],
            );
            return (res.rows?.length ?? 0) > 0;
          } catch {
            return false;
          }
        };

        let targetTableRef = input.table;

        if (input.schema !== undefined) {
          let schemaArg = input.schema;
          try {
            const schemas = await getDatabaseSchemas(adapter);
            const rawSchemaInput = unquoteIdentifier(schemaArg.trim()).trim();
            const isSchemaValid = schemas.some(
              (s) => s.toLowerCase() === rawSchemaInput.toLowerCase(),
            );
            if (!isSchemaValid && parsed.schema === undefined && rawSchemaInput !== "") {
              const tableAsSchema = schemas.find(
                (s) => s.toLowerCase() === rawUnquotedTable.trim().toLowerCase(),
              );
              if (
                tableAsSchema !== undefined &&
                ((await checkTableOrViewInSchema(tableAsSchema, rawSchemaInput)) ||
                  (!(await checkTableOrViewInSchema("main", rawUnquotedTable)) &&
                    !(await checkTableOrViewInSchema("temp", rawUnquotedTable))))
              ) {
                const swappedTable = schemaArg;
                schemaArg = tableAsSchema;
                input = {
                  ...input,
                  table: swappedTable,
                  schema: tableAsSchema,
                };
                rawUnquotedTable = unquoteIdentifier(swappedTable);
                quoteSingleIdentifier(rawUnquotedTable);
                quoteIdentifier(swappedTable);
                parsed = parseTableReference(swappedTable);
                if (
                  parsed.schema === "" &&
                  swappedTable.trim().startsWith(".") &&
                  rawUnquotedTable.slice(1).trim() !== ""
                ) {
                  parsed = { table: rawUnquotedTable };
                }
              }
            }
          } catch {
            // Fall through to resolveExplicitSchema validation
          }
          const explicitSchema = await resolveExplicitSchema(
            adapter,
            schemaArg,
          );
          if (parsed.schema !== undefined) {
            if (parsed.schema.toLowerCase() !== explicitSchema.toLowerCase()) {
              const literalExists = await checkTableOrViewInSchema(
                explicitSchema,
                rawUnquotedTable,
              );
              if (!literalExists) {
                const schemas = await getDatabaseSchemas(adapter);
                if (
                  schemas.some(
                    (s) => s.toLowerCase() === parsed.schema?.toLowerCase(),
                  )
                ) {
                  throw new ValidationError(
                    `Conflicting schema definitions: '${schemaArg}' vs '${parsed.schema}'`,
                  );
                }
              }
              parsed = { schema: explicitSchema, table: rawUnquotedTable };
            } else {
              const existsInSchema = await checkTableOrViewInSchema(
                explicitSchema,
                parsed.table,
              );
              if (
                !existsInSchema &&
                (await checkTableOrViewInSchema(
                  explicitSchema,
                  rawUnquotedTable,
                ))
              ) {
                parsed = { schema: explicitSchema, table: rawUnquotedTable };
              } else {
                parsed = { schema: explicitSchema, table: parsed.table };
              }
            }
          } else {
            parsed = { schema: explicitSchema, table: parsed.table };
            if (
              isEntirelyQuotedIdentifier(input.table.trim()) &&
              !(await checkTableOrViewInSchema(explicitSchema, parsed.table))
            ) {
              const innerParsed = parseTableReference(rawUnquotedTable);
              if (
                innerParsed.schema !== undefined &&
                innerParsed.schema.trim() !== "" &&
                innerParsed.table.trim() !== ""
              ) {
                if (
                  innerParsed.schema.toLowerCase() ===
                  explicitSchema.toLowerCase()
                ) {
                  parsed = { schema: explicitSchema, table: innerParsed.table };
                } else {
                  const schemas = await getDatabaseSchemas(adapter);
                  if (
                    schemas.some(
                      (s) =>
                        s.toLowerCase() === innerParsed.schema?.toLowerCase(),
                    )
                  ) {
                    throw new ValidationError(
                      `Conflicting schema definitions: '${schemaArg}' vs '${innerParsed.schema}'`,
                    );
                  }
                }
              }
            }
          }
          targetTableRef = `${quoteSingleIdentifier(explicitSchema)}.${quoteSingleIdentifier(parsed.table)}`;
        } else if (parsed.schema !== undefined && parsed.schema !== "") {
          let schemas = ["main", "temp"];
          try {
            schemas = await getDatabaseSchemas(adapter);
          } catch {
            // Fallback to main and temp if PRAGMA database_list is unavailable
          }
          const matchedSchema = schemas.find(
            (s) => s.toLowerCase() === parsed.schema?.toLowerCase(),
          );
          const existsQualified =
            matchedSchema !== undefined &&
            (await checkTableOrViewInSchema(matchedSchema, parsed.table));

          if (existsQualified) {
            parsed = { schema: matchedSchema, table: parsed.table };
          } else {
            let foundLiteralSchema: string | undefined;
            const searchOrder = [
              "temp",
              "main",
              ...schemas.filter(
                (s) =>
                  s.toLowerCase() !== "temp" && s.toLowerCase() !== "main",
              ),
            ];
            for (const s of searchOrder) {
              if (await checkTableOrViewInSchema(s, rawUnquotedTable)) {
                foundLiteralSchema = s;
                break;
              }
            }
            if (foundLiteralSchema !== undefined) {
              parsed = { schema: foundLiteralSchema, table: rawUnquotedTable };
              targetTableRef = `${quoteSingleIdentifier(foundLiteralSchema)}.${quoteSingleIdentifier(rawUnquotedTable)}`;
            } else if (matchedSchema === undefined) {
              throw databaseNotFoundError(
                parsed.schema,
                dottedNameSuggestion(parsed.schema, parsed.table),
              );
            }
          }
        } else if (isEntirelyQuotedIdentifier(input.table.trim())) {
          const innerParsed = parseTableReference(rawUnquotedTable);
          if (
            innerParsed.schema !== undefined &&
            innerParsed.schema.trim() !== "" &&
            innerParsed.table.trim() !== ""
          ) {
            let schemas = ["main", "temp"];
            try {
              schemas = await getDatabaseSchemas(adapter);
            } catch {
              // Fallback to main and temp
            }
            const searchOrder = [
              "temp",
              "main",
              ...schemas.filter(
                (s) =>
                  s.toLowerCase() !== "temp" && s.toLowerCase() !== "main",
              ),
            ];
            let literalExists = false;
            for (const s of searchOrder) {
              if (await checkTableOrViewInSchema(s, rawUnquotedTable)) {
                literalExists = true;
                break;
              }
            }
            if (!literalExists) {
              const matchedInnerSchema = schemas.find(
                (s) => s.toLowerCase() === innerParsed.schema?.toLowerCase(),
              );
              if (
                matchedInnerSchema !== undefined &&
                (await checkTableOrViewInSchema(
                  matchedInnerSchema,
                  innerParsed.table,
                ))
              ) {
                parsed = {
                  schema: matchedInnerSchema,
                  table: innerParsed.table,
                };
                targetTableRef = `${quoteSingleIdentifier(matchedInnerSchema)}.${quoteSingleIdentifier(innerParsed.table)}`;
              }
            }
          }
        }

        const tableInfo = await adapter.describeTable(targetTableRef);
        const rawColumns = tableInfo.columns ?? [];

        // Build enriched column list with optional generated column info
        // Using a typed enriched structure to avoid unsafe Record casts
        interface EnrichedColumn {
          name: string;
          type: string;
          nullable?: boolean | undefined;
          primaryKey?: boolean | undefined;
          defaultValue?: unknown;
          isGenerated?: boolean | undefined;
          generatedExpression?: string | undefined;
          generatedType?: "VIRTUAL" | "STORED" | undefined;
        }

        const enrichedColumns: EnrichedColumn[] = rawColumns.map((c) => ({
          name: c.name,
          type: c.type,
          nullable: c.nullable,
          primaryKey: c.primaryKey,
          defaultValue: c.defaultValue,
        }));

        // Enrich with generated column info from PRAGMA table_xinfo
        // table_xinfo returns 'hidden' field: 0=normal, 2=virtual generated, 3=stored generated
        try {
          let pragmaQuery = `PRAGMA table_xinfo(${quoteSingleIdentifier(parsed.table)})`;
          if (parsed.schema) {
            pragmaQuery = `PRAGMA ${quoteSingleIdentifier(parsed.schema)}.table_xinfo(${quoteSingleIdentifier(parsed.table)})`;
          }
          const xinfoResult = await adapter.executeReadQuery(pragmaQuery);

          if (xinfoResult.rows && xinfoResult.rows.length > 0) {
            const xinfoMap = new Map<string, number>();
            for (const row of xinfoResult.rows) {
              xinfoMap.set(rowString(row, "name"), rowNumber(row, "hidden"));
            }

            // Check if there are any generated columns
            const hasGenerated = [...xinfoMap.values()].some(
              (v) => v === 2 || v === 3,
            );

            if (hasGenerated) {
              // Parse DDL to extract generated column expressions
              const schemaName = parsed.schema ? parsed.schema : null;
              const baseName = parsed.table;
              let ddl = "";

              if (schemaName) {
                const masterTbl =
                  schemaName.toLowerCase() === "temp"
                    ? "sqlite_temp_master"
                    : schemaName.toLowerCase() === "main"
                      ? "sqlite_master"
                      : `${quoteSingleIdentifier(schemaName)}.sqlite_master`;
                const ddlQuery = `SELECT sql FROM ${masterTbl} WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`;
                const ddlResult = await adapter.executeReadQuery(ddlQuery, [baseName]);
                ddl = rowString(ddlResult.rows?.[0], "sql");
              } else {
                // Unqualified table: check temp first (matches SQLite resolution order), then main, then attached schemas
                try {
                  const tempDdlResult = await adapter.executeReadQuery(
                    "SELECT sql FROM sqlite_temp_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE",
                    [baseName],
                  );
                  ddl = rowString(tempDdlResult.rows?.[0], "sql");
                } catch {
                  // ignore
                }
                if (!ddl) {
                  const mainDdlResult = await adapter.executeReadQuery(
                    "SELECT sql FROM sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE",
                    [baseName],
                  );
                  ddl = rowString(mainDdlResult.rows?.[0], "sql");
                }
                if (!ddl) {
                  try {
                    const dbList = await adapter.executeReadQuery("PRAGMA database_list");
                    for (const dbRow of dbList.rows ?? []) {
                      const dbName = rowString(dbRow, "name");
                      if (!dbName || dbName === "main" || dbName === "temp") continue;
                      const attachedDdl = await adapter.executeReadQuery(
                        `SELECT sql FROM ${quoteSingleIdentifier(dbName)}.sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
                        [baseName],
                      );
                      ddl = rowString(attachedDdl.rows?.[0], "sql");
                      if (ddl) break;
                    }
                  } catch {
                    // ignore
                  }
                }
              }

              // Add columns from xinfoResult that are missing in enrichedColumns (e.g. generated columns hidden by table_info)
              for (const row of xinfoResult.rows) {
                const colName = rowString(row, "name");
                const hidden = rowNumber(row, "hidden");

                if (hidden === SQLITE_PRAGMA_COLUMN_HIDDEN_VIRTUAL || hidden === SQLITE_PRAGMA_COLUMN_HIDDEN_STORED) {
                  let enriched = enrichedColumns.find(
                    (c) => c.name === colName,
                  );
                  if (!enriched) {
                    enriched = {
                      name: colName,
                      type: rowString(row, "type"),
                      nullable: row["notnull"] === SQLITE_PRAGMA_NULLABLE,
                      primaryKey: row["pk"] === SQLITE_PRAGMA_IS_PK,
                      defaultValue: row["dflt_value"],
                    };
                    enrichedColumns.push(enriched);
                  }

                  enriched.isGenerated = true;
                  enriched.generatedType = hidden === SQLITE_PRAGMA_COLUMN_HIDDEN_STORED ? "STORED" : "VIRTUAL";

                  // Extract expression from DDL using column name
                  const expr = extractGeneratedExpression(ddl, colName);
                  if (expr) {
                    enriched.generatedExpression = expr;
                  }
                }
              }
            }
          }
        } catch {
          // table_xinfo may not be available in older SQLite — silently skip enrichment
        }

        const output: {
          success: boolean;
          table: string;
          strict?: boolean;
          withoutRowid?: boolean;
          rowCount?: number;
          columns: EnrichedColumn[];
        } = {
          success: true,
          table: input.table,
          columns: enrichedColumns,
        };
        if (tableInfo.strict !== undefined) {
          output.strict = tableInfo.strict;
        }
        if (tableInfo.withoutRowid !== undefined) {
          output.withoutRowid = tableInfo.withoutRowid;
        }
        if (tableInfo.rowCount !== undefined) {
          output.rowCount = tableInfo.rowCount;
        }
        return output;
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          table: input.table,
          columns: [],
        };
      }
    },
  };
}

export { createDropTableTool } from "./tables-drop.js";
