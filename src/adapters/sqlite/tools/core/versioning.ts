import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly, write } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  DbMcpError,
  ValidationError,
  ConflictError,
  ResourceNotFoundError,
  ConfigurationError,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  buildWhereClause,
  sanitizeWhereClause,
} from "../../../../utils/where-clause.js";
import { resolveAliases } from "../../types.js";
import { getDatabaseSchemas } from "../schema/system-filters.js";
import {
  preprocessTableParams,
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import {
  normalizeConvenienceConditions,
  quoteTableColumn,
  resolveConvenienceColumn,
} from "./convenience.js";
import { normalizeBindValue as normalizeValue } from "./bind-values.js";
import {
  EnableVersioningSchema,
  EnableVersioningOutputSchema,
  DisableVersioningSchema,
  DisableVersioningOutputSchema,
  CheckVersionSchema,
  CheckVersionOutputSchema,
  ConditionalUpdateSchema,
  ConditionalUpdateOutputSchema,
  type CheckVersionInput,
  type ConditionalUpdateInput,
} from "../../schemas/core.js";

async function preprocessVersioningParams(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<unknown> {
  let normalized = params;
  if (typeof params === "object" && params !== null && !Array.isArray(params)) {
    const rec = {
      ...(resolveAliases(params, {
        tableName: "table",
        table_name: "table",
        name: "table",
        tbl: "table",
        database: "schema",
        db: "schema",
        alias: "schema",
      }) as Record<string, unknown>),
    };
    const unpackedTbl =
      rec["table"] instanceof Set ||
      Object.prototype.toString.call(rec["table"]) === "[object Set]"
        ? Array.from(rec["table"] as Iterable<unknown>)
        : rec["table"];
    if (
      rec["schema"] === undefined &&
      Array.isArray(unpackedTbl) &&
      unpackedTbl.length === 2 &&
      typeof unpackedTbl[0] === "string" &&
      typeof unpackedTbl[1] === "string"
    ) {
      rec["schema"] = unpackedTbl[0];
      rec["table"] = unpackedTbl[1];
      if (rec["tableName"] !== undefined && typeof rec["tableName"] !== "string") {
        delete rec["tableName"];
      }
      normalized = rec;
    }
    if (typeof rec["table"] === "string" && typeof rec["schema"] === "string") {
      const rawSchema = unquoteIdentifier(rec["schema"].trim()).trim();
      const rawTable = unquoteIdentifier(rec["table"].trim()).trim();
      if (
        rawSchema !== "" &&
        rawTable !== "" &&
        parseTableReference(rec["table"].trim()).schema === undefined
      ) {
        const schemas = await getDatabaseSchemas(adapter).catch(() => [
          "main",
          "temp",
        ]);
        const isSchemaValid = schemas.some(
          (s) => s.toLowerCase() === rawSchema.toLowerCase(),
        );
        const tableAsSchema = !isSchemaValid
          ? schemas.find((s) => s.toLowerCase() === rawTable.toLowerCase())
          : undefined;
        if (tableAsSchema !== undefined) {
          normalized = {
            ...rec,
            table: rec["schema"],
            schema: tableAsSchema,
          };
        }
      }
    } else if (
      typeof rec["table"] === "string" &&
      rec["schema"] === undefined
    ) {
      const parsed = parseTableReference(rec["table"].trim());
      if (
        parsed.schema !== undefined &&
        parsed.schema.trim() !== "" &&
        parsed.table.trim() !== "" &&
        parseTableReference(parsed.table.trim()).schema === undefined
      ) {
        const schemas = await getDatabaseSchemas(adapter).catch(() => [
          "main",
          "temp",
        ]);
        const firstPart = parsed.schema.trim();
        const secondPart = parsed.table.trim();
        const isFirstSchema = schemas.some(
          (s) => s.toLowerCase() === firstPart.toLowerCase(),
        );
        const matchedSchema = !isFirstSchema
          ? schemas.find((s) => s.toLowerCase() === secondPart.toLowerCase())
          : undefined;
        if (matchedSchema !== undefined) {
          const literalCheck = await adapter
            .executeReadQuery(
              `SELECT 1 FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) LIMIT 1`,
              [unquoteIdentifier(rec["table"].trim())],
            )
            .catch(() => ({ rows: [] }));
          if ((literalCheck.rows?.length ?? 0) === 0) {
            const isSimple =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(matchedSchema) &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(firstPart);
            const swappedTable = isSimple
              ? `${matchedSchema}.${firstPart}`
              : `"${matchedSchema.replace(/"/g, '""')}"."${firstPart.replace(/"/g, '""')}"`;
            const swappedExists = await validateConvenienceTableExists(
              adapter,
              swappedTable,
            );
            if (swappedExists === null) {
              normalized = {
                ...rec,
                table: swappedTable,
              };
            }
          }
        }
      }
    }
  }
  return preprocessTableParams(normalized);
}

/**
 * Enable Optimistic Concurrency Control on a table.
 */
export function createEnableVersioningTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_enable_versioning",
    description:
      "Enable optimistic concurrency control (OCC) on a table. Adds a _version column and an auto-increment trigger.",
    group: "core",
    inputSchema: EnableVersioningSchema,
    outputSchema: EnableVersioningOutputSchema,
    requiredScopes: ["admin"],
    annotations: write("Enable Versioning"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = EnableVersioningSchema.parse(
          await preprocessVersioningParams(adapter, params),
        );
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      const validationError = await validateConvenienceTableExists(adapter, input.table);
      if (validationError) return { ...validationError, sql: "" };

      let target: { safeTable: string; schema: string; table: string };
      try {
        target = await resolveConvenienceTableTarget(adapter, input.table);
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }
      const { safeTable, schema, table } = target;

      if (/^sqlite_/i.test(table)) {
        return {
          ...formatHandlerError(
            new ConfigurationError(
              `Cannot enable versioning on a system table ('${input.table}'). Versioning is only supported on standard tables.`,
            ),
          ),
          sql: "",
        };
      }

      const pragmaListQuery = `SELECT type, wr FROM pragma_table_list(?) WHERE LOWER(schema) = LOWER(?) LIMIT 1`;
      const pragmaListParams = [table, schema];
      const tableCheck = await adapter.executeReadQuery(pragmaListQuery, pragmaListParams);
      let isWithoutRowid = false;
      if (tableCheck.rows && tableCheck.rows.length > 0) {
        const tableType = tableCheck.rows[0]?.["type"];
        isWithoutRowid = Number(tableCheck.rows[0]?.["wr"]) === 1;
        if (tableType === "view" || tableType === "virtual" || tableType === "shadow") {
          return {
            ...formatHandlerError(
              new ConfigurationError(`Cannot enable versioning on a ${tableType} ('${input.table}'). Versioning is only supported on standard tables.`),
            ),
            sql: "",
          };
        }
      }

      try {
        const safeUnqualifiedTable = quoteSingleIdentifier(table);
        const safeSchema = quoteSingleIdentifier(schema);
        let rawTriggerName = `_mcp_version_${table.replace(/\./g, "_")}`;

        // Prevent dotted vs underscored table trigger collision (e.g. "dot.tbl" vs "dot_tbl")
        // regardless of which table had versioning enabled first.
        const ownTrigCheck = await adapter.executeReadQuery(
          `SELECT name FROM ${safeSchema}.sqlite_schema WHERE type = 'trigger' AND LOWER(tbl_name) = LOWER(?) AND LOWER(name) LIKE '_mcp_version_%' LIMIT 1`,
          [table],
        );
        const ownTrigName = ownTrigCheck.rows?.[0]?.["name"];
        if (typeof ownTrigName === "string" && ownTrigName !== "") {
          rawTriggerName = ownTrigName;
        } else {
          const existingTrigCheck = await adapter.executeReadQuery(
            `SELECT tbl_name FROM ${safeSchema}.sqlite_schema WHERE type = 'trigger' AND LOWER(name) = LOWER(?) LIMIT 1`,
            [rawTriggerName],
          );
          const existingTrigOwner = existingTrigCheck.rows?.[0]?.["tbl_name"];
          if (
            typeof existingTrigOwner === "string" &&
            existingTrigOwner.toLowerCase() !== table.toLowerCase()
          ) {
            rawTriggerName = table.includes(".")
              ? `_mcp_version_${table}`
              : `_mcp_version_${table}_tbl`;
          }
        }

        const triggerName = quoteSingleIdentifier(rawTriggerName);
        const isSchemaQualified =
          safeTable === `${safeSchema}.${quoteSingleIdentifier(table)}`;
        const safeTriggerName = isSchemaQualified
          ? `${safeSchema}.${triggerName}`
          : triggerName;
        const dbTriggerName = `${safeSchema}.${triggerName}`;

        // Check if _version already exists (using pragma_table_xinfo to also detect generated columns)
        const pragmaCheck = await adapter.executeReadQuery(
          `SELECT * FROM pragma_table_xinfo(?, ?) WHERE hidden != 1`,
          [table, schema],
        );
        const versionCol = (pragmaCheck.rows ?? []).find(
          (col: Record<string, unknown>) => String(col["name"]).toLowerCase() === "_version",
        );
        const hasVersionColumn = !!versionCol;

        if (hasVersionColumn) {
          const hiddenFlag = Number(versionCol["hidden"]);
          if (hiddenFlag === 2 || hiddenFlag === 3) {
            return {
              ...formatHandlerError(
                new ConfigurationError(
                  `Table '${input.table}' already has a generated '_version' column. OCC requires a standard writable integer '_version' column.`,
                ),
              ),
              sql: "",
            };
          }
          if (Number(versionCol["pk"]) > 0) {
            return {
              ...formatHandlerError(
                new ConfigurationError(
                  `Table '${input.table}' uses '_version' as a primary key column. OCC requires '_version' to be a non-primary-key integer column.`,
                ),
              ),
              sql: "",
            };
          }
          const colType = String(versionCol["type"]).toUpperCase();
          if (!colType.includes("INT") && colType !== "NUMERIC") {
            return {
              ...formatHandlerError(
                new ConfigurationError(
                  `Table '${input.table}' already has a '_version' column, but its type is '${colType}' instead of 'INTEGER'. OCC requires an integer version column.`,
                ),
              ),
              sql: "",
            };
          }
          const corruptCheck = await adapter.executeReadQuery(
            `SELECT 1 FROM ${safeTable} WHERE _version IS NOT NULL AND (typeof(_version) != 'integer' OR _version > 9007199254740991 OR _version < -9007199254740991) LIMIT 1`,
          );
          if ((corruptCheck.rows?.length ?? 0) > 0) {
            return {
              ...formatHandlerError(
                new ConfigurationError(
                  `Table '${input.table}' has a corrupted _version column (expected integer number).`,
                ),
              ),
              sql: "",
            };
          }
        }

        const pkRows = (pragmaCheck.rows ?? [])
          .filter((col: Record<string, unknown>) => Number(col["pk"]) > 0)
          .sort((a: Record<string, unknown>, b: Record<string, unknown>) => Number(a["pk"]) - Number(b["pk"]));

        let whereClause: string;
        if (pkRows.length > 0) {
          whereClause = pkRows
            .map((colObj: Record<string, unknown>) => {
              const col = String(colObj["name"]);
              const safeCol = quoteSingleIdentifier(col);
              const isSingleIntPk =
                pkRows.length === 1 &&
                String(colObj["type"]).toUpperCase() === "INTEGER";
              const isGuaranteedNonNull =
                isWithoutRowid ||
                isSingleIntPk ||
                Number(colObj["notnull"]) > 0;
              return isGuaranteedNonNull
                ? `${safeCol} = NEW.${safeCol}`
                : `${safeCol} IS NEW.${safeCol}`;
            })
            .join(" AND ");
        } else {
          const existingColsLower = new Set(
            (pragmaCheck.rows ?? []).map((col: Record<string, unknown>) =>
              String(col["name"]).toLowerCase(),
            ),
          );
          const rowidAlias = ["rowid", "_rowid_", "oid"].find(
            (alias) => !existingColsLower.has(alias),
          );
          if (!rowidAlias) {
            return {
              ...formatHandlerError(
                new ConfigurationError(
                  `Cannot enable versioning on table '${input.table}' because it has no primary key and all SQLite rowid aliases (rowid, _rowid_, oid) are shadowed by user columns.`,
                ),
              ),
              sql: "",
            };
          }
          whereClause = `${rowidAlias} = NEW.${rowidAlias}`;
        }

        if (!hasVersionColumn) {
          await adapter.executeWriteQuery(
            `ALTER TABLE ${safeTable} ADD COLUMN _version INTEGER NOT NULL DEFAULT 1;`,
          );
        } else {
          await adapter.executeWriteQuery(
            `UPDATE ${safeTable} SET _version = 1 WHERE _version IS NULL;`,
          );
        }

        const dbTriggerSql = `
CREATE TRIGGER IF NOT EXISTS ${dbTriggerName}
AFTER UPDATE ON ${safeUnqualifiedTable}
FOR EACH ROW
WHEN NEW._version = OLD._version
BEGIN
  UPDATE ${safeUnqualifiedTable} SET _version = OLD._version + 1 WHERE ${whereClause};
END;`;
        const displayTriggerSql = `
CREATE TRIGGER IF NOT EXISTS ${safeTriggerName}
AFTER UPDATE ON ${safeTable}
FOR EACH ROW
WHEN NEW._version = OLD._version
BEGIN
  UPDATE ${safeUnqualifiedTable} SET _version = OLD._version + 1 WHERE ${whereClause};
END;`;
        await adapter.executeWriteQuery(dbTriggerSql.trim());
        adapter.clearSchemaCache();

        const sql = !hasVersionColumn
          ? `ALTER TABLE ${safeTable} ADD COLUMN _version INTEGER NOT NULL DEFAULT 1;\n${displayTriggerSql.trim()}`
          : displayTriggerSql.trim();

        return {
          success: true,
          message: hasVersionColumn
            ? `Versioning already active on '${input.table}', trigger ensured.`
            : `Versioning enabled on '${input.table}'. Added _version column and trigger.`,
          sql,
          alreadyEnabled: hasVersionColumn,
        };
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }
    },
  };
}

/**
 * Disable Optimistic Concurrency Control on a table.
 */
export function createDisableVersioningTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_disable_versioning",
    description:
      "Disable optimistic concurrency control (OCC) on a table. Drops the _version column and its trigger.",
    group: "core",
    inputSchema: DisableVersioningSchema,
    outputSchema: DisableVersioningOutputSchema,
    requiredScopes: ["admin"],
    annotations: write("Disable Versioning"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = DisableVersioningSchema.parse(
          await preprocessVersioningParams(adapter, params),
        );
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      try {
        const validationError = await validateConvenienceTableExists(adapter, input.table);
        if (validationError) {
          if (input.ifExists && validationError.code === "TABLE_NOT_FOUND") {
            return {
              success: true,
              message: `Table '${input.table}' does not exist (no changes made).`,
              sql: "",
            };
          }
          return { ...validationError, sql: "" };
        }

        const { safeTable, schema, table } = await resolveConvenienceTableTarget(
          adapter,
          input.table,
        );

        if (/^sqlite_/i.test(table)) {
          return {
            ...formatHandlerError(
              new ConfigurationError(
                `Cannot disable versioning on a system table ('${input.table}'). Versioning is only supported on standard tables.`,
              ),
            ),
            sql: "",
          };
        }

        const safeSchema = quoteSingleIdentifier(schema);
        let rawTriggerName = `_mcp_version_${table.replace(/\./g, "_")}`;

        const pragmaListQuery = `SELECT type FROM pragma_table_list(?) WHERE LOWER(schema) = LOWER(?) LIMIT 1`;
        const pragmaListParams = [table, schema];
        const tableCheck = await adapter.executeReadQuery(pragmaListQuery, pragmaListParams);

        if (tableCheck.rows && tableCheck.rows.length > 0) {
          const tableType = tableCheck.rows[0]?.["type"];
          if (tableType === "view" || tableType === "virtual" || tableType === "shadow") {
            return {
              ...formatHandlerError(
                new ConfigurationError(`Cannot disable versioning on a ${tableType} ('${input.table}'). Versioning is only supported on standard tables.`),
              ),
              sql: "",
            };
          }
        }

        const pragmaCheck = await adapter.executeReadQuery(
          `SELECT * FROM pragma_table_xinfo(?, ?) WHERE hidden != 1`,
          [table, schema],
        );
        const versionCol = (pragmaCheck.rows ?? []).find(
          (col: Record<string, unknown>) => String(col["name"]).toLowerCase() === "_version",
        );
        const hasVersionColumn = !!versionCol;

        if (hasVersionColumn) {
          const hiddenFlag = Number(versionCol["hidden"]);
          if (hiddenFlag === 2 || hiddenFlag === 3) {
            return {
              ...formatHandlerError(
                new ConfigurationError(
                  `Table '${input.table}' has a generated '_version' column. OCC requires a standard writable integer '_version' column.`,
                ),
              ),
              sql: "",
            };
          }
          if (Number(versionCol["pk"]) > 0) {
            return {
              ...formatHandlerError(
                new ConfigurationError(
                  `Table '${input.table}' uses '_version' as a primary key column. OCC requires '_version' to be a non-primary-key integer column.`,
                ),
              ),
              sql: "",
            };
          }
        }

        if (!hasVersionColumn && !input.ifExists) {
          return {
            ...formatHandlerError(
              new ConfigurationError(`Table '${input.table}' does not appear to have versioning enabled (missing _version column).`),
            ),
            sql: "",
          };
        }

        // Inspect existing triggers in the target schema to avoid dropping another table's trigger
        // (e.g. "dot.tbl" vs "dot_tbl") and to save trigger SQL for rollback if DROP COLUMN fails.
        const savedTriggerSqls: string[] = [];
        const triggerNamesToDrop: string[] = [];
        const tableTrigCheck = await adapter.executeReadQuery(
          `SELECT name, sql FROM ${safeSchema}.sqlite_schema WHERE type = 'trigger' AND LOWER(tbl_name) = LOWER(?) AND LOWER(name) LIKE '_mcp_version_%'`,
          [table],
        );
        const tableTrigRows = tableTrigCheck.rows ?? [];
        if (tableTrigRows.length > 0) {
          for (const row of tableTrigRows) {
            if (typeof row["name"] === "string") {
              triggerNamesToDrop.push(row["name"]);
            }
            if (typeof row["sql"] === "string" && row["sql"] !== "") {
              savedTriggerSqls.push(row["sql"]);
            }
          }
          if (triggerNamesToDrop[0] !== undefined) {
            rawTriggerName = triggerNamesToDrop[0];
          }
        } else {
          const nameTrigCheck = await adapter.executeReadQuery(
            `SELECT tbl_name FROM ${safeSchema}.sqlite_schema WHERE type = 'trigger' AND LOWER(name) = LOWER(?) LIMIT 1`,
            [rawTriggerName],
          );
          const nameTrigOwner = nameTrigCheck.rows?.[0]?.["tbl_name"];
          if (
            typeof nameTrigOwner !== "string" ||
            nameTrigOwner.toLowerCase() === table.toLowerCase()
          ) {
            triggerNamesToDrop.push(rawTriggerName);
          }
        }

        const triggerName = quoteSingleIdentifier(rawTriggerName);
        const isSchemaQualified =
          safeTable === `${safeSchema}.${quoteSingleIdentifier(table)}`;
        const safeTriggerName = isSchemaQualified
          ? `${safeSchema}.${triggerName}`
          : triggerName;

        for (const trig of triggerNamesToDrop) {
          const quotedTrig = quoteSingleIdentifier(trig);
          await adapter.executeWriteQuery(
            `DROP TRIGGER IF EXISTS ${safeSchema}.${quotedTrig};`,
          );
        }

        const rawVersionColName = versionCol ? String(versionCol["name"]) : "_version";
        const dropVersionColRef =
          rawVersionColName === "_version"
            ? "_version"
            : quoteSingleIdentifier(rawVersionColName);

        if (hasVersionColumn) {
          try {
            await adapter.executeWriteQuery(
              `ALTER TABLE ${safeTable} DROP COLUMN ${dropVersionColRef};`,
            );
          } catch (dropError: unknown) {
            for (const savedTriggerSql of savedTriggerSqls) {
              try {
                const qualifiedTriggerSql = savedTriggerSql.replace(
                  /^(\s*CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?)/i,
                  (prefix: string) =>
                    savedTriggerSql.slice(prefix.length).startsWith(`${safeSchema}.`)
                      ? prefix
                      : `${prefix}${safeSchema}.`,
                );
                await adapter.executeWriteQuery(qualifiedTriggerSql);
              } catch {
                // Ignore restoration error
              }
            }
            if (
              dropError instanceof DbMcpError &&
              dropError.code === "COLUMN_NOT_FOUND" &&
              dropError.cause instanceof Error &&
              /error in (?:index|trigger|view|table)\b/i.test(
                dropError.cause.message,
              )
            ) {
              throw new ValidationError(
                `Write query failed: ${dropError.cause.message}`,
                "DROP_COLUMN_FAILED",
                {
                  suggestion:
                    "Cannot drop a column that is referenced by an index, CHECK constraint, foreign key, view, or trigger. Drop those dependent objects first.",
                  details: dropError.details,
                  cause: dropError.cause,
                },
              );
            }
            throw dropError;
          }
        }
        adapter.clearSchemaCache();

        const sql = hasVersionColumn
          ? `DROP TRIGGER IF EXISTS ${safeTriggerName};\nALTER TABLE ${safeTable} DROP COLUMN ${dropVersionColRef};`
          : `DROP TRIGGER IF EXISTS ${safeTriggerName};`;

        return {
          success: true,
          message: hasVersionColumn
            ? `Versioning disabled on '${input.table}'. Dropped _version column and trigger.`
            : `Versioning already disabled on '${input.table}', trigger dropped if existed.`,
          sql,
        };
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }
    },
  };
}

/**
 * Check current version of a row.
 */
export function createCheckVersionTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_check_version",
    description:
      "Read the current _version of a specific row for optimistic concurrency control.",
    group: "core",
    inputSchema: CheckVersionSchema,
    outputSchema: CheckVersionOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Check Version"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input: CheckVersionInput;
      try {
        input = CheckVersionSchema.parse(
          await preprocessVersioningParams(adapter, params),
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      let validationError = await validateConvenienceTableExists(
        adapter,
        input.table,
      );
      if (
        validationError?.code === "TABLE_NOT_FOUND" &&
        input.idColumn !== undefined &&
        parseTableReference(input.table.trim()).schema === undefined
      ) {
        const rawSchemaCandidate = unquoteIdentifier(input.table.trim()).trim();
        const rawSwappedSchemaCandidate = unquoteIdentifier(
          input.idColumn.trim(),
        ).trim();
        const schemas = await getDatabaseSchemas(adapter).catch(() => [
          "main",
          "temp",
        ]);
        const matchedSchema = schemas.find(
          (s) => s.toLowerCase() === rawSchemaCandidate.toLowerCase(),
        );
        const swappedSchema =
          matchedSchema === undefined
            ? schemas.find(
                (s) =>
                  s.toLowerCase() === rawSwappedSchemaCandidate.toLowerCase(),
              )
            : undefined;
        const resolvedSchema = matchedSchema ?? swappedSchema;
        const unquotedTbl =
          matchedSchema !== undefined
            ? unquoteIdentifier(input.idColumn.trim()).trim()
            : rawSchemaCandidate;
        if (resolvedSchema !== undefined) {
          const isSimple =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(resolvedSchema) &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(unquotedTbl);
          const combinedTable = isSimple
            ? `${resolvedSchema}.${unquotedTbl}`
            : `"${resolvedSchema.replace(/"/g, '""')}"."${unquotedTbl.replace(/"/g, '""')}"`;
          const recheck = await validateConvenienceTableExists(
            adapter,
            combinedTable,
          );
          if (recheck === null) {
            const restInput: typeof input = {
              ...input,
              table: combinedTable,
            };
            delete restInput.idColumn;
            const rowIdStr =
              typeof input.rowId === "string" ? input.rowId.trim() : "";
            const isCondStr =
              rowIdStr !== "" &&
              ((rowIdStr.startsWith("{") && rowIdStr.endsWith("}")) ||
                (rowIdStr.startsWith("[") && rowIdStr.endsWith("]")) ||
                /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(
                  rowIdStr,
                ));
            if (isCondStr) {
              try {
                input = CheckVersionSchema.parse({
                  table: combinedTable,
                  conditions: rowIdStr,
                });
              } catch {
                input = restInput;
              }
            } else {
              input = restInput;
            }
            validationError = null;
          }
        }
      } else if (
        validationError === null &&
        input.idColumn !== undefined &&
        parseTableReference(input.table.trim()).schema === undefined
      ) {
        const rawSchemaCandidate = unquoteIdentifier(
          input.idColumn.trim(),
        ).trim();
        const schemas = await getDatabaseSchemas(adapter).catch(() => [
          "main",
          "temp",
        ]);
        const matchedSchema = schemas.find(
          (s) => s.toLowerCase() === rawSchemaCandidate.toLowerCase(),
        );
        if (matchedSchema !== undefined) {
          const unquotedTbl = unquoteIdentifier(input.table.trim()).trim();
          const isSimple =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(matchedSchema) &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(unquotedTbl);
          const combinedTable = isSimple
            ? `${matchedSchema}.${unquotedTbl}`
            : `"${matchedSchema.replace(/"/g, '""')}"."${unquotedTbl.replace(/"/g, '""')}"`;
          const recheck = await validateConvenienceTableExists(
            adapter,
            combinedTable,
          );
          if (recheck === null) {
            const colCheck = await adapter
              .executeReadQuery(
                `SELECT 1 FROM pragma_table_xinfo(?, ?) WHERE hidden != 1 AND LOWER(name) = LOWER(?) LIMIT 1`,
                [unquotedTbl, matchedSchema, rawSchemaCandidate],
              )
              .catch(() => ({ rows: [] }));
            if ((colCheck.rows?.length ?? 0) === 0) {
              const restInput: typeof input = {
                ...input,
                table: combinedTable,
              };
              delete restInput.idColumn;
              const rowIdStr =
                typeof input.rowId === "string" ? input.rowId.trim() : "";
              const isCondStr =
                rowIdStr !== "" &&
                ((rowIdStr.startsWith("{") && rowIdStr.endsWith("}")) ||
                  (rowIdStr.startsWith("[") && rowIdStr.endsWith("]")) ||
                  /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(
                    rowIdStr,
                  ));
              if (isCondStr) {
                try {
                  input = CheckVersionSchema.parse({
                    table: combinedTable,
                    conditions: rowIdStr,
                  });
                } catch {
                  input = restInput;
                }
              } else {
                input = restInput;
              }
            }
          }
        }
      } else if (
        validationError?.code === "TABLE_NOT_FOUND" &&
        input.idColumn === undefined &&
        (input.rowId !== undefined || input.whereClause !== undefined)
      ) {
        const hasExplicitSchema =
          typeof params === "object" &&
          params !== null &&
          ("schema" in params ||
            "database" in params ||
            "db" in params ||
            "alias" in params);
        let parsedRef = parseTableReference(input.table.trim());
        if (parsedRef.schema === undefined || parsedRef.schema.trim() === "") {
          const unquotedRaw = unquoteIdentifier(input.table.trim()).trim();
          if (unquotedRaw !== input.table.trim()) {
            parsedRef = parseTableReference(unquotedRaw);
          }
        }
        if (
          parsedRef.schema !== undefined &&
          parsedRef.schema.trim() !== "" &&
          parsedRef.table.trim() !== "" &&
          (input.rowId !== undefined || input.whereClause !== undefined)
        ) {
          const resolveGuessedTableAndIdCol = (
            resolvedTable: string,
            resolvedIdCol: string,
          ): void => {
            if (input.rowId !== undefined) {
              input = {
                ...input,
                table: resolvedTable,
                idColumn: resolvedIdCol,
              };
            } else {
              const restInput: typeof input = {
                ...input,
                table: resolvedTable,
                idColumn: resolvedIdCol,
                rowId: input.whereClause,
              };
              delete restInput.whereClause;
              input = restInput;
            }
            validationError = null;
          };
          const schemas = await getDatabaseSchemas(adapter).catch(() => [
            "main",
            "temp",
          ]);
          const matchedSchema = schemas.find(
            (s) => s.toLowerCase() === parsedRef.schema?.trim().toLowerCase(),
          );
          if (matchedSchema === undefined && !hasExplicitSchema) {
            const fallbackTableErr = await validateConvenienceTableExists(
              adapter,
              parsedRef.schema,
            );
            if (fallbackTableErr === null) {
              resolveGuessedTableAndIdCol(parsedRef.schema, parsedRef.table);
            } else {
              const innerRef = parseTableReference(parsedRef.table.trim());
              if (
                innerRef.schema !== undefined &&
                innerRef.schema.trim() !== "" &&
                innerRef.table.trim() !== ""
              ) {
                const dottedTableCandidate = quoteSingleIdentifier(
                  `${parsedRef.schema.trim()}.${innerRef.schema.trim()}`,
                );
                const dottedErr = await validateConvenienceTableExists(
                  adapter,
                  dottedTableCandidate,
                );
                if (dottedErr === null) {
                  resolveGuessedTableAndIdCol(
                    dottedTableCandidate,
                    innerRef.table,
                  );
                }
              }
            }
          } else if (matchedSchema !== undefined) {
            const innerRef = parseTableReference(parsedRef.table.trim());
            if (
              innerRef.schema !== undefined &&
              innerRef.schema.trim() !== "" &&
              innerRef.table.trim() !== ""
            ) {
              const unquotedTbl = innerRef.schema.trim();
              const isSimple =
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(matchedSchema) &&
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(unquotedTbl);
              const candidateTable = isSimple
                ? `${matchedSchema}.${unquotedTbl}`
                : `"${matchedSchema.replace(/"/g, '""')}"."${unquotedTbl.replace(/"/g, '""')}"`;
              const fallbackTableErr = await validateConvenienceTableExists(
                adapter,
                candidateTable,
              );
              if (fallbackTableErr === null) {
                resolveGuessedTableAndIdCol(candidateTable, innerRef.table);
              }
            }
          }
        }
      }
      if (validationError) return validationError;

      let target: { safeTable: string; schema: string; table: string };
      try {
        target = await resolveConvenienceTableTarget(adapter, input.table);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
      const { safeTable, schema, table } = target;

      if (/^sqlite_/i.test(table)) {
        return formatHandlerError(
          new ConfigurationError(
            `Cannot check version on a system table ('${input.table}'). Versioning is only supported on standard tables.`,
          ),
        );
      }

      const pragmaListQuery = `SELECT type FROM pragma_table_list(?) WHERE LOWER(schema) = LOWER(?) LIMIT 1`;
      const pragmaListParams = [table, schema];
      const tableCheck = await adapter.executeReadQuery(pragmaListQuery, pragmaListParams);
      if (tableCheck.rows && tableCheck.rows.length > 0) {
        const tableType = tableCheck.rows[0]?.["type"];
        if (tableType === "view" || tableType === "virtual" || tableType === "shadow") {
          return formatHandlerError(
            new ConfigurationError(`Cannot check version on a ${tableType} ('${input.table}'). Versioning is only supported on standard tables.`),
          );
        }
      }

      try {
        // 1. Verify _version column exists first (using pragma_table_xinfo to also detect generated columns)
        const pragmaCheck = await adapter.executeReadQuery(
          `SELECT * FROM pragma_table_xinfo(?, ?) WHERE hidden != 1`,
          [table, schema],
        );
        const pragmaRows = pragmaCheck.rows ?? [];
        const versionColObj = pragmaRows.find(
          (col: Record<string, unknown>) => String(col["name"]).toLowerCase() === "_version",
        );

        if (!versionColObj) {
          return formatHandlerError(
            new ConfigurationError(
              `Table '${input.table}' does not appear to have versioning enabled (missing _version column).`,
            ),
          );
        }

        const hiddenFlag = Number(versionColObj["hidden"]);
        if (hiddenFlag === 2 || hiddenFlag === 3) {
          return formatHandlerError(
            new ConfigurationError(
              `Table '${input.table}' has a generated '_version' column. OCC requires a standard writable integer '_version' column.`,
            ),
          );
        }

        if (Number(versionColObj["pk"]) > 0) {
          return formatHandlerError(
            new ConfigurationError(
              `Table '${input.table}' uses '_version' as a primary key column. OCC requires '_version' to be a non-primary-key integer column.`,
            ),
          );
        }

        const colType =
          typeof versionColObj["type"] === "string"
            ? versionColObj["type"].toUpperCase()
            : "";
        if (colType !== "" && !colType.includes("INT") && colType !== "NUMERIC") {
          return formatHandlerError(
            new ConfigurationError(
              `Table '${input.table}' has a corrupted _version column (type is '${colType}', expected 'INTEGER').`,
            ),
          );
        }

        let whereSql = "";
        const queryParams: unknown[] = [];

        const hasWhereClause =
          input.whereClause !== undefined && input.whereClause.trim().length > 0;
        const hasConditions =
          input.conditions !== undefined && input.conditions.length > 0;

        if (hasConditions || hasWhereClause) {
          const clauses: string[] = [];
          if (hasWhereClause && input.whereClause !== undefined) {
            clauses.push(`(${sanitizeWhereClause(input.whereClause)})`);
          }
          if (hasConditions && input.conditions !== undefined) {
            const resolvedColMap = new Map<string, string>();
            for (const cond of input.conditions) {
              if (!cond.isExpression) {
                const resolved = await resolveConvenienceColumn(
                  adapter,
                  input.table,
                  target,
                  cond.column,
                );
                if (
                  !resolved.isImplicitRowid &&
                  resolved.resolvedCol !== undefined
                ) {
                  resolvedColMap.set(cond.column, resolved.resolvedCol);
                }
              }
            }
            const normalizedConditions = normalizeConvenienceConditions(
              input.conditions,
              table,
              resolvedColMap,
              schema,
            );
            const clause = buildWhereClause(normalizedConditions);
            if (clause.sql !== "") {
              clauses.push(`(${clause.sql})`);
              queryParams.push(...clause.params.map(normalizeValue));
            }
          }
          whereSql = clauses.join(" AND ");
        } else {
          let idCol: string;
          if (input.idColumn) {
            let resolvedIdCol: {
              sqlExpr: string;
              resolvedCol?: string;
              isImplicitRowid: boolean;
            };
            try {
              resolvedIdCol = await resolveConvenienceColumn(
                adapter,
                input.table,
                target,
                input.idColumn,
              );
            } catch (err: unknown) {
              if (
                typeof input.rowId === "string" &&
                input.rowId.trim() !== ""
              ) {
                try {
                  resolvedIdCol = await resolveConvenienceColumn(
                    adapter,
                    input.table,
                    target,
                    input.rowId,
                  );
                  input.rowId = input.idColumn;
                } catch {
                  throw err;
                }
              } else {
                throw err;
              }
            }
            idCol = resolvedIdCol.sqlExpr;
          } else {
            const existingColsLower = new Set(
              pragmaRows.map((col: Record<string, unknown>) =>
                String(col["name"]).toLowerCase(),
              ),
            );
            let defaultIdColumn = "rowid";
            let useUnquotedRowidAlias = false;
            const pkColumns = pragmaRows
              .filter((col: Record<string, unknown>) => Number(col["pk"]) > 0)
              .sort((a: Record<string, unknown>, b: Record<string, unknown>) => Number(a["pk"]) - Number(b["pk"]))
              .map((col: Record<string, unknown>) => String(col["name"]));

            if (pkColumns.length > 1) {
              return formatHandlerError(
                new ValidationError(
                  `Table '${input.table}' has a composite primary key. You must use 'conditions' instead of 'rowId' to specify the row, or explicitly provide 'idColumn'.`,
                ),
              );
            }
            if (pkColumns.length === 1 && pkColumns[0] !== undefined) {
              defaultIdColumn = pkColumns[0];
            } else {
              const rowidAlias = ["rowid", "_rowid_", "oid"].find(
                (alias) => !existingColsLower.has(alias),
              );
              if (!rowidAlias) {
                return formatHandlerError(
                  new ConfigurationError(
                    `Cannot check version on table '${input.table}' by rowId because it has no primary key and all SQLite rowid aliases (rowid, _rowid_, oid) are shadowed by user columns. Use 'conditions' instead.`,
                  ),
                );
              }
              defaultIdColumn = rowidAlias;
              useUnquotedRowidAlias = true;
            }
            idCol = useUnquotedRowidAlias
              ? defaultIdColumn
              : quoteSingleIdentifier(defaultIdColumn);
          }
          whereSql = `${idCol} = ?`;
          queryParams.push(normalizeValue(input.rowId));
        }

        const sql = `SELECT * FROM ${safeTable} WHERE ${whereSql} LIMIT 1`;
        const result = await adapter.executeReadQuery(sql, queryParams);

        const missingResourceName =
          input.rowId !== undefined
            ? String(input.rowId)
            : input.conditions && input.conditions.length > 0
              ? input.conditions
                  .map((c) => `${c.column}${c.operator}${String(c.value)}`)
                  .join(" AND ")
              : input.whereClause ?? "unknown";

        if (!result.rows || result.rows.length === 0) {
          return formatHandlerError(
            new ResourceNotFoundError(
              `Row not found in table '${input.table}' matching the provided conditions`,
              "RESOURCE_NOT_FOUND",
              {
                resourceType: "row",
                resourceName: missingResourceName,
              },
            ),
          );
        }

        const row = result.rows[0];
        if (!row) {
          return formatHandlerError(
            new ResourceNotFoundError(
              `Row not found in table '${input.table}' matching the provided conditions`,
              "RESOURCE_NOT_FOUND",
              {
                resourceType: "row",
                resourceName: missingResourceName,
              },
            ),
          );
        }
        const versionKey = Object.keys(row).find((k) => k.toLowerCase() === "_version");

        if (
          versionKey &&
          typeof row[versionKey] === "number" &&
          Number.isSafeInteger(row[versionKey])
        ) {
          return { success: true, version: row[versionKey], row };
        } else {
          return formatHandlerError(
            new ConfigurationError(
              `Table '${input.table}' has a corrupted _version column (expected integer number).`,
            ),
          );
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Conditionally update a row if the version matches.
 */
export function createConditionalUpdateTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_conditional_update",
    description:
      "Update a row only if its _version matches expectedVersion. Prevents lost updates in multi-agent environments.",
    group: "core",
    inputSchema: ConditionalUpdateSchema,
    outputSchema: ConditionalUpdateOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Conditional Update"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input: ConditionalUpdateInput;
      try {
        input = ConditionalUpdateSchema.parse(
          await preprocessVersioningParams(adapter, params),
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      let validationError = await validateConvenienceTableExists(adapter, input.table);
      if (
        validationError?.code === "TABLE_NOT_FOUND" &&
        input.idColumn !== undefined &&
        parseTableReference(input.table.trim()).schema === undefined
      ) {
        const rawSchemaCandidate = unquoteIdentifier(input.table.trim()).trim();
        const rawSwappedSchemaCandidate = unquoteIdentifier(
          input.idColumn.trim(),
        ).trim();
        const schemas = await getDatabaseSchemas(adapter).catch(() => [
          "main",
          "temp",
        ]);
        const matchedSchema = schemas.find(
          (s) => s.toLowerCase() === rawSchemaCandidate.toLowerCase(),
        );
        const swappedSchema =
          matchedSchema === undefined
            ? schemas.find(
                (s) =>
                  s.toLowerCase() === rawSwappedSchemaCandidate.toLowerCase(),
              )
            : undefined;
        const resolvedSchema = matchedSchema ?? swappedSchema;
        const unquotedTbl =
          matchedSchema !== undefined
            ? unquoteIdentifier(input.idColumn.trim()).trim()
            : rawSchemaCandidate;
        if (resolvedSchema !== undefined) {
          const isSimple =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(resolvedSchema) &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(unquotedTbl);
          const combinedTable = isSimple
            ? `${resolvedSchema}.${unquotedTbl}`
            : `"${resolvedSchema.replace(/"/g, '""')}"."${unquotedTbl.replace(/"/g, '""')}"`;
          const recheck = await validateConvenienceTableExists(
            adapter,
            combinedTable,
          );
          if (recheck === null) {
            const restInput: typeof input = {
              ...input,
              table: combinedTable,
            };
            delete restInput.idColumn;
            const rowIdStr =
              typeof input.rowId === "string" ? input.rowId.trim() : "";
            const isCondStr =
              rowIdStr !== "" &&
              ((rowIdStr.startsWith("{") && rowIdStr.endsWith("}")) ||
                (rowIdStr.startsWith("[") && rowIdStr.endsWith("]")) ||
                /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(
                  rowIdStr,
                ));
            if (isCondStr) {
              try {
                input = ConditionalUpdateSchema.parse({
                  table: combinedTable,
                  data: input.data,
                  conditions: rowIdStr,
                  expectedVersion: input.expectedVersion,
                });
              } catch {
                input = restInput;
              }
            } else {
              input = restInput;
            }
            validationError = null;
          }
        }
      } else if (
        validationError === null &&
        input.idColumn !== undefined &&
        parseTableReference(input.table.trim()).schema === undefined
      ) {
        const rawSchemaCandidate = unquoteIdentifier(
          input.idColumn.trim(),
        ).trim();
        const schemas = await getDatabaseSchemas(adapter).catch(() => [
          "main",
          "temp",
        ]);
        const matchedSchema = schemas.find(
          (s) => s.toLowerCase() === rawSchemaCandidate.toLowerCase(),
        );
        if (matchedSchema !== undefined) {
          const unquotedTbl = unquoteIdentifier(input.table.trim()).trim();
          const isSimple =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(matchedSchema) &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(unquotedTbl);
          const combinedTable = isSimple
            ? `${matchedSchema}.${unquotedTbl}`
            : `"${matchedSchema.replace(/"/g, '""')}"."${unquotedTbl.replace(/"/g, '""')}"`;
          const recheck = await validateConvenienceTableExists(
            adapter,
            combinedTable,
          );
          if (recheck === null) {
            const colCheck = await adapter
              .executeReadQuery(
                `SELECT 1 FROM pragma_table_xinfo(?, ?) WHERE hidden != 1 AND LOWER(name) = LOWER(?) LIMIT 1`,
                [unquotedTbl, matchedSchema, rawSchemaCandidate],
              )
              .catch(() => ({ rows: [] }));
            if ((colCheck.rows?.length ?? 0) === 0) {
              const restInput: typeof input = {
                ...input,
                table: combinedTable,
              };
              delete restInput.idColumn;
              const rowIdStr =
                typeof input.rowId === "string" ? input.rowId.trim() : "";
              const isCondStr =
                rowIdStr !== "" &&
                ((rowIdStr.startsWith("{") && rowIdStr.endsWith("}")) ||
                  (rowIdStr.startsWith("[") && rowIdStr.endsWith("]")) ||
                  /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(
                    rowIdStr,
                  ));
              if (isCondStr) {
                try {
                  input = ConditionalUpdateSchema.parse({
                    table: combinedTable,
                    data: input.data,
                    conditions: rowIdStr,
                    expectedVersion: input.expectedVersion,
                  });
                } catch {
                  input = restInput;
                }
              } else {
                input = restInput;
              }
            }
          }
        }
      } else if (
        validationError?.code === "TABLE_NOT_FOUND" &&
        input.idColumn === undefined &&
        (input.rowId !== undefined || input.whereClause !== undefined)
      ) {
        const hasExplicitSchema =
          typeof params === "object" &&
          params !== null &&
          ("schema" in params ||
            "database" in params ||
            "db" in params ||
            "alias" in params);
        let parsedRef = parseTableReference(input.table.trim());
        if (parsedRef.schema === undefined || parsedRef.schema.trim() === "") {
          const unquotedRaw = unquoteIdentifier(input.table.trim()).trim();
          if (unquotedRaw !== input.table.trim()) {
            parsedRef = parseTableReference(unquotedRaw);
          }
        }
        if (
          parsedRef.schema !== undefined &&
          parsedRef.schema.trim() !== "" &&
          parsedRef.table.trim() !== "" &&
          (input.rowId !== undefined || input.whereClause !== undefined)
        ) {
          const resolveGuessedTableAndIdCol = (
            resolvedTable: string,
            resolvedIdCol: string,
          ): void => {
            if (input.rowId !== undefined) {
              input = {
                ...input,
                table: resolvedTable,
                idColumn: resolvedIdCol,
              };
            } else {
              const restInput: typeof input = {
                ...input,
                table: resolvedTable,
                idColumn: resolvedIdCol,
                rowId: input.whereClause,
              };
              delete restInput.whereClause;
              input = restInput;
            }
            validationError = null;
          };
          const schemas = await getDatabaseSchemas(adapter).catch(() => [
            "main",
            "temp",
          ]);
          const matchedSchema = schemas.find(
            (s) => s.toLowerCase() === parsedRef.schema?.trim().toLowerCase(),
          );
          if (matchedSchema === undefined && !hasExplicitSchema) {
            const fallbackTableErr = await validateConvenienceTableExists(
              adapter,
              parsedRef.schema,
            );
            if (fallbackTableErr === null) {
              resolveGuessedTableAndIdCol(parsedRef.schema, parsedRef.table);
            } else {
              const innerRef = parseTableReference(parsedRef.table.trim());
              if (
                innerRef.schema !== undefined &&
                innerRef.schema.trim() !== "" &&
                innerRef.table.trim() !== ""
              ) {
                const dottedTableCandidate = quoteSingleIdentifier(
                  `${parsedRef.schema.trim()}.${innerRef.schema.trim()}`,
                );
                const dottedErr = await validateConvenienceTableExists(
                  adapter,
                  dottedTableCandidate,
                );
                if (dottedErr === null) {
                  resolveGuessedTableAndIdCol(
                    dottedTableCandidate,
                    innerRef.table,
                  );
                }
              }
            }
          } else if (matchedSchema !== undefined) {
            const innerRef = parseTableReference(parsedRef.table.trim());
            if (
              innerRef.schema !== undefined &&
              innerRef.schema.trim() !== "" &&
              innerRef.table.trim() !== ""
            ) {
              const unquotedTbl = innerRef.schema.trim();
              const isSimple =
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(matchedSchema) &&
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(unquotedTbl);
              const candidateTable = isSimple
                ? `${matchedSchema}.${unquotedTbl}`
                : `"${matchedSchema.replace(/"/g, '""')}"."${unquotedTbl.replace(/"/g, '""')}"`;
              const fallbackTableErr = await validateConvenienceTableExists(
                adapter,
                candidateTable,
              );
              if (fallbackTableErr === null) {
                resolveGuessedTableAndIdCol(candidateTable, innerRef.table);
              }
            }
          }
        }
      }
      if (validationError) return validationError;

      let target: { safeTable: string; schema: string; table: string };
      try {
        target = await resolveConvenienceTableTarget(adapter, input.table);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
      const { safeTable, schema, table } = target;

      if (/^sqlite_/i.test(table)) {
        return formatHandlerError(
          new ConfigurationError(
            `Cannot conditionally update a system table ('${input.table}'). Versioning is only supported on standard tables.`,
          ),
        );
      }

      const pragmaListQuery = `SELECT type FROM pragma_table_list(?) WHERE LOWER(schema) = LOWER(?) LIMIT 1`;
      const pragmaListParams = [table, schema];
      const tableCheck = await adapter.executeReadQuery(pragmaListQuery, pragmaListParams);
      if (tableCheck.rows && tableCheck.rows.length > 0) {
        const tableType = tableCheck.rows[0]?.["type"];
        if (tableType === "view" || tableType === "virtual" || tableType === "shadow") {
          return formatHandlerError(
            new ConfigurationError(`Cannot conditionally update a ${tableType} ('${input.table}'). Versioning is only supported on standard tables.`),
          );
        }
      }

      const rawColumns = Object.keys(input.data);
      const hasVersionKey = rawColumns.some(
        (k) => k.toLowerCase() === "_version",
      );
      if (hasVersionKey) {
        return formatHandlerError(
          new ValidationError(
            "Cannot manually update _version column. It is managed automatically by OCC triggers.",
          ),
        );
      }

      const definedEntries = Object.entries(input.data).filter(
        ([, v]) => v !== undefined,
      );
      if (definedEntries.length === 0) {
        return formatHandlerError(
          new ValidationError("Update data cannot be empty"),
        );
      }
      const columns = definedEntries.map(([k]) => k);
      const definedValues = definedEntries.map(([, v]) => v);

      const hasWhereClause =
        input.whereClause !== undefined && input.whereClause.trim().length > 0;
      const hasConditions =
        input.conditions !== undefined && input.conditions.length > 0;
      const hasRowId = input.rowId !== undefined;

      if (!hasConditions && !hasWhereClause && !hasRowId) {
        return formatHandlerError(
          new ValidationError("Conditions are required to identify the row"),
        );
      }

      try {
        // Check for version column first (using pragma_table_xinfo to also detect generated columns)
        const pragmaCheck = await adapter.executeReadQuery(
          `SELECT * FROM pragma_table_xinfo(?, ?) WHERE hidden != 1`,
          [table, schema],
        );
        const pragmaRows = pragmaCheck.rows ?? [];
        const versionColObj = pragmaRows.find(
          (col: Record<string, unknown>) =>
            String(col["name"]).toLowerCase() === "_version",
        );

        if (!versionColObj) {
          return formatHandlerError(
            new ConfigurationError(
              `Table '${input.table}' does not appear to have versioning enabled (missing _version column).`,
            ),
          );
        }

        const hiddenFlag = Number(versionColObj["hidden"]);
        if (hiddenFlag === 2 || hiddenFlag === 3) {
          return formatHandlerError(
            new ConfigurationError(
              `Table '${input.table}' has a generated '_version' column. OCC requires a standard writable integer '_version' column.`,
            ),
          );
        }

        if (Number(versionColObj["pk"]) > 0) {
          return formatHandlerError(
            new ConfigurationError(
              `Table '${input.table}' uses '_version' as a primary key column. OCC requires '_version' to be a non-primary-key integer column.`,
            ),
          );
        }

        const colType =
          typeof versionColObj["type"] === "string"
            ? versionColObj["type"].toUpperCase()
            : "";
        if (
          colType !== "" &&
          !colType.includes("INT") &&
          colType !== "NUMERIC"
        ) {
          return formatHandlerError(
            new ConfigurationError(
              `Table '${input.table}' has a corrupted _version column (type is '${colType}', expected 'INTEGER').`,
            ),
          );
        }

        const versionColName = String(versionColObj["name"]);
        const safeVersionCol = quoteSingleIdentifier(versionColName);

        const rawQuotedColumns = rawColumns.map((c) =>
          quoteTableColumn(c, table, schema),
        );
        if (
          rawQuotedColumns.some(
            (qc) => qc.toLowerCase() === safeVersionCol.toLowerCase(),
          )
        ) {
          return formatHandlerError(
            new ValidationError(
              "Cannot manually update _version column. It is managed automatically by OCC triggers.",
            ),
          );
        }

        const quotedColumns: string[] = [];
        for (const c of columns) {
          const resolvedCol = await resolveConvenienceColumn(
            adapter,
            input.table,
            target,
            c,
          );
          quotedColumns.push(resolvedCol.sqlExpr);
        }
        const seenColumns = new Set<string>();
        for (const qc of quotedColumns) {
          const lower = qc.toLowerCase();
          if (seenColumns.has(lower)) {
            return formatHandlerError(
              new ValidationError(
                `Duplicate column ${qc} in update data.`,
              ),
            );
          }
          seenColumns.add(lower);
        }

        const queryParams: unknown[] = [];
        const setClauses =
          quotedColumns.map((qc) => `${qc} = ?`).join(", ") +
          `, ${safeVersionCol} = ?`;
        queryParams.push(...definedValues.map(normalizeValue));

        // Append new version for the SET clause
        queryParams.push(input.expectedVersion + 1);

        let whereSql = "";
        const normalizedWhereParams: unknown[] = [];

        if (hasConditions || hasWhereClause) {
          const clauses: string[] = [];
          if (hasWhereClause && input.whereClause !== undefined) {
            clauses.push(`(${sanitizeWhereClause(input.whereClause)})`);
          }
          if (hasConditions && input.conditions !== undefined) {
            const resolvedColMap = new Map<string, string>();
            for (const cond of input.conditions) {
              if (!cond.isExpression) {
                const resolved = await resolveConvenienceColumn(
                  adapter,
                  input.table,
                  target,
                  cond.column,
                );
                if (
                  !resolved.isImplicitRowid &&
                  resolved.resolvedCol !== undefined
                ) {
                  resolvedColMap.set(cond.column, resolved.resolvedCol);
                }
              }
            }
            const normalizedConditions = normalizeConvenienceConditions(
              input.conditions,
              table,
              resolvedColMap,
              schema,
            );
            const clause = buildWhereClause(normalizedConditions);
            if (clause.sql !== "") {
              clauses.push(`(${clause.sql})`);
              normalizedWhereParams.push(
                ...clause.params.map(normalizeValue),
              );
            }
          }
          whereSql = clauses.join(" AND ");
        } else {
          let idCol: string;
          if (input.idColumn) {
            let resolvedIdCol: {
              sqlExpr: string;
              resolvedCol?: string;
              isImplicitRowid: boolean;
            };
            try {
              resolvedIdCol = await resolveConvenienceColumn(
                adapter,
                input.table,
                target,
                input.idColumn,
              );
            } catch (err: unknown) {
              if (
                typeof input.rowId === "string" &&
                input.rowId.trim() !== ""
              ) {
                try {
                  resolvedIdCol = await resolveConvenienceColumn(
                    adapter,
                    input.table,
                    target,
                    input.rowId,
                  );
                  input.rowId = input.idColumn;
                } catch {
                  throw err;
                }
              } else {
                throw err;
              }
            }
            idCol = resolvedIdCol.sqlExpr;
          } else {
            const existingColsLower = new Set(
              pragmaRows.map((col: Record<string, unknown>) =>
                String(col["name"]).toLowerCase(),
              ),
            );
            let defaultIdColumn = "rowid";
            let useUnquotedRowidAlias = false;
            const pkColumns = pragmaRows
              .filter((col: Record<string, unknown>) => Number(col["pk"]) > 0)
              .sort(
                (a: Record<string, unknown>, b: Record<string, unknown>) =>
                  Number(a["pk"]) - Number(b["pk"]),
              )
              .map((col: Record<string, unknown>) => String(col["name"]));

            if (pkColumns.length > 1) {
              return formatHandlerError(
                new ValidationError(
                  `Table '${input.table}' has a composite primary key. You must use 'conditions' instead of 'rowId' to specify the row, or explicitly provide 'idColumn'.`,
                ),
              );
            }
            if (pkColumns.length === 1 && pkColumns[0] !== undefined) {
              defaultIdColumn = pkColumns[0];
            } else {
              const rowidAlias = ["rowid", "_rowid_", "oid"].find(
                (alias) => !existingColsLower.has(alias),
              );
              if (!rowidAlias) {
                return formatHandlerError(
                  new ConfigurationError(
                    `Cannot conditionally update table '${input.table}' by rowId because it has no primary key and all SQLite rowid aliases (rowid, _rowid_, oid) are shadowed by user columns. Use 'conditions' instead.`,
                  ),
                );
              }
              defaultIdColumn = rowidAlias;
              useUnquotedRowidAlias = true;
            }
            idCol = useUnquotedRowidAlias
              ? defaultIdColumn
              : quoteSingleIdentifier(defaultIdColumn);
          }
          whereSql = `${idCol} = ?`;
          normalizedWhereParams.push(normalizeValue(input.rowId));
        }

        queryParams.push(...normalizedWhereParams);

        // Append version guard for the WHERE clause
        queryParams.push(input.expectedVersion);

        // Append params for the NOT EXISTS check to prevent partial updates
        queryParams.push(...normalizedWhereParams);
        queryParams.push(input.expectedVersion);

        const updateSql = `UPDATE ${safeTable} SET ${setClauses} WHERE (${whereSql}) AND ${safeVersionCol} = ? AND typeof(${safeVersionCol}) = 'integer' AND ${safeVersionCol} <= 9007199254740991 AND ${safeVersionCol} >= -9007199254740991 AND NOT EXISTS (SELECT 1 FROM ${safeTable} WHERE (${whereSql}) AND (${safeVersionCol} IS NULL OR ${safeVersionCol} != ? OR typeof(${safeVersionCol}) != 'integer' OR ${safeVersionCol} > 9007199254740991 OR ${safeVersionCol} < -9007199254740991)) RETURNING *`;
        const result = await adapter.executeWriteQuery(updateSql, queryParams);

        if (result.rowsAffected === 0) {
          // Check if row exists at all to differentiate NotFound from Conflict
          const checkSql = `SELECT ${safeVersionCol} FROM ${safeTable} WHERE ${whereSql}`;
          const checkResult = await adapter.executeReadQuery(
            checkSql,
            normalizedWhereParams,
          );

          const missingResourceName =
            input.rowId !== undefined
              ? String(input.rowId)
              : input.conditions && input.conditions.length > 0
                ? input.conditions
                    .map((c) => `${c.column}${c.operator}${String(c.value)}`)
                    .join(" AND ")
                : input.whereClause ?? "unknown";

          if (!checkResult.rows || checkResult.rows.length === 0) {
            return formatHandlerError(
              new ResourceNotFoundError(
                `Row not found in table '${input.table}' matching the provided conditions`,
                "ROW_NOT_FOUND",
                {
                  resourceType: "row",
                  resourceName: missingResourceName,
                },
              ),
            );
          }

          for (const r of checkResult.rows) {
            const vk = Object.keys(r).find(
              (k) => k.toLowerCase() === "_version",
            );
            const rawVer = vk !== undefined ? r[vk] : undefined;
            if (rawVer === undefined) {
              return formatHandlerError(
                new ConfigurationError(
                  `Table '${input.table}' does not appear to have versioning enabled (missing _version column).`,
                ),
              );
            }
            if (rawVer === null) {
              return formatHandlerError(
                new ConfigurationError(
                  `Table '${input.table}' has a corrupted _version column (value is NULL).`,
                ),
              );
            }
            if (typeof rawVer !== "number" || !Number.isSafeInteger(rawVer)) {
              return formatHandlerError(
                new ConfigurationError(
                  `Table '${input.table}' has a corrupted _version column (expected integer number).`,
                ),
              );
            }
          }

          let checkRow = checkResult.rows[0];
          if (checkResult.rows.length > 1) {
            const conflictingRow = checkResult.rows.find(
              (r: Record<string, unknown>) => {
                const vk = Object.keys(r).find(
                  (k) => k.toLowerCase() === "_version",
                );
                return (
                  vk !== undefined && Number(r[vk]) !== input.expectedVersion
                );
              },
            );
            if (conflictingRow) {
              checkRow = conflictingRow;
            }
          }

          const checkVersionKey = checkRow
            ? Object.keys(checkRow).find((k) => k.toLowerCase() === "_version")
            : undefined;
          const currentVersionRaw =
            checkVersionKey && checkRow ? checkRow[checkVersionKey] : undefined;
          const currentVersion = Number(currentVersionRaw);
          return formatHandlerError(
            new ConflictError(
              `Version conflict: expected version ${input.expectedVersion} but row has version ${currentVersion}. Re-read the row and retry.`,
              "CONFLICT_ERROR",
              {
                conflictType: "version_mismatch",
                suggestion:
                  "Re-read the row to get the current version, then retry the update.",
                details: {
                  table: input.table,
                  expectedVersion: input.expectedVersion,
                  currentVersion,
                },
              },
            ),
          );
        }

        const updatedRows = result.rows ?? [];

        let currentVersion: number | undefined;
        if (updatedRows.length > 0) {
          const firstRow = updatedRows[0];
          const versionKey = firstRow
            ? Object.keys(firstRow).find((k) => k.toLowerCase() === "_version")
            : undefined;
          if (versionKey && firstRow) {
            currentVersion = Number(firstRow[versionKey]);
          }
        }

        return {
          success: true,
          rowsAffected: result.rowsAffected,
          currentVersion,
          newVersion: currentVersion,
          rows: updatedRows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
