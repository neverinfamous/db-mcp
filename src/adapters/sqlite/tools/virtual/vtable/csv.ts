import * as path from "node:path";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { adminFs } from "../../../../../utils/annotations.js";
import {
  sanitizeIdentifier,
  validateSameDirPath,
  assertSafeIoPath,
} from "../../../../../utils/index.js";
import {
  formatHandlerError,
  ExtensionNotAvailableError,
} from "../../../../../utils/errors/index.js";
import { isModuleAvailable, isCsvModuleAvailable } from "../analysis.js";
import { CreateCsvTableSchema } from "../../../schemas/virtual.js";
import { CreateCsvTableOutputSchema } from "../../../schemas/virtual.js";
import { getAuthContext } from "../../../../../auth/auth-context.js";

export function createCsvTableTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_create_csv_table",
    description:
      "Create a virtual table from a CSV file. Requires the csv extension.",
    group: "admin",
    inputSchema: CreateCsvTableSchema,
    outputSchema: CreateCsvTableOutputSchema,
    requiredScopes: ["admin"],
    annotations: adminFs("Create CSV Table"),
    handler: async (params: unknown, _context: RequestContext) => {
      // Enforce admin scope at handler level for defense-in-depth against Code Mode bypass
      const authCtx = getAuthContext();
      if (authCtx?.authenticated) {
        const scopes = authCtx.scopes;
        if (
          Array.isArray(scopes) &&
          !scopes.includes("admin") &&
          !scopes.includes("full")
        ) {
          return {
            success: false,
            error:
              "Admin scope is required for creating CSV tables (modifies schema and reads filesystem)",
            code: "AUTHORIZATION_ERROR",
            category: "authorization",
            recoverable: false,
          };
        }
      }

      try {
        const input = CreateCsvTableSchema.parse(params);

        const safeTableName = sanitizeIdentifier(input.tableName);

        if (!path.isAbsolute(input.filePath)) {
          return {
            success: false,
            error: `Relative path not supported. Please use an absolute path. Example: ${path.resolve(input.filePath)}`,
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          };
        }

        const allowedIoRoots = adapter.getAllowedIoRoots();

        if (allowedIoRoots !== undefined) {
          try {
            assertSafeIoPath(input.filePath, allowedIoRoots, true);
          } catch (error: unknown) {
            return {
              success: false,
              error: error instanceof Error ? error.message : "Security error",
              code: "SECURITY_ERROR",
              category: "security",
              recoverable: false,
            };
          }
        } else {
          // Security: validate filePath is within the same directory as the primary DB
          const pathCheck = validateSameDirPath(
            input.filePath,
            adapter.getConfiguredPath(),
          );
          if (!pathCheck.valid) {
            return {
              success: false,
              error: pathCheck.error,
              code: "SECURITY_ERROR",
              category: "security",
              recoverable: false,
            };
          }
        }

        const { available: csvAvailable } = await isCsvModuleAvailable(adapter);
        if (!csvAvailable) {
          const isWasm = !(await isModuleAvailable(adapter, "rtree"));
          throw new ExtensionNotAvailableError("csv", {
            suggestion: isWasm
              ? "CSV extension not available in WASM mode. Use native SQLite with the csv extension."
              : "CSV extension not available. Load the csv/xsv extension using --csv flag or set CSV_EXTENSION_PATH.",
            details: { wasmLimitation: isWasm },
          });
        }

        const options: string[] = [
          `filename='${input.filePath.replace(/'/g, "''")}'`,
        ];
        if (input.header) {
          options.push("header=yes");
        } else {
          options.push("header=no");
        }
        if (input.delimiter !== ",") {
          options.push(`delimiter='${input.delimiter.replace(/'/g, "''")}'`);
        }
        if (input.columns && input.columns.length > 0) {
          const colDefs = input.columns.map(c => `"${c.replace(/"/g, '""')}"`).join(", ");
          const safeSchema = `CREATE TABLE x(${colDefs})`.replace(/'/g, "''");
          options.push(`schema='${safeSchema}'`);
        }

        const sql = `CREATE VIRTUAL TABLE ${safeTableName} USING csv(${options.join(", ")})`;
        await adapter.executeWriteQuery(sql);

        let pragmaSql = `PRAGMA table_info(${safeTableName})`;
        const parts = input.tableName.split(".");
        if (parts.length > 1 && parts[0] !== undefined) {
          const schema = parts[0].replace(/"/g, '""');
          const table = parts.slice(1).join(".").replace(/"/g, '""');
          pragmaSql = `PRAGMA "${schema}".table_info("${table}")`;
        }
        
        const colResult = await adapter.executeWriteQuery(pragmaSql);
        const columns = (colResult.rows ?? []).map((row) =>
          typeof row["name"] === "string" ? row["name"] : "",
        );

        return {
          success: true,
          message: `Created CSV virtual table '${safeTableName}'`,
          sql,
          columns,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
