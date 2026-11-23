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
import {
  CreateCsvTableCodeModeValidationSchema,
  CreateCsvTableOutputSchema,
  CreateCsvTableSchema,
  CreateCsvTableValidationSchema,
} from "../../../schemas/virtual.js";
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
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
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
        // [INVARIANT] Gate Code Mode container/quote/snake_case/coercion/swapping/
        // outer-quoted splitting heuristics behind context.isCodeMode === true.
        const input = isCodeMode
          ? CreateCsvTableCodeModeValidationSchema.parse(params)
          : CreateCsvTableValidationSchema.parse(params);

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
          isCodeMode &&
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
          const allowLeadingDotSwap =
            isCodeMode &&
            !isQuotedSchema &&
            rawSchema.startsWith(".") &&
            rawSchema !== "." &&
            !rawSchema.endsWith(".");
          if (
            !isQuotedSchema &&
            !allowLeadingDotSwap &&
            (rawSchema.startsWith(".") || rawSchema.endsWith("."))
          ) {
            throw new InvalidIdentifierError(
              input.schema,
              "Schema name cannot start or end with a dot",
            );
          }
          if (!isCodeMode && !isQuotedSchema && rawSchema.includes(".")) {
            throw new InvalidIdentifierError(
              input.schema,
              "Schema name cannot contain unquoted dots",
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

        if (!path.isAbsolute(input.filePath) && !input.filePath.startsWith("file:")) {
          throw new ValidationError(
            `Relative path not supported. Please use an absolute path. Example: ${path.resolve(input.filePath)}`,
            "VALIDATION_ERROR",
            {
              suggestion: `Provide an absolute file path (e.g., '${path.resolve(input.filePath)}').`,
            },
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

        const ext = path.extname(input.filePath).toLowerCase();
        if ([".db", ".sqlite", ".sqlite3", ".sql"].includes(ext)) {
          throw new ValidationError(
            "The specified file is not a CSV or TSV file (expected .csv or .tsv).",
            "INVALID_CSV_FILE",
            {
              suggestion: "Specify a file path ending in .csv or .tsv.",
            },
          );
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

        const hasAttachedSchema = (candidate: string | undefined): boolean =>
          candidate !== undefined &&
          candidate !== "" &&
          dbNames.some((n) => n.toLowerCase() === candidate.toLowerCase());

        let targetSchema: string | undefined;
        let actualTableName: string;
        let displayTable = input.tableName;

        if (requestedSchema !== undefined) {
          const currentSchema = requestedSchema;
          const matchedDb = dbNames.find(
            (n) => n.toLowerCase() === currentSchema.toLowerCase(),
          );
          if (!matchedDb) {
            const swappedDb =
              isCodeMode && parsed.schema === undefined
                ? dbNames.find(
                    (n) => n.toLowerCase() === rawUnquotedTable.toLowerCase(),
                  )
                : undefined;
            if (swappedDb !== undefined) {
              targetSchema = swappedDb;
              const swappedParsed = parseTableReference(currentSchema);
              if (
                swappedParsed.schema !== undefined &&
                swappedParsed.schema !== "" &&
                swappedParsed.schema.toLowerCase() !== swappedDb.toLowerCase() &&
                hasAttachedSchema(swappedParsed.schema)
              ) {
                throw new ValidationError(
                  `Conflicting schema definitions: '${swappedDb}' vs '${swappedParsed.schema}'`,
                  "VALIDATION_ERROR",
                );
              }
              actualTableName =
                swappedParsed.schema?.toLowerCase() === swappedDb.toLowerCase()
                  ? unquoteIdentifier(swappedParsed.table.trim())
                  : currentSchema;
              requestedSchema = swappedDb;
              quoteSingleIdentifier(actualTableName);
              displayTable = `${swappedDb}.${actualTableName}`;
            } else {
              if (
                !isQuotedSchema &&
                (currentSchema.startsWith(".") || currentSchema.endsWith("."))
              ) {
                throw new InvalidIdentifierError(
                  input.schema ?? currentSchema,
                  "Schema name cannot start or end with a dot",
                );
              }
              if (!isQuotedSchema && currentSchema.includes(".")) {
                throw new InvalidIdentifierError(
                  input.schema ?? currentSchema,
                  "Schema name cannot contain unquoted dots",
                );
              }
              throw new ResourceNotFoundError(
                `Database schema '${currentSchema}' not found`,
                "DATABASE_NOT_FOUND",
                {
                  resourceType: "database",
                  resourceName: currentSchema,
                  suggestion:
                    "Verify the attached database schema name via PRAGMA database_list, or use 'main' or 'temp'.",
                },
              );
            }
          } else {
            targetSchema = matchedDb;
            const embeddedQual =
              parsed.schema !== undefined && parsed.schema !== ""
                ? { schema: parsed.schema, table: parsed.table }
                : parsedUnquoted !== undefined &&
                    parsedUnquoted.schema !== "" &&
                    parsedUnquoted.table.trim() !== ""
                  ? parsedUnquoted
                  : undefined;
            if (embeddedQual !== undefined) {
              if (
                embeddedQual.schema.toLowerCase() ===
                currentSchema.toLowerCase()
              ) {
                actualTableName = embeddedQual.table;
                displayTable = `${currentSchema}.${embeddedQual.table}`;
              } else if (hasAttachedSchema(embeddedQual.schema)) {
                throw new ValidationError(
                  `Conflicting schema definitions: '${currentSchema}' vs '${embeddedQual.schema}'`,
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
            // Unquoted dotted table name whose prefix is not an attached schema (e.g., "dot.csv", ".leading_dot")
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
              {
                cause: error,
                suggestion:
                  "Verify the CSV file is non-empty, has unique column headers (or set header: false), and uses valid CSV formatting.",
              },
            );
          }
          throw error;
        }

        const effectiveSchema = targetSchema ?? "main";
        const qualifiedTableName = `${quoteSingleIdentifier(effectiveSchema)}.${quoteSingleIdentifier(actualTableName)}`;
        let columns: string[] = [];
        try {
          const pragmaSql = `PRAGMA ${quoteSingleIdentifier(effectiveSchema)}.table_info(${quoteSingleIdentifier(actualTableName)})`;

          const readColResult = await adapter.executeReadQuery(pragmaSql);
          const colResult =
            readColResult?.rows !== undefined &&
            readColResult.rows.length > 0 &&
            "cid" in (readColResult.rows[0] ?? {})
              ? readColResult
              : await adapter.executeWriteQuery(pragmaSql);
          columns = (colResult.rows ?? []).map((row) =>
            typeof row["name"] === "string" ? row["name"] : "",
          );

          await adapter.executeWriteQuery(
            `SELECT * FROM ${qualifiedTableName} LIMIT 100`,
          );
        } catch (error: unknown) {
          try {
            await adapter.executeWriteQuery(
              `DROP TABLE IF EXISTS ${qualifiedTableName}`,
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
              {
                cause: error,
                suggestion:
                  "Ensure all rows match the header column count, quotes are balanced, and the delimiter matches the file.",
              },
            );
          }
          throw error;
        }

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
