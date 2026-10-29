/**
 * Pragma and Settings Tools
 *
 * SQLite pragma queries, settings management, and data insights.
 */

import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { admin, adminFs, readOnly } from "../../../../utils/annotations.js";
import {
  validateSameDirPath,
  assertSafeIoPath,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { formatHandlerError, ValidationError, ResourceNotFoundError, PermissionError } from "../../../../utils/errors/index.js";
import { rowNumber, rowString } from "../../../../utils/row-accessors.js";

import {
  PragmaDatabaseListOutputSchema,
  PragmaOptimizeOutputSchema,
  PragmaSettingsOutputSchema,
  PragmaTableInfoOutputSchema,
  AttachDatabaseOutputSchema,
  DetachDatabaseOutputSchema,
} from "../../schemas/admin.js";
import {
  PragmaDatabaseListSchema,
  PragmaOptimizeSchema,
  PragmaSettingsSchema,
  PragmaTableInfoSchema,
  AttachDatabaseSchema,
  DetachDatabaseSchema,
} from "../../schemas/admin.js";
import {
  ALLOWED_WRITE_PRAGMAS,
  SENSITIVE_PRAGMAS,
  ALLOWED_EMPTY_PRAGMAS,
  getPragmaValue,
  validateAndFormatPragmaValue,
  resolveAdminTarget,
  validateAdminSchemaIdentifier,
  getAttachedDatabaseNames,
  enrichAdminResourceError,
} from "./helpers.js";

const stripBalancedPragmaQuotes = (part: string): string => {
  const t = part.trim();
  if (t.length < 2) return t;
  if (
    (t.startsWith('"') && t.endsWith('"') && !t.slice(1, -1).includes('"')) ||
    (t.startsWith("'") && t.endsWith("'") && !t.slice(1, -1).includes("'")) ||
    (t.startsWith("`") && t.endsWith("`") && !t.slice(1, -1).includes("`")) ||
    (t.startsWith("[") &&
      t.endsWith("]") &&
      !t.slice(1, -1).includes("[") &&
      !t.slice(1, -1).includes("]"))
  ) {
    return t.slice(1, -1).trim();
  }
  return t;
};

/**
 * List attached databases
 */
export function createPragmaDatabaseListTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_pragma_database_list",
    description: "List all attached databases.",
    group: "admin",
    inputSchema: PragmaDatabaseListSchema,
    outputSchema: PragmaDatabaseListOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Database List"),
    handler: async (_params: unknown, _context: RequestContext) => {
      try {
        PragmaDatabaseListSchema.parse(_params);
        // Use executeQuery (writer connection) instead of executeReadQuery (reader connection)
        // because attached databases are connection-scoped and ATTACH uses the writer.
        const result = await adapter.executeQuery("PRAGMA database_list");
        const rows = result.rows ?? [];
        const n = rows.length;
        const databases: { seq: number; name: string; file: string }[] = [];
        for (let i = 0; i < n; i++) {
          const r = rows[i];
          if (!r) continue;
          let fileName = "";
          if (typeof r["file"] === "string") {
            fileName = r["file"];
          }
          databases.push({
            seq: rowNumber(r, "seq", 0),
            name: rowString(r, "name"),
            file: fileName,
          });
        }

        // Get the user's configured path
        const configuredPath = adapter.getConfiguredPath();

        // Check if internal path differs from configured path (common in WASM mode)
        // Normalize slashes and case for comparison — Windows SQLite returns backslashes and case might differ
        const normalize = (p: string): string =>
          p.replace(/\\/g, "/").toLowerCase();
        const mainDbRow = rows.find((r) => r?.["name"] === "main");
        const isMemory =
          configuredPath === ":memory:" && mainDbRow?.["file"] === "";
        const internalPathDiffers =
          !isMemory &&
          configuredPath !== undefined &&
          mainDbRow !== undefined &&
          typeof mainDbRow["file"] === "string" &&
          normalize(mainDbRow["file"]) !== normalize(configuredPath);

        return {
          success: true,
          databases,
          configuredPath,
          note: internalPathDiffers
            ? "Internal file paths shown above are WASM virtual filesystem paths. The actual database is located elsewhere."
            : undefined,
        };
      } catch (error: unknown) {
        const response = formatHandlerError(error);
        enrichAdminResourceError(response, _params);
        return response;
      }
    },
  };
}

/**
 * Run PRAGMA optimize
 */
export function createPragmaOptimizeTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_pragma_optimize",
    description: "Run PRAGMA optimize to update query planner statistics",
    group: "admin",
    inputSchema: PragmaOptimizeSchema,
    outputSchema: PragmaOptimizeOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("PRAGMA Optimize"),
    handler: async (_params: unknown, _context: RequestContext) => {
      try {
        const input = PragmaOptimizeSchema.parse(_params);
        const start = Date.now();

        const cleanSchema =
          input.schema !== undefined
            ? validateAdminSchemaIdentifier(input.schema)
            : undefined;

        if (
          cleanSchema !== undefined &&
          cleanSchema.toLowerCase() !== "main" &&
          cleanSchema.toLowerCase() !== "temp"
        ) {
          const dbNames = await getAttachedDatabaseNames(adapter);
          if (
            !dbNames.some((n) => n.toLowerCase() === cleanSchema.toLowerCase())
          ) {
            throw new ResourceNotFoundError(
              `Database '${cleanSchema}' not found`,
              "DATABASE_NOT_FOUND",
              {
                resourceType: "database",
                resourceName: cleanSchema,
                suggestion:
                  "Specify 'main', 'temp', or an attached database alias from sqlite_pragma_database_list.",
              },
            );
          }
        }

        const prefix =
          cleanSchema !== undefined
            ? `${quoteSingleIdentifier(cleanSchema)}.`
            : "";

        const sql =
          input.mask !== undefined
            ? `PRAGMA ${prefix}optimize(${Math.trunc(input.mask)})`
            : `PRAGMA ${prefix}optimize`;
        const result = await adapter.executeQuery(sql);

        const duration = Date.now() - start;

        const isAnalysis =
          input.mask !== undefined && (Math.trunc(input.mask) & 0x01) !== 0;
        let queries: string[] | undefined;

        if (isAnalysis && result.rows) {
          queries = result.rows.map((r) => String(Object.values(r)[0]));
        }

        return {
          success: true,
          message: isAnalysis
            ? "Optimization analysis complete"
            : "Database optimized",
          durationMs: duration,
          queries,
        };
      } catch (error: unknown) {
        const response = formatHandlerError(error);
        enrichAdminResourceError(response, _params);
        return response;
      }
    },
  };
}

/**
 * Get or set PRAGMA values
 */
export function createPragmaSettingsTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_pragma_settings",
    description: "Get or set a PRAGMA value.",
    group: "admin",
    inputSchema: PragmaSettingsSchema,
    outputSchema: PragmaSettingsOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("PRAGMA Settings"),
    handler: async (_params: unknown, _context: RequestContext) => {
      try {
        const input = PragmaSettingsSchema.parse(_params);
        let targetValue = input.value ?? input.newValue ?? input.val;

        const rawParts = stripBalancedPragmaQuotes(input.pragma).split(".");
        if (rawParts.length > 2) {
          throw new ValidationError(
            "Invalid PRAGMA name",
            "VALIDATION_ERROR",
            {
              suggestion:
                "PRAGMA names must be alphanumeric and underscores only, optionally prefixed with a schema",
            },
          );
        }

        const pragmaParts = rawParts.map(stripBalancedPragmaQuotes);
        for (const part of pragmaParts) {
          if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(part)) {
            throw new ValidationError(
              "Invalid PRAGMA name",
              "VALIDATION_ERROR",
              {
                suggestion:
                  "PRAGMA names must be alphanumeric and underscores only, optionally prefixed with a schema",
              },
            );
          }
        }

        const explicitSchema =
          input.schema !== undefined
            ? validateAdminSchemaIdentifier(input.schema)
            : undefined;

        if (
          pragmaParts.length === 2 &&
          explicitSchema !== undefined &&
          pragmaParts[0] !== undefined &&
          pragmaParts[0].toLowerCase() !== explicitSchema.toLowerCase()
        ) {
          throw new ValidationError(
            `Conflicting schema specifications: '${pragmaParts[0]}' in pragma vs '${explicitSchema}' in schema parameter`,
            "VALIDATION_ERROR",
            {
              suggestion:
                "Specify the schema either in the pragma string or in the schema parameter, not both with different values.",
            },
          );
        }

        let targetSchema =
          explicitSchema ??
          (pragmaParts.length === 2 ? pragmaParts[0] : undefined);
        let cleanPragmaName =
          (pragmaParts.length === 2 ? pragmaParts[1] : pragmaParts[0]) ?? "";
        let basePragmaName = cleanPragmaName.toLowerCase();
        if (pragmaParts.length === 1) {
          if (
            explicitSchema === undefined &&
            typeof targetValue === "string"
          ) {
            let isValidWriteVal = false;
            if (ALLOWED_WRITE_PRAGMAS.has(basePragmaName)) {
              try {
                validateAndFormatPragmaValue(
                  cleanPragmaName,
                  basePragmaName,
                  targetValue,
                );
                isValidWriteVal = true;
              } catch {
                isValidWriteVal = false;
              }
            }
            if (!isValidWriteVal) {
              const strippedVal = stripBalancedPragmaQuotes(targetValue);
              if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(strippedVal)) {
                const dbNames = await getAttachedDatabaseNames(adapter);
                if (
                  dbNames.some(
                    (n) => n.toLowerCase() === strippedVal.toLowerCase(),
                  )
                ) {
                  targetSchema = strippedVal;
                  targetValue = undefined;
                } else if (
                  basePragmaName !== "main" &&
                  basePragmaName !== "temp" &&
                  dbNames.some((n) => n.toLowerCase() === basePragmaName)
                ) {
                  targetSchema = cleanPragmaName;
                  cleanPragmaName = strippedVal;
                  basePragmaName = cleanPragmaName.toLowerCase();
                  targetValue = undefined;
                }
              }
            }
          } else if (
            targetSchema !== undefined &&
            targetSchema.toLowerCase() !== "main" &&
            targetSchema.toLowerCase() !== "temp" &&
            basePragmaName !== "main" &&
            basePragmaName !== "temp" &&
            (targetValue !== undefined ||
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(targetSchema))
          ) {
            const dbNames = await getAttachedDatabaseNames(adapter);
            if (
              !dbNames.some(
                (n) => n.toLowerCase() === targetSchema?.toLowerCase(),
              ) &&
              dbNames.some((n) => n.toLowerCase() === basePragmaName)
            ) {
              const swappedSchema = cleanPragmaName;
              if (
                targetValue !== undefined &&
                typeof targetValue === "string" &&
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                  stripBalancedPragmaQuotes(targetValue),
                )
              ) {
                cleanPragmaName = stripBalancedPragmaQuotes(targetValue);
                basePragmaName = cleanPragmaName.toLowerCase();
                targetValue = input.schema ?? targetSchema;
                targetSchema = swappedSchema;
              } else {
                cleanPragmaName = targetSchema;
                basePragmaName = cleanPragmaName.toLowerCase();
                targetSchema = swappedSchema;
              }
            }
          }
        }
        const canonicalPragma =
          targetSchema !== undefined
            ? `${targetSchema}.${cleanPragmaName}`
            : cleanPragmaName;
        const sqlPragma =
          targetSchema !== undefined
            ? `${quoteSingleIdentifier(targetSchema)}.${cleanPragmaName}`
            : cleanPragmaName;

        if (
          targetValue !== undefined &&
          !ALLOWED_WRITE_PRAGMAS.has(basePragmaName)
        ) {
          throw new PermissionError(
            `Mutating PRAGMA '${canonicalPragma}' is not permitted for security reasons`,
            "SECURITY_ERROR",
            {
              suggestion: "Only a specific allowlist of PRAGMAs can be modified",
            },
          );
        }

        if (
          targetSchema !== undefined &&
          targetSchema.toLowerCase() !== "main" &&
          targetSchema.toLowerCase() !== "temp"
        ) {
          const dbNames = await getAttachedDatabaseNames(adapter);
          if (
            !dbNames.some((n) => n.toLowerCase() === targetSchema.toLowerCase())
          ) {
            throw new ResourceNotFoundError(
              `Database '${targetSchema}' not found`,
              "DATABASE_NOT_FOUND",
              {
                resourceType: "database",
                resourceName: targetSchema,
                suggestion:
                  "Specify 'main', 'temp', or an attached database alias from sqlite_pragma_database_list.",
              },
            );
          }
        }

        const isSensitive = SENSITIVE_PRAGMAS.has(basePragmaName);

        if (targetValue !== undefined) {
          const safeValue = validateAndFormatPragmaValue(
            canonicalPragma,
            basePragmaName,
            targetValue,
          );

          // Get old value first
          const oldResult = await adapter.executeQuery(`PRAGMA ${sqlPragma}`);
          const oldValue = getPragmaValue(oldResult.rows, basePragmaName);

          // skipValidation=true is passed here to bypass the strict regex checks in query-validation.ts
          // which normally block PRAGMA statements. This is safe because we've already enforced
          // an explicit ALLOWED_WRITE_PRAGMAS allowlist and value validation above.
          await adapter.rawQuery(
            `PRAGMA ${sqlPragma} = ${safeValue}`,
            undefined,
          );

          // Verify new value
          const newResult = await adapter.executeQuery(`PRAGMA ${sqlPragma}`);
          const newValue = getPragmaValue(newResult.rows, basePragmaName);

          return {
            success: true,
            pragma: canonicalPragma,
            value: isSensitive ? "[REDACTED]" : newValue,
            oldValue: isSensitive ? "[REDACTED]" : oldValue,
            newValue: isSensitive ? "[REDACTED]" : newValue,
          };
        } else {
          if (isSensitive) {
            return {
              success: true,
              pragma: canonicalPragma,
              value: "[REDACTED]",
            };
          }

          // Just read value
          const result = await adapter
            .executeQuery(`PRAGMA ${sqlPragma}`)
            .catch((readErr: unknown) => {
              const readMsg =
                readErr instanceof Error ? readErr.message : String(readErr);
              if (
                !readMsg.toLowerCase().includes("unknown database") &&
                (readMsg.includes("does not return data") ||
                  readMsg.includes("SQL logic error") ||
                  readMsg.includes("syntax error"))
              ) {
                throw new ValidationError(
                  `Unknown or write-only PRAGMA: '${canonicalPragma}'`,
                  "VALIDATION_ERROR",
                  { suggestion: "Verify the PRAGMA name is correct" },
                );
              }
              throw readErr;
            });
          const value = getPragmaValue(result.rows, basePragmaName);

          // SQLite returns 0 rows for unknown or write-only PRAGMAs
          if (value === undefined && (!result.rows || result.rows.length === 0)) {
            if (!ALLOWED_EMPTY_PRAGMAS.has(basePragmaName)) {
              throw new ValidationError(
                `Unknown or write-only PRAGMA: '${canonicalPragma}'`,
                "VALIDATION_ERROR",
                { suggestion: "Verify the PRAGMA name is correct" },
              );
            }
            return {
              success: true,
              pragma: canonicalPragma,
              value: [],
            };
          }

          return {
            success: true,
            pragma: canonicalPragma,
            value,
          };
        }
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        // Unknown PRAGMAs: better-sqlite3 treats them as statements (no cursor),
        // so executeQuery throws "does not return data"
        const pragmaName =
          typeof _params === "object" && _params !== null
            ? "pragma" in _params && typeof _params.pragma === "string"
              ? _params.pragma.trim()
              : "name" in _params && typeof _params.name === "string"
                ? _params.name.trim()
                : "setting" in _params && typeof _params.setting === "string"
                  ? _params.setting.trim()
                  : "unknown"
            : "unknown";
        if (
          !msg.toLowerCase().includes("unknown database") &&
          (msg.includes("does not return data") ||
            msg.includes("SQL logic error") ||
            msg.includes("syntax error"))
        ) {
          return formatHandlerError(
            new ValidationError(
              `Unknown or write-only PRAGMA: '${pragmaName}'`,
              "VALIDATION_ERROR",
              { suggestion: "Verify the PRAGMA name is correct" },
            ),
          );
        }
        const response = formatHandlerError(error);
        enrichAdminResourceError(response, _params);
        return response;
      }
    },
  };
}

/**
 * Get table column information
 */
export function createPragmaTableInfoTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_pragma_table_info",
    description: "Get detailed column information for a table.",
    group: "admin",
    inputSchema: PragmaTableInfoSchema,
    outputSchema: PragmaTableInfoOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Table Info"),
    handler: async (_params: unknown, _context: RequestContext) => {
      try {
        const input = PragmaTableInfoSchema.parse(_params);

        const { targetSchema, actualTarget, displayTarget } =
          await resolveAdminTarget(adapter, input.table, input.schema);

        let rows: Record<string, unknown>[] = [];
        const quotedTable = `'${actualTarget.replace(/'/g, "''")}'`;

        const queryTableColumns = async (
          schemaClause: string,
          tableExpr: string,
        ): Promise<Record<string, unknown>[]> => {
          try {
            const xinfoResult = await adapter.executeQuery(
              `PRAGMA ${schemaClause}table_xinfo(${tableExpr})`,
            );
            if (xinfoResult.rows !== undefined && xinfoResult.rows.length > 0) {
              return xinfoResult.rows.filter(
                (r) => rowNumber(r, "hidden", 0) !== 1,
              );
            }
          } catch {
            /* fallback to table_info */
          }
          try {
            const infoResult = await adapter.executeQuery(
              `PRAGMA ${schemaClause}table_info(${tableExpr})`,
            );
            return infoResult.rows ?? [];
          } catch {
            return [];
          }
        };

        if (targetSchema !== undefined) {
          const schema = quoteSingleIdentifier(targetSchema);
          rows = await queryTableColumns(`${schema}.`, quotedTable);
        }

        // Fallback to exact match using single identifier (no splitting on dots)
        if (rows.length === 0 && input.schema === undefined) {
          const rawUnquotedTable = unquoteIdentifier(input.table);
          rows = await queryTableColumns(
            "",
            `'${rawUnquotedTable.replace(/'/g, "''")}'`,
          );
        }

        const n = rows.length;
        const columns: { cid: number; name: string; type: string; notNull: boolean; defaultValue: unknown; pk: number }[] = [];
        for (let i = 0; i < n; i++) {
          const r = rows[i];
          if (r) {
            columns.push({
              cid: rowNumber(r, "cid", 0),
              name: rowString(r, "name"),
              type: rowString(r, "type"),
              notNull: rowNumber(r, "notnull", 0) === 1,
              defaultValue: r["dflt_value"],
              pk: rowNumber(r, "pk", 0),
            });
          }
        }

        // If no columns returned, the table likely doesn't exist
        if (columns.length === 0) {
          throw new ResourceNotFoundError(
            `Table '${displayTarget}' not found or has no columns`,
            "TABLE_NOT_FOUND",
            {
              suggestion: "Run sqlite_list_tables to see available tables",
              resourceType: "table",
              resourceName: displayTarget,
            }
          );
        }

        const targetSchemaLower = targetSchema?.toLowerCase();
        const resolvedTableOut =
          input.schema !== undefined &&
          targetSchemaLower !== undefined &&
          targetSchemaLower ===
            unquoteIdentifier(input.table).trim().toLowerCase() &&
          targetSchemaLower !==
            unquoteIdentifier(input.schema).trim().toLowerCase()
            ? actualTarget
            : input.table;

        return {
          success: true,
          table: resolvedTableOut,
          columns,
        };
      } catch (error: unknown) {
        const response = formatHandlerError(error);
        enrichAdminResourceError(response, _params);
        return response;
      }
    },
  };
}

/**
 * Attach an external database
 */
export function createAttachDatabaseTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_attach_database",
    description:
      "Attach an external SQLite database file under a schema alias. The filepath must be within the explicitly authorized ALLOWED_IO_ROOTS, or in the same directory as the primary database if no roots are configured. Use DETACH DATABASE to remove.",
    group: "admin",
    inputSchema: AttachDatabaseSchema,
    outputSchema: AttachDatabaseOutputSchema,
    requiredScopes: ["admin"],
    annotations: adminFs("Attach Database"),
    handler: async (_params: unknown, _context: RequestContext) => {
      try {
        const input = AttachDatabaseSchema.parse(_params);
        //       const queryParams: unknown[] = [];

        // Prevent attaching as 'main' or 'temp'
        const aliasLower = input.alias.toLowerCase();
        if (aliasLower === "main" || aliasLower === "temp") {
          throw new ValidationError(
            `Cannot attach using reserved alias '${input.alias}'`,
            "VALIDATION_ERROR",
            { suggestion: "Choose a different alias for the attached database (e.g., 'archive')" }
          );
        }

        let escapedPath: string;
        let finalResolvedPath: string;
        const allowedIoRoots = adapter.getAllowedIoRoots();

        if (
          input.filepath !== ":memory:" &&
          input.filepath !== "" &&
          !adapter.isNativeBackend()
        ) {
          return {
            ...formatHandlerError(
              new ValidationError(
                "Attach external database not available: file system access is not supported in WASM mode.",
                "VALIDATION_ERROR",
                { suggestion: "You can only attach in-memory databases (filepath='') in WASM mode." }
              )
            ),
            success: false,
            wasmLimitation: true,
          };
        }

        if (input.filepath === ":memory:" || input.filepath === "") {
          escapedPath = input.filepath;
          finalResolvedPath = input.filepath;
        } else if (allowedIoRoots !== undefined) {
          assertSafeIoPath(input.filepath, allowedIoRoots);
          // In attach, we need the raw path or resolved path? It should be passed to sqlite.
          // If they passed a relative path, we resolve it.
          const resolvedPath = resolve(input.filepath);
          escapedPath = resolvedPath.replace(/'/g, "''");
          finalResolvedPath = resolvedPath;
        } else {
          // Security: validate filepath is within the same directory as the primary DB
          const pathCheck = validateSameDirPath(
            input.filepath,
            adapter.getConfiguredPath(),
          );
          if (!pathCheck.valid) {
            throw new ValidationError(
              pathCheck.error,
              "SECURITY_ERROR",
              { suggestion: "Check that the target path is within the allowed IO roots." }
            );
          }

          escapedPath = pathCheck.resolvedPath.replace(/'/g, "''");
          finalResolvedPath = pathCheck.resolvedPath;
        }

        if (input.filepath !== ":memory:" && input.filepath !== "") {
          if (/\.(sql|csv|tsv)$/i.test(finalResolvedPath)) {
            throw new ValidationError(
              "The specified file is not a valid SQLite database (expected .db, .sqlite, or .sqlite3).",
              "INVALID_DATABASE_FILE",
              {
                suggestion:
                  "Ensure the file path points to a valid SQLite database (.db, .sqlite, .sqlite3), or use sqlite_create_csv_table for CSV files.",
              },
            );
          }
          // Pre-validate file exists (ATTACH silently creates an empty DB file on disk for nonexistent paths)
          if (!existsSync(finalResolvedPath)) {
            throw new ResourceNotFoundError(
              `Database file not found: ${input.filepath}`,
              "FILE_NOT_FOUND",
              {
                resourceType: "file",
                resourceName: input.filepath,
                suggestion:
                  "Verify the file path exists and is a valid SQLite database, or use ':memory:' for an in-memory database.",
              },
            );
          }
          if (
            statSync(finalResolvedPath, { throwIfNoEntry: false })?.isDirectory()
          ) {
            throw new ValidationError(
              `Database path must be a file, not a directory: ${input.filepath}`,
              "IS_DIRECTORY",
              {
                suggestion: "Specify a valid SQLite database file path.",
              },
            );
          }
        }
        await adapter.rawQuery(
          `ATTACH DATABASE '${escapedPath}' AS ${quoteIdentifier(input.alias)}`,
        );

        return {
          success: true,
          message: `Database attached as '${input.alias}'`,
          alias: input.alias,
          filepath: finalResolvedPath,
        };
      } catch (error: unknown) {
        const response = formatHandlerError(error);
        enrichAdminResourceError(response, _params);
        return response;
      }
    },
  };
}

/**
 * Detach an attached database
 */
export function createDetachDatabaseTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_detach_database",
    description:
      "Detach a previously attached database by its schema alias. Cannot detach 'main' or 'temp'.",
    group: "admin",
    inputSchema: DetachDatabaseSchema,
    outputSchema: DetachDatabaseOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("Detach Database"),
    handler: async (_params: unknown, _context: RequestContext) => {
      try {
        const input = DetachDatabaseSchema.parse(_params);
        //       const queryParams: unknown[] = [];

        const aliasLower = input.alias.toLowerCase();
        if (aliasLower === "main" || aliasLower === "temp") {
          throw new ValidationError(
            `Cannot detach reserved schema '${input.alias}'`,
            "VALIDATION_ERROR",
            { suggestion: "The 'main' and 'temp' schemas cannot be detached." }
          );
        }

        await adapter.rawQuery(
          `DETACH DATABASE ${quoteIdentifier(input.alias)}`,
        );

        return {
          success: true,
          message: `Database '${input.alias}' detached`,
          alias: input.alias,
        };
      } catch (error: unknown) {
        const response = formatHandlerError(error);
        enrichAdminResourceError(response, _params);
        return response;
      }
    },
  };
}
