import * as path from "node:path";
import * as fs from "node:fs";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { adminFs } from "../../../../../utils/annotations.js";
import {
  quoteIdentifier,
  validateSameDirPath,
  assertSafeIoPath,
  parseTableReference,
} from "../../../../../utils/index.js";
import {
  formatHandlerError,
  ExtensionNotAvailableError,
  ResourceNotFoundError,
  ValidationError,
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

        const safeTableName = quoteIdentifier(input.tableName);

        if (!path.isAbsolute(input.filePath)) {
          throw new ValidationError(
            `Relative path not supported. Please use an absolute path. Example: ${path.resolve(input.filePath)}`,
            "VALIDATION_ERROR"
          );
        }

        const allowedIoRoots = adapter.getAllowedIoRoots();

        if (allowedIoRoots !== undefined) {
          assertSafeIoPath(input.filePath, allowedIoRoots, true);
        } else {
          // Security: validate filePath is within the same directory as the primary DB
          const pathCheck = validateSameDirPath(
            input.filePath,
            adapter.getConfiguredPath(),
          );
          if (!pathCheck.valid) {
            throw new Error(pathCheck.error); // Will be caught and formatted, but better to use a specific error type if available. Let's use standard Error which formats to GENERIC_ERROR, or we can use ValidationError. Wait, assertSafeIoPath throws Error.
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

        if (!fs.existsSync(input.filePath) || !fs.statSync(input.filePath).isFile()) {
          throw new ResourceNotFoundError(`File not found or is a directory: ${input.filePath}`, "FILE_NOT_FOUND", {
            resourceType: "file",
            resourceName: input.filePath,
            suggestion: "Verify the absolute path exists, is a file, and is readable."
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

        const sql = `CREATE VIRTUAL TABLE ${safeTableName} USING csv(${options.join(", ")})`;
        await adapter.executeWriteQuery(sql);

        const parsed = parseTableReference(input.tableName);
        let pragmaSql = `PRAGMA table_info("${parsed.table.replace(/"/g, '""')}")`;
        if (parsed.schema) {
          pragmaSql = `PRAGMA "${parsed.schema.replace(/"/g, '""')}".table_info("${parsed.table.replace(/"/g, '""')}")`;
        }
        
        const colResult = await adapter.executeWriteQuery(pragmaSql);
        const columns = (colResult.rows ?? []).map((row) =>
          typeof row["name"] === "string" ? row["name"] : "",
        );

        return {
          success: true,
          message: `Created CSV virtual table '${input.tableName}'`,
          sql,
          columns,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
