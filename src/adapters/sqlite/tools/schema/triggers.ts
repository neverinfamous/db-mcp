/**
 * Trigger Management Tools
 *
 * List, create, and drop database triggers.
 * Parses trigger DDL to extract event type and timing.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly, write, destructive } from "../../../../utils/annotations.js";
import { quoteIdentifier, quoteSingleIdentifier, parseTableReference, unquoteIdentifier } from "../../../../utils/index.js";
import {
  isSpatialiteSystemTable,
  isSpatialiteSystemTrigger,
  validateTargetIdentifier,
  getDatabaseSchemas,
  resolveExplicitSchema,
} from "./system-filters.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { validateColumnsExist, validateTableExists } from "../column-validation.js";
import {
  ListTriggersSchema,
  ListTriggersOutputSchema,
  CreateTriggerSchema,
  CreateTriggerOutputSchema,
  DropTriggerSchema,
  DropTriggerOutputSchema,
} from "../../schemas/schema.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { resolveAliases } from "../../types.js";

function parseTriggerDetails(sql: string): { event: string; timing: string } {
  let cleanSql = "";
  let inString = false;
  let stringChar = "";
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < sql.length; i++) {
    const char = sql[i];
    const nextChar = sql[i + 1] || "";

    if (inLineComment) {
      if (char === "\n") {
        inLineComment = false;
        cleanSql += " ";
      }
      continue;
    }

    if (inBlockComment) {
      if (char === "*" && nextChar === "/") {
        inBlockComment = false;
        i++;
        cleanSql += " ";
      }
      continue;
    }

    if (!inString) {
      if (char === "-" && nextChar === "-") {
        inLineComment = true;
        i++;
        cleanSql += " ";
        continue;
      }
      if (char === "/" && nextChar === "*") {
        inBlockComment = true;
        i++;
        cleanSql += " ";
        continue;
      }
      if (char === "'" || char === '"' || char === "`" || char === "[") {
        inString = true;
        stringChar = char === "[" ? "]" : char;
        cleanSql += char;
        continue;
      }
    } else {
      if (char === stringChar) {
        if ((char === "'" || char === '"' || char === "`") && nextChar === char) {
          cleanSql += char + char;
          i++;
          continue;
        }
        inString = false;
      }
    }

    cleanSql += char;
  }

  const identToken = `(?:"(?:[^"]|"")*"|'(?:[^']|'')*'|\`(?:[^\`]|\`\`)*\`|\\[[^\\]]*\\]|[^\\s."'\\\`[\\].]+)`;
  const regex = new RegExp(
    `CREATE\\s+(?:TEMP\\s+|TEMPORARY\\s+)?TRIGGER\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${identToken}(?:\\s*\\.\\s*${identToken})?\\s*(BEFORE|AFTER|INSTEAD\\s+OF)?\\s*(DELETE|INSERT|UPDATE)\\b`,
    "is",
  );
  const match = regex.exec(cleanSql);
  if (match) {
    const timing = match[1]
      ? match[1].toUpperCase().replace(/\s+/g, " ")
      : "BEFORE";
    const event = match[2] ? match[2].toUpperCase() : "UNKNOWN";
    return { timing, event };
  }
  return { timing: "BEFORE", event: "UNKNOWN" };
}

export function createListTriggersTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_list_triggers",
    description:
      "List database triggers. Optionally filter by associated table name. Shows trigger name, table, event type (INSERT/UPDATE/DELETE), timing (BEFORE/AFTER/INSTEAD OF), and full SQL definition.",
    group: "schema",
    inputSchema: ListTriggersSchema,
    outputSchema: ListTriggersOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("List Triggers"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const queryParams: unknown[] = [];
        const input = ListTriggersSchema.parse(
          resolveAliases(params, {
            tableName: "table",
            name: "table",
            excludeSystem: "excludeSystemTriggers",
            database: "schema",
            db: "schema",
            alias: "schema",
          }),
        );

        let schemaPrefix: string | null = null;
        let actualTableName: string | undefined = input.table;

        if (input.schema !== undefined) {
          try {
            schemaPrefix = await resolveExplicitSchema(adapter, input.schema);
          } catch (error: unknown) {
            return formatHandlerError(error);
          }
        }

        if (input.table !== undefined) {
          if (typeof input.table !== "string" || input.table.trim() === "") {
            return formatHandlerError(
              new ValidationError(`Invalid table name '${input.table}': must be a non-empty string`),
            );
          }

          try {
            validateTargetIdentifier(input.table, "Table");
          } catch (err: unknown) {
            const truncatedTable = input.table.length > 50 ? input.table.substring(0, 50) + "..." : input.table;
            const reason = err instanceof Error ? err.message : "must be a valid identifier";
            return formatHandlerError(
              new ValidationError(`Invalid table name '${truncatedTable}': ${reason}`),
            );
          }

          const parsed = parseTableReference(input.table);
          const knownSchemas = await getDatabaseSchemas(adapter);
          const hasKnownTableSchema =
            parsed.schema !== undefined &&
            parsed.schema !== "" &&
            knownSchemas.some((s) => s.toLowerCase() === parsed.schema?.toLowerCase());

          if (
            schemaPrefix !== null &&
            hasKnownTableSchema &&
            parsed.schema !== undefined &&
            parsed.schema.toLowerCase() !== schemaPrefix.toLowerCase()
          ) {
            return formatHandlerError(
              new ValidationError(
                `Schema mismatch: table schema '${parsed.schema}' does not match schema '${schemaPrefix}'`,
              ),
            );
          }

          const tableRefToValidate =
            schemaPrefix !== null && !hasKnownTableSchema
              ? `${quoteSingleIdentifier(schemaPrefix)}.${quoteSingleIdentifier(unquoteIdentifier(input.table))}`
              : input.table;

          try {
            const resolved = await validateTableExists(adapter, tableRefToValidate);
            actualTableName = resolved.table;
            if (
              schemaPrefix !== null ||
              (parsed.schema !== undefined &&
                parsed.schema !== "" &&
                resolved.table.toLowerCase() === parsed.table.toLowerCase())
            ) {
              schemaPrefix = resolved.schema;
            }
          } catch (error: unknown) {
            return formatHandlerError(error);
          }
        }

        let sql = "";

        if (schemaPrefix) {
          if (schemaPrefix.toLowerCase() === "temp") {
            sql = "SELECT name, tbl_name, sql FROM sqlite_temp_master WHERE type = 'trigger'";
          } else {
            sql = `SELECT name, tbl_name, sql FROM ${quoteSingleIdentifier(schemaPrefix)}.sqlite_master WHERE type = 'trigger'`;
          }
          if (actualTableName) {
            sql += " AND tbl_name = ? COLLATE NOCASE";
            queryParams.push(actualTableName);
          }
          sql += " ORDER BY tbl_name, name";
        } else {
          const schemas = await getDatabaseSchemas(adapter);
          const queries = schemas.map((schema) => {
            if (schema.toLowerCase() === "temp") {
              return `SELECT name, tbl_name, sql FROM sqlite_temp_master WHERE type = 'trigger'`;
            }
            return `SELECT name, tbl_name, sql FROM ${quoteSingleIdentifier(schema)}.sqlite_master WHERE type = 'trigger'`;
          });

          sql = `SELECT name, tbl_name, sql FROM (\n  ${queries.join("\n  UNION ALL\n  ")}\n) WHERE 1=1`;

          if (actualTableName) {
            sql += " AND tbl_name = ? COLLATE NOCASE";
            queryParams.push(actualTableName);
          }
          sql += " ORDER BY tbl_name, name";
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        const triggers: {
          name: string;
          table: string;
          event: string;
          timing: string;
          sql: string;
        }[] = [];

        for (const row of result.rows ?? []) {
          const tblName = rowString(row, "tbl_name");
          if (input.excludeSystemTriggers && isSpatialiteSystemTable(tblName)) continue;

          const triggerName = rowString(row, "name");
          if (input.excludeSystemTriggers && isSpatialiteSystemTrigger(triggerName)) {
            continue;
          }

          const triggerSql = rowString(row, "sql");
          const { event, timing } = parseTriggerDetails(triggerSql);
          triggers.push({
            name: triggerName,
            table: tblName,
            event,
            timing,
            sql: triggerSql,
          });
        }

        return {
          success: true,
          count: triggers.length,
          triggers,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Create a new trigger
 */
export function createCreateTriggerTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_create_trigger",
    description:
      "Create a database trigger that fires on INSERT, UPDATE, or DELETE events. Supports BEFORE/AFTER/INSTEAD OF timing, column-specific UPDATE triggers, and WHEN conditions. Use for audit trails, updated_at timestamps, FTS5 sync, and data validation.",
    group: "schema",
    inputSchema: CreateTriggerSchema,
    outputSchema: CreateTriggerOutputSchema,
    requiredScopes: ["admin"],
    annotations: write("Create Trigger"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = CreateTriggerSchema.parse(
          resolveAliases(params, {
            triggerName: "name",
            trigger: "name",
            tableName: "table",
            updateColumns: "columns",
            when: "whenClause",
          }),
        );
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      // Validate trigger name
      try {
        validateTargetIdentifier(input.name, "Trigger");
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        const truncatedName = input.name.length > 50 ? input.name.substring(0, 50) + "..." : input.name;
        return {
          ...formatHandlerError(new ValidationError(`Invalid trigger name '${truncatedName}': ${msg}`)),
          sql: "",
        };
      }

      const rawUnquotedTrigger = unquoteIdentifier(input.name);
      const parsedName = parseTableReference(input.name);
      let actualTriggerName = parsedName.schema === "" ? rawUnquotedTrigger : parsedName.table;
      let triggerSchema = parsedName.schema !== undefined && parsedName.schema !== "" ? parsedName.schema : undefined;

      if (triggerSchema !== undefined && input.ifNotExists) {
        const knownSchemas = await getDatabaseSchemas(adapter);
        if (!knownSchemas.some((s) => s.toLowerCase() === triggerSchema?.toLowerCase())) {
          const checkSchemas = knownSchemas.map((s) =>
            s.toLowerCase() === "temp"
              ? `SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name=? COLLATE NOCASE`
              : `SELECT 1 FROM ${quoteSingleIdentifier(s)}.sqlite_master WHERE type='trigger' AND name=? COLLATE NOCASE`,
          );
          try {
            const literalRes = await adapter.executeReadQuery(
              checkSchemas.join(" UNION ALL "),
              Array.from({ length: knownSchemas.length }, () => rawUnquotedTrigger),
            );
            if ((literalRes.rows?.length ?? 0) > 0) {
              actualTriggerName = rawUnquotedTrigger;
              triggerSchema = undefined;
            }
          } catch {
            // Ignore fallback query error
          }
        }
      }

      if (input.temporary && triggerSchema) {
        return {
          ...formatHandlerError(
            new ValidationError(
              `Temporary triggers cannot have a schema qualifier (remove '${triggerSchema}.' from name).`,
              "VALIDATION_ERROR",
            ),
          ),
          sql: "",
        };
      }

      if (isSpatialiteSystemTrigger(actualTriggerName) || isSpatialiteSystemTrigger(rawUnquotedTrigger)) {
        return {
          ...formatHandlerError(
            new ValidationError(`Cannot create trigger with system prefix: '${input.name}'`, "SYSTEM_TRIGGER_PROTECTED"),
          ),
          sql: "",
        };
      }

      // Validate table name
      let quotedTable: string;
      try {
        validateTargetIdentifier(input.table, "Table");
        quotedTable = quoteIdentifier(input.table);
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        const truncatedTable = input.table.length > 50 ? input.table.substring(0, 50) + "..." : input.table;
        return {
          ...formatHandlerError(new ValidationError(`Invalid table name '${truncatedTable}': ${msg}`)),
          sql: "",
        };
      }

      // Verify table exists
      let resolvedTable: { schema: string; table: string };
      try {
        resolvedTable = await validateTableExists(adapter, input.table);
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      const parsedTable = parseTableReference(input.table);
      const actualTableName = resolvedTable.table;
      if (
        actualTableName.toLowerCase().startsWith("sqlite_") ||
        isSpatialiteSystemTable(actualTableName)
      ) {
        return {
          ...formatHandlerError(
            new ValidationError(
              `Cannot create trigger on system table '${input.table}'`,
              "SYSTEM_TABLE_PROTECTED",
            ),
          ),
          sql: "",
        };
      }

      const schemaPrefix: string | null =
        parsedTable.schema !== undefined &&
        parsedTable.schema !== "" &&
        parsedTable.schema.toLowerCase() === resolvedTable.schema.toLowerCase()
          ? parsedTable.schema
          : null;
      if (actualTableName !== parsedTable.table) {
        quotedTable = quoteSingleIdentifier(actualTableName);
      }

      let pragmaQuery = "SELECT schema, type FROM pragma_table_list(?) WHERE type IN ('table', 'view', 'virtual', 'shadow')";
      const pragmaParams: string[] = [actualTableName];
      if (schemaPrefix) {
        pragmaQuery += " AND LOWER(schema) = LOWER(?)";
        pragmaParams.push(schemaPrefix);
      }

      const typeCheck = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
      let targetType: string;
      if (schemaPrefix) {
        targetType = typeCheck.rows?.[0] ? rowString(typeCheck.rows[0], "type") : "";
      } else {
        const rows = typeCheck.rows ?? [];
        const tempRow = rows.find((r) => typeof r["schema"] === "string" && r["schema"].toLowerCase() === "temp");
        const mainRow = rows.find((r) => typeof r["schema"] === "string" && r["schema"].toLowerCase() === "main");
        const selectedRow = tempRow ?? mainRow ?? rows[0];
        targetType = selectedRow ? rowString(selectedRow, "type") : "";
      }
      if (input.timing === "INSTEAD OF" && targetType !== "view") {
        return {
          ...formatHandlerError(
            new ValidationError("INSTEAD OF triggers can only be created on views, not tables", "SQLITE_LIMITATION"),
          ),
          sql: "",
        };
      }

      // BEFORE/AFTER triggers only work on tables
      if (input.timing !== "INSTEAD OF" && targetType === "view") {
        return {
          ...formatHandlerError(
            new ValidationError("BEFORE and AFTER triggers can only be created on tables, not views", "SQLITE_LIMITATION"),
          ),
          sql: "",
        };
      }

      // Cannot create triggers on virtual tables
      if (targetType === "virtual") {
        return {
          ...formatHandlerError(new ValidationError("Cannot create triggers on virtual tables", "SQLITE_LIMITATION")),
          sql: "",
        };
      }

      // Cannot create triggers on shadow tables
      if (targetType === "shadow") {
        return {
          ...formatHandlerError(
            new ValidationError("Cannot create triggers on virtual table shadow tables", "SQLITE_LIMITATION"),
          ),
          sql: "",
        };
      }

      // Column-specific triggers only valid for UPDATE and columns must exist
      if (input.columns && input.columns.length > 0) {
        if (input.event !== "UPDATE") {
          return {
            ...formatHandlerError(
              new ValidationError("'columns' can only be specified for UPDATE triggers", "VALIDATION_ERROR"),
            ),
            sql: "",
          };
        }

        try {
          await validateColumnsExist(adapter, input.table, input.columns);
        } catch (error: unknown) {
          return { ...formatHandlerError(error), sql: "" };
        }
      }

      // Normalize and validate optional WHEN clause
      let normalizedWhenClause: string | undefined;
      if (input.whenClause !== undefined && input.whenClause.trim() !== "") {
        normalizedWhenClause = input.whenClause.trim().replace(/^WHEN(?:\s+|$)/i, "").trim();
        if (normalizedWhenClause === "") {
          return {
            ...formatHandlerError(new ValidationError("WHEN clause cannot be empty")),
            sql: "",
          };
        }
      }

      // Validate body is not empty or comment/semicolon-only
      const body = input.body.trim();
      if (!body) {
        return {
          ...formatHandlerError(new ValidationError("Trigger body cannot be empty")),
          sql: "",
        };
      }

      let inString = false, inDoubleQuote = false, inBacktick = false, inBracket = false;
      let inLineComment = false, inBlockComment = false;
      let lastSignificantChar = "";
      let hasStatementContent = false;

      for (let i = 0; i < body.length; i++) {
        const c = body[i];
        const next = body[i + 1] || "";

        if (inLineComment) { if (c === "\n") inLineComment = false; continue; }
        if (inBlockComment) { if (c === "*" && next === "/") { inBlockComment = false; i++; } continue; }

        if (inString) { if (c === "'") { if (next === "'") i++; else inString = false; } continue; }
        if (inDoubleQuote) { if (c === '"') { if (next === '"') i++; else inDoubleQuote = false; } continue; }
        if (inBacktick) { if (c === "`") { if (next === "`") i++; else inBacktick = false; } continue; }
        if (inBracket) { if (c === "]") inBracket = false; continue; }

        if (c === "-" && next === "-") { inLineComment = true; i++; continue; }
        if (c === "/" && next === "*") { inBlockComment = true; i++; continue; }

        if (c === "'") { inString = true; lastSignificantChar = c; hasStatementContent = true; continue; }
        if (c === '"') { inDoubleQuote = true; lastSignificantChar = c; hasStatementContent = true; continue; }
        if (c === "`") { inBacktick = true; lastSignificantChar = c; hasStatementContent = true; continue; }
        if (c === "[") { inBracket = true; lastSignificantChar = c; hasStatementContent = true; continue; }

        if (c && c.trim() !== "") {
          lastSignificantChar = c;
          if (c !== ";") {
            hasStatementContent = true;
          }
        }
      }

      if (!hasStatementContent) {
        return {
          ...formatHandlerError(new ValidationError("Trigger body cannot be empty")),
          sql: "",
        };
      }

      // Check if trigger already exists (when using IF NOT EXISTS)
      let triggerExisted = false;
      if (input.ifNotExists) {
        const triggerTargetSchema = input.temporary
          ? "temp"
          : (triggerSchema ?? schemaPrefix ?? (resolvedTable.schema || "main"));
        let existingTable: string | undefined;
        try {
          const checkQuery =
            triggerTargetSchema.toLowerCase() === "temp"
              ? `SELECT tbl_name FROM sqlite_temp_master WHERE type='trigger' AND name=? COLLATE NOCASE`
              : `SELECT tbl_name FROM ${quoteSingleIdentifier(triggerTargetSchema)}.sqlite_master WHERE type='trigger' AND name=? COLLATE NOCASE`;
          const existsResult = await adapter.executeReadQuery(checkQuery, [actualTriggerName]);
          if (existsResult.rows !== undefined && existsResult.rows.length > 0 && existsResult.rows[0]) {
            triggerExisted = true;
            existingTable = rowString(existsResult.rows[0], "tbl_name");
          }
        } catch {
          // If existence check query fails, continue to executeQuery
        }

        if (
          triggerExisted &&
          existingTable !== undefined &&
          existingTable.toLowerCase() !== actualTableName.toLowerCase()
        ) {
          return {
            ...formatHandlerError(
              new ValidationError(
                `Trigger '${actualTriggerName}' already exists on table '${existingTable}' (cannot create on '${actualTableName}')`,
                "TRIGGER_EXISTS_ON_DIFFERENT_TABLE",
              ),
            ),
            sql: "",
          };
        }
      }

      try {
        // Build CREATE TRIGGER SQL
        const parts: string[] = ["CREATE"];
        if (input.temporary) parts.push("TEMP");
        parts.push("TRIGGER");
        if (input.ifNotExists) parts.push("IF NOT EXISTS");

        const quotedName =
          triggerSchema === undefined
            ? quoteSingleIdentifier(actualTriggerName)
            : quoteIdentifier(input.name);
        parts.push(quotedName);
        parts.push(input.timing);

        // Event with optional column list
        if (input.columns && input.columns.length > 0) {
          const quotedCols = input.columns.map((c) => {
            const parsedCol = parseTableReference(c);
            const isTablePrefixed =
              parsedCol.schema !== undefined &&
              parsedCol.schema !== "" &&
              parsedCol.schema.toLowerCase() === actualTableName.toLowerCase();
            return quoteSingleIdentifier(isTablePrefixed ? parsedCol.table : unquoteIdentifier(c));
          });
          parts.push(`${input.event} OF ${quotedCols.join(", ")}`);
        } else {
          parts.push(input.event);
        }

        parts.push("ON", quotedTable);

        if (input.forEachRow) {
          parts.push("FOR EACH ROW");
        }

        if (normalizedWhenClause !== undefined) {
          parts.push(`WHEN ${normalizedWhenClause}`);
        }

        parts.push("BEGIN");

        const needsSemicolon = body.length > 0 && lastSignificantChar !== ";";
        parts.push(needsSemicolon ? `${body}\n;` : body);
        parts.push("END");

        const sql = parts.join("\n");
        await adapter.executeQuery(sql);

        return {
          success: true,
          message: triggerExisted
            ? `Trigger '${input.name}' already exists (no changes made)`
            : `Trigger '${input.name}' created on table '${input.table}'`,
          sql,
        };
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }
    },
  };
}

/**
 * Drop a trigger
 */
export function createDropTriggerTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_drop_trigger",
    description: "Drop (delete) a database trigger. This is irreversible.",
    group: "schema",
    inputSchema: DropTriggerSchema,
    outputSchema: DropTriggerOutputSchema,
    requiredScopes: ["admin"],
    annotations: destructive("Drop Trigger"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = DropTriggerSchema.parse(
          resolveAliases(params, { triggerName: "name", trigger: "name" }),
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      if (!input.name || typeof input.name !== "string") {
        return formatHandlerError(
          new ValidationError(`Invalid trigger name '${input.name}': must be a non-empty string`),
        );
      }

      try {
        validateTargetIdentifier(input.name, "Trigger");
      } catch (err: unknown) {
        const truncatedName = input.name.length > 50 ? input.name.substring(0, 50) + "..." : input.name;
        const reason = err instanceof Error ? err.message : "must be a valid identifier";
        return formatHandlerError(new ValidationError(`Invalid trigger name '${truncatedName}': ${reason}`));
      }

      const rawUnquotedTrigger = unquoteIdentifier(input.name);
      const parsed = parseTableReference(input.name);
      let actualTriggerName = parsed.schema === "" ? rawUnquotedTrigger : parsed.table;
      let schemaPrefix = parsed.schema !== undefined && parsed.schema !== "" ? parsed.schema : null;

      if (isSpatialiteSystemTrigger(actualTriggerName) || isSpatialiteSystemTrigger(rawUnquotedTrigger)) {
        return formatHandlerError(
          new ValidationError(`Cannot drop system trigger '${input.name}'`, "SYSTEM_TRIGGER_PROTECTED"),
        );
      }

      const schemas = await getDatabaseSchemas(adapter);
      const buildAllSchemasQuery = (): string =>
        schemas
          .map((s) =>
            s.toLowerCase() === "temp"
              ? `SELECT 'temp' as schema_name, tbl_name FROM sqlite_temp_master WHERE type='trigger' AND name=? COLLATE NOCASE`
              : `SELECT '${s.replace(/'/g, "''")}' as schema_name, tbl_name FROM ${quoteSingleIdentifier(s)}.sqlite_master WHERE type='trigger' AND name=? COLLATE NOCASE`,
          )
          .join(" UNION ALL ");

      if (schemaPrefix !== null && !schemas.some((s) => s.toLowerCase() === schemaPrefix?.toLowerCase())) {
        const literalRes = await adapter.executeReadQuery(
          buildAllSchemasQuery(),
          Array.from({ length: schemas.length }, () => rawUnquotedTrigger),
        );
        if ((literalRes.rows?.length ?? 0) > 0) {
          actualTriggerName = rawUnquotedTrigger;
          schemaPrefix = null;
        }
      }

      const checkQuery = schemaPrefix
        ? schemaPrefix.toLowerCase() === "temp"
          ? `SELECT 'temp' as schema_name, tbl_name FROM sqlite_temp_master WHERE type='trigger' AND name=? COLLATE NOCASE`
          : `SELECT '${schemaPrefix.replace(/'/g, "''")}' as schema_name, tbl_name FROM ${quoteSingleIdentifier(schemaPrefix)}.sqlite_master WHERE type='trigger' AND name=? COLLATE NOCASE`
        : buildAllSchemasQuery();
      const queryParams = schemaPrefix ? [actualTriggerName] : Array.from({ length: schemas.length }, () => actualTriggerName);

      let triggerCheck;
      try {
        triggerCheck = await adapter.executeReadQuery(checkQuery, queryParams);
      } catch (error: unknown) {
        if (error instanceof Error && (error.message.includes(".sqlite_master' not found") || error.message.includes(".sqlite_master"))) {
          return formatHandlerError(
            new ResourceNotFoundError(`Schema '${schemaPrefix}' does not exist or is not attached`, "SCHEMA_NOT_FOUND", {
              resourceType: "schema",
              resourceName: String(schemaPrefix),
            }),
          );
        }
        return formatHandlerError(error);
      }
      if ((triggerCheck.rows?.length ?? 0) === 0 && schemaPrefix !== null) {
        const literalRes = await adapter.executeReadQuery(
          buildAllSchemasQuery(),
          Array.from({ length: schemas.length }, () => rawUnquotedTrigger),
        );
        if ((literalRes.rows?.length ?? 0) > 0) {
          triggerCheck = literalRes;
          actualTriggerName = rawUnquotedTrigger;
          schemaPrefix = null;
        }
      }

      const rows = triggerCheck.rows ?? [];
      const triggerExists = rows.length > 0;
      const selectedRow = rows.find((r) => rowString(r, "schema_name").toLowerCase() === "temp") ?? rows[0];
      const resolvedSchema = schemaPrefix ?? (triggerExists && selectedRow ? rowString(selectedRow, "schema_name") : null);

      if (triggerExists && selectedRow) {
        const targetTblName = rowString(selectedRow, "tbl_name");
        if (isSpatialiteSystemTable(targetTblName)) {
          return formatHandlerError(
            new ValidationError(`Cannot drop system trigger '${input.name}'`, "SYSTEM_TRIGGER_PROTECTED"),
          );
        }
      }

      if (!triggerExists) {
        if (input.ifExists) {
          return {
            success: true,
            message: `Trigger '${input.name}' does not exist (no changes made)`,
          };
        }
        return formatHandlerError(
          new ResourceNotFoundError(`Trigger '${input.name}' does not exist`, "TRIGGER_NOT_FOUND", {
            suggestion: "Trigger not found. Run sqlite_list_triggers to see available triggers.",
            resourceType: "trigger",
            resourceName: input.name,
          }),
        );
      }

      try {
        const fullTriggerName = resolvedSchema
          ? `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(actualTriggerName)}`
          : quoteSingleIdentifier(actualTriggerName);
        const ifExistsClause = input.ifExists ? "IF EXISTS " : "";
        await adapter.executeQuery(`DROP TRIGGER ${ifExistsClause}${fullTriggerName}`);

        return {
          success: true,
          message: `Trigger '${input.name}' dropped successfully`,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
