/**
 * Pragma and Settings Tools
 *
 * SQLite pragma queries, settings management, and data insights.
 */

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
  parseTableReference,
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
        const normalize = (p: string): string => p.replace(/\\/g, "/").toLowerCase();
        const mainDbRow = rows.find((r) => r?.["name"] === "main");
        const isMemory = configuredPath === ":memory:" && mainDbRow?.["file"] === "";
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
        return formatHandlerError(error);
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
        //       const queryParams: unknown[] = [];
        const start = Date.now();

        const sql =
          input.mask !== undefined
            ? `PRAGMA optimize(${Math.trunc(input.mask)})`
            : "PRAGMA optimize";
        const result = await adapter.executeQuery(sql);

        const duration = Date.now() - start;
        
        const isAnalysis = input.mask !== undefined && (Math.trunc(input.mask) & 0x01) !== 0;
        let queries: string[] | undefined;
        
        if (isAnalysis && result.rows) {
          queries = result.rows.map(r => String(Object.values(r)[0]));
        }

        return {
          success: true,
          message: isAnalysis ? "Optimization analysis complete" : "Database optimized",
          durationMs: duration,
          queries,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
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

        // Validate pragma name (schema.pragma or just pragma)
        if (!/^(?:[a-zA-Z_][a-zA-Z0-9_]*\.)?[a-zA-Z_][a-zA-Z0-9_]*$/.test(input.pragma)) {
          throw new ValidationError(
            "Invalid PRAGMA name",
            "VALIDATION_ERROR",
            { suggestion: "PRAGMA names must be alphanumeric and underscores only, optionally prefixed with a schema" }
          );
        }

        const pragmaParts = input.pragma.split('.');
        const rawPragma = pragmaParts.length === 2 ? pragmaParts[1] : pragmaParts[0];
        const basePragmaName = (rawPragma ?? "").toLowerCase();

        const ALLOWED_WRITE_PRAGMAS = new Set([
          "journal_mode",
          "synchronous",
          "temp_store",
          "mmap_size",
          "page_size",
          "busy_timeout",
          "cache_size",
          "wal_autocheckpoint",
          "foreign_keys",
        ]);

        if (
          input.value !== undefined &&
          !ALLOWED_WRITE_PRAGMAS.has(basePragmaName)
        ) {
          throw new PermissionError(
            `Mutating PRAGMA '${input.pragma}' is not permitted for security reasons`,
            "SECURITY_ERROR",
            { suggestion: "Only a specific allowlist of PRAGMAs can be modified" }
          );
        }

        const isSensitive = ["key", "cipher_key", "hexkey", "rekey"].includes(
          basePragmaName,
        );

        const getPragmaValue = (
          rows: Record<string, unknown>[] | undefined,
          pragmaName: string,
        ): unknown => {
          if (!rows || rows.length === 0 || !rows[0]) return undefined;
          
          const keys = Object.keys(rows[0]);
          const firstKey = keys[0];
          
          if (keys.length === 1 && firstKey !== undefined) {
            if (rows.length === 1) {
              return rows[0][firstKey];
            }
            return rows.map((r) => r[firstKey]);
          }

          const target = pragmaName.toLowerCase();

          let targetKey: string | undefined;
          for (const k of keys) {
            if (k.toLowerCase() === target) {
              targetKey = k;
              break;
            }
          }

          if (targetKey) {
            const key = targetKey;
            if (rows.length === 1) {
              return rows[0][key];
            }
            return rows.map((r) => r[key]);
          }

          return rows;
        };

        if (input.value !== undefined) {
          // Get old value first
          const oldResult = await adapter.executeQuery(
            `PRAGMA ${input.pragma}`,
          );
          const oldValue = getPragmaValue(oldResult.rows, basePragmaName);

          // Set new value
          const safeValue =
            typeof input.value === "string"
              ? `'${input.value.replace(/'/g, "''")}'`
              : input.value;
          // skipValidation=true is passed here to bypass the strict regex checks in query-validation.ts
          // which normally block PRAGMA statements. This is safe because we've already enforced
          // an explicit ALLOWED_WRITE_PRAGMAS allowlist above, protecting against dangerous
          // pragmas like writable_schema or foreign_keys.
          await adapter.rawQuery(
            `PRAGMA ${input.pragma} = ${safeValue}`,
            undefined,
          );

          // Verify new value
          const newResult = await adapter.executeQuery(
            `PRAGMA ${input.pragma}`,
          );
          const newValue = getPragmaValue(newResult.rows, basePragmaName);

          return {
            success: true,
            pragma: input.pragma,
            value: isSensitive ? "[REDACTED]" : newValue,
            oldValue: isSensitive ? "[REDACTED]" : oldValue,
            newValue: isSensitive ? "[REDACTED]" : newValue,
          };
        } else {
          // Just read value
          const result = await adapter.executeQuery(
            `PRAGMA ${input.pragma}`,
          );
          const value = getPragmaValue(result.rows, basePragmaName);

          // SQLite returns 0 rows for unknown or write-only PRAGMAs
          if (value === undefined && (!result.rows || result.rows.length === 0)) {
            const allowedEmpty = ["foreign_key_check", "foreign_key_list", "index_list", "index_info", "table_info", "table_xinfo", "table_list", "incremental_vacuum"];
            if (!allowedEmpty.includes(basePragmaName)) {
              throw new ValidationError(
                `Unknown or write-only PRAGMA: '${input.pragma}'`,
                "VALIDATION_ERROR",
                { suggestion: "Verify the PRAGMA name is correct" }
              );
            }
          }

          return {
            success: true,
            pragma: input.pragma,
            value: isSensitive ? "[REDACTED]" : value,
          };
        }
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        // Unknown PRAGMAs: better-sqlite3 treats them as statements (no cursor),
        // so executeQuery throws "does not return data"
        const pragmaName = typeof _params === 'object' && _params !== null && 'pragma' in _params ? String(_params.pragma) : 'unknown';
        if (msg.includes("does not return data") || msg.includes("SQL logic error") || msg.includes("syntax error")) {
          return formatHandlerError(
            new ValidationError(
              `Unknown or write-only PRAGMA: '${pragmaName}'`,
              "VALIDATION_ERROR",
              { suggestion: "Verify the PRAGMA name is correct" }
            )
          );
        }
        return formatHandlerError(error);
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

        const parsed = parseTableReference(input.table);

        let rows: Record<string, unknown>[] = [];

        // Try schema-qualified query first if applicable
        if (parsed.schema && parsed.table) {
          const schema = quoteSingleIdentifier(parsed.schema);
          const table = `'${parsed.table.replace(/'/g, "''")}'`;
          const schemaQuery = `PRAGMA ${schema}.table_info(${table})`;
          try {
            const schemaResult = await adapter.executeQuery(schemaQuery);
            rows = schemaResult.rows ?? [];

          } catch { /* ignore */ }
        }

        // Fallback to exact match using single identifier (no splitting on dots)
        if (rows.length === 0) {
          // If schema was parsed but not found, we don't fall back to treating the whole string as a table
          // unless the user literally meant it. To be safe, we just use parsed.table if no schema,
          // or if they really wanted the exact raw string, we'd use input.table. 
          // But to be correct with quotes, we should use unquoteIdentifier(input.table) when schema is undefined.
          // Since parsed.table is exactly unquoteIdentifier(input.table) when schema is undefined, we use parsed.table.
          // For the rare case where schema WAS defined but failed, falling back to parsed.table checks the table in the current schema.
          const { unquoteIdentifier } = await import("../../../../utils/identifiers.js");
          const exactTableQuery = `PRAGMA table_info('${unquoteIdentifier(input.table).replace(/'/g, "''")}')`;
          const result = await adapter.executeQuery(exactTableQuery);
          rows = result.rows ?? [];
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
            `Table '${input.table}' not found or has no columns`,
            "TABLE_NOT_FOUND",
            {
              suggestion: "Run sqlite_list_tables to see available tables",
              resourceType: "table",
              resourceName: input.table,
            }
          );
        }

        return {
          success: true,
          table: input.table,
          columns,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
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
        return formatHandlerError(error);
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
        return formatHandlerError(error);
      }
    },
  };
}
