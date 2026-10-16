import * as path from "node:path";
import * as fs from "node:fs";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { adminFs } from "../../../../../utils/annotations.js";
import {
  InvalidIdentifierError,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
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

        const rawName = input.tableName.trim();
        if (rawName === "" || rawName === "." || rawName.endsWith(".")) {
          throw new InvalidIdentifierError(
            input.tableName,
            "Identifier must be a non-empty string",
          );
        }

        const parsed = parseTableReference(rawName);
        if (parsed.schema !== undefined) {
          if (
            /^(""|''|``|\[\])\./.test(rawName) ||
            (parsed.schema !== "" && parsed.schema.trim() === "")
          ) {
            throw new InvalidIdentifierError(
              input.tableName,
              "Schema name must be a non-empty string",
            );
          }
          if (parsed.table.trim() === "") {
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
          requestedSchema = unquoteIdentifier(input.schema).trim();
          if (requestedSchema === "") {
            throw new InvalidIdentifierError(
              input.schema,
              "Schema name must be a non-empty string",
            );
          }
          quoteSingleIdentifier(requestedSchema);
        }

        if (!path.isAbsolute(input.filePath) && !input.filePath.startsWith("file:")) {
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
            throw new ValidationError(
              pathCheck.error || "Security: Path validation failed",
              "SECURITY_ERROR"
            );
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

        const extractNames = (res: { rows?: Record<string, unknown>[] } | undefined): string[] =>
          res?.rows
            ? res.rows
                .map((row: Record<string, unknown>) =>
                  typeof row["name"] === "string" ? row["name"] : "",
                )
                .filter(Boolean)
            : [];
        const readDbs = await adapter.executeReadQuery("PRAGMA database_list");
        let writeDbNames: string[] = [];
        try {
          const writeDbs = await adapter.executeWriteQuery("PRAGMA database_list");
          writeDbNames = extractNames(writeDbs);
        } catch {
          // Fallback if executeWriteQuery is not mocked for PRAGMA database_list
        }
        const dbNames = Array.from(
          new Set(["main", "temp", ...extractNames(readDbs), ...writeDbNames]),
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
            // Unquoted dotted table name whose prefix is not an attached schema (e.g., "dot.csv", ".leading_dot")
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

        const options: string[] = [
          `filename="${input.filePath.replace(/"/g, '""')}"`,
        ];
        if (input.header) {
          options.push("header=yes");
        } else {
          options.push("header=no");
        }
        if (input.delimiter !== ",") {
          options.push(`delimiter="${input.delimiter.replace(/"/g, '""')}"`);
        }

        const sql = `CREATE VIRTUAL TABLE ${safeTableName} USING csv(${options.join(", ")})`;
        try {
          await adapter.executeWriteQuery(sql);
        } catch (error: unknown) {
          if (
            error instanceof Error &&
            error.message.includes("vtable constructor failed")
          ) {
            throw new ValidationError(
              "Virtual table construction failed. The CSV file is likely completely empty, has duplicate column headers, or is severely malformed.",
              "VTABLE_CREATION_FAILED",
              { cause: error },
            );
          }
          throw error;
        }

        let columns: string[] = [];
        try {
          const pragmaSql = targetSchema
            ? `PRAGMA ${quoteSingleIdentifier(targetSchema)}.table_info(${quoteSingleIdentifier(actualTableName)})`
            : `PRAGMA table_info(${quoteSingleIdentifier(actualTableName)})`;

          const colResult = await adapter.executeWriteQuery(pragmaSql);
          columns = (colResult.rows ?? []).map((row) =>
            typeof row["name"] === "string" ? row["name"] : "",
          );

          await adapter.executeWriteQuery(
            `SELECT * FROM ${safeTableName} LIMIT 100`,
          );
        } catch (error: unknown) {
          try {
            await adapter.executeWriteQuery(
              `DROP TABLE IF EXISTS ${safeTableName}`,
            );
          } catch {
            /* ignore cleanup failure */
          }
          if (
            error instanceof Error &&
            (error.message.includes("SQL logic error") ||
              error.message.includes("CSV error") ||
              error.message.includes("invalid UTF8"))
          ) {
            throw new ValidationError(
              "Failed to parse CSV file: the file may be malformed or use an inconsistent number of columns.",
              "CSV_PARSE_FAILED",
              { cause: error },
            );
          }
          throw error;
        }

        const displayTable =
          requestedSchema !== undefined
            ? parsed.schema !== undefined &&
              parsed.schema !== "" &&
              parsed.schema.toLowerCase() === requestedSchema.toLowerCase()
              ? `${requestedSchema}.${parsed.table}`
              : `${requestedSchema}.${input.tableName}`
            : input.tableName;

        return {
          success: true,
          message: `Created CSV virtual table '${displayTable}'`,
          sql,
          columns,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
