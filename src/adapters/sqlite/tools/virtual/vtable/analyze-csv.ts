import * as path from "node:path";
import * as fs from "node:fs";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnlyFs } from "../../../../../utils/annotations.js";
import {
  formatHandlerError,
  ExtensionNotAvailableError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import { isModuleAvailable, isCsvModuleAvailable } from "../analysis.js";
import { AnalyzeCsvSchemaSchema } from "../../../schemas/virtual.js";
import { AnalyzeCsvSchemaOutputSchema } from "../../../schemas/virtual.js";
import {
  validateSameDirPath,
  assertSafeIoPath,
} from "../../../../../utils/index.js";
import { getAuthContext } from "../../../../../auth/auth-context.js";

export function createAnalyzeCsvSchemaTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_analyze_csv_schema",
    description:
      "Analyze a CSV file structure and infer column types. Uses a temporary virtual table.",
    group: "admin",
    inputSchema: AnalyzeCsvSchemaSchema,
    outputSchema: AnalyzeCsvSchemaOutputSchema,
    requiredScopes: ["admin"],
    annotations: readOnlyFs("Analyze CSV Schema"),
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
              "Admin scope is required for CSV analysis (modifies schema and reads filesystem)",
            code: "AUTHORIZATION_ERROR",
            category: "authorization",
            recoverable: false,
          };
        }
      }

      let tempName: string | undefined;

      try {
        const input = AnalyzeCsvSchemaSchema.parse(params);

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
          const validation = validateSameDirPath(
            input.filePath,
            adapter.getConfiguredPath(),
          );
          if (!validation.valid) {
            throw new ValidationError(
              validation.error || "Security: Path validation failed",
              "SECURITY_ERROR"
            );
          }
        }

        tempName = `_csv_analyze_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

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

        const options = [`filename="${input.filePath.replace(/"/g, '""')}"`];
        if (input.header) {
          options.push(`header=yes`);
        } else {
          options.push(`header=no`);
        }
        if (input.delimiter !== ",") {
          options.push(`delimiter="${input.delimiter.replace(/"/g, '""')}"`);
        }

        try {
          await adapter.executeWriteQuery(
            `CREATE VIRTUAL TABLE temp."${tempName}" USING csv(${options.join(", ")})`,
          );
        } catch (error: unknown) {
          if (error instanceof Error && error.message.includes("vtable constructor failed")) {
            throw new ValidationError("Virtual table construction failed. The CSV file is likely completely empty, has duplicate column headers, or is severely malformed.", "VTABLE_CREATION_FAILED", { cause: error });
          }
          throw error;
        }

        const colResult = await adapter.executeWriteQuery(
          `PRAGMA temp.table_info("${tempName}")`,
        );
        const columnNames = (colResult.rows ?? []).map((row) => {
          const name = row["name"];
          const cid = row["cid"];
          if (typeof name === "string") return name;
          return `col${typeof cid === "number" ? cid : 0}`;
        });

        let sampleResult;
        try {
          sampleResult = await adapter.executeWriteQuery(
            `SELECT * FROM temp."${tempName}" LIMIT ${input.sampleRows}`,
          );
        } catch (error: unknown) {
          if (error instanceof Error && (error.message.includes("SQL logic error") || error.message.includes("CSV error") || error.message.includes("invalid UTF8"))) {
            throw new ValidationError("Failed to parse CSV file: the file may be malformed or use an inconsistent number of columns.", "CSV_PARSE_FAILED", { cause: error });
          }
          throw error;
        }

        const columns = columnNames.map((name) => {
          let nullCount = 0;
          let intCount = 0;
          let floatCount = 0;
          const samples: string[] = [];

          for (const row of sampleResult.rows ?? []) {
            const val = row[name];
            const strVal =
              typeof val === "string" ? val : JSON.stringify(val ?? "");

            if (val === null || strVal === "") {
              nullCount++;
            } else {
              if (samples.length < 3) samples.push(strVal);
              const trimmed = strVal.trim();
              if (/^[+-]?\d+$/.test(trimmed)) {
                try {
                  const bigVal = BigInt(trimmed);
                  if (
                    bigVal >= -9223372036854775808n &&
                    bigVal <= 9223372036854775807n
                  ) {
                    intCount++;
                  }
                } catch {
                  // Exceeds 64-bit signed integer; keep as TEXT
                }
              } else if (
                /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed) &&
                Number.isFinite(Number(trimmed))
              ) {
                floatCount++;
              }
            }
          }

          const total = (sampleResult.rows?.length ?? 0) - nullCount;
          let inferredType = "TEXT";
          if (total > 0) {
            if (intCount === total) inferredType = "INTEGER";
            else if (floatCount === total || intCount + floatCount === total)
              inferredType = "REAL";
          }

          return { name, inferredType, nullCount, sampleValues: samples };
        });

        const stats = fs.statSync(input.filePath);
        const MAX_SIZE_FOR_COUNT = 50 * 1024 * 1024; // 50MB

        let rowCount: number | undefined;

        if (stats.size <= MAX_SIZE_FOR_COUNT) {
          let countResult;
          try {
            countResult = await adapter.executeWriteQuery(
              `SELECT COUNT(*) as cnt FROM temp."${tempName}"`,
            );
          } catch (error: unknown) {
            if (error instanceof Error && (error.message.includes("SQL logic error") || error.message.includes("CSV error") || error.message.includes("invalid UTF8"))) {
              throw new ValidationError("Failed to parse CSV file: the file may be malformed or use an inconsistent number of columns.", "CSV_PARSE_FAILED", { cause: error });
            }
            throw error;
          }

          rowCount =
            typeof countResult.rows?.[0]?.["cnt"] === "number"
              ? countResult.rows[0]["cnt"]
              : 0;
        }

        return {
          success: true,
          hasHeader: input.header,
          rowCount,
          columns,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      } finally {
        if (tempName) {
          try {
            await adapter.executeWriteQuery(`DROP TABLE IF EXISTS temp."${tempName}"`);
          } catch {
            /* ignore */
          }
        }
      }
    },
  };
}
