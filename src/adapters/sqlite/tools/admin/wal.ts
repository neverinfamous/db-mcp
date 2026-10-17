/**
 * WAL Management Tool
 *
 * Manages SQLite Write-Ahead Logging (WAL) mode:
 * check status, enable/disable WAL, and checkpoint.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { admin } from "../../../../utils/annotations.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { WalSchema, WalOutputSchema } from "../../schemas/admin.js";
import { rowNumber, rowString } from "../../../../utils/row-accessors.js";
import { validateAdminSchemaIdentifier } from "./helpers.js";

export function createWalTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_wal",
    description:
      "Manage SQLite Write-Ahead Logging (WAL) mode. WAL improves concurrent read/write performance and is recommended for production databases. Actions: 'status' = check current journal mode, 'enable' = switch to WAL mode, 'disable' = switch back to DELETE (default) mode, 'checkpoint' = force a WAL checkpoint to sync WAL file to database.",
    group: "admin",
    inputSchema: WalSchema,
    outputSchema: WalOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("WAL Management"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const start = Date.now();
        const input = WalSchema.parse(params);

        const cleanSchema =
          input.schema !== undefined
            ? validateAdminSchemaIdentifier(input.schema)
            : undefined;
        const prefix =
          cleanSchema !== undefined
            ? `${quoteSingleIdentifier(cleanSchema)}.`
            : "";

        switch (input.action) {
          case "status": {
            const result = await adapter.executeQuery(
              `PRAGMA ${prefix}journal_mode`,
            );
            const journalMode =
              rowString(result.rows?.[0], "journal_mode", "unknown");

            return {
              success: true,
              message: `Current journal mode: ${journalMode}`,
              journalMode,
              durationMs: Date.now() - start,
            };
          }

          case "enable": {
            // Get current mode first
            const currentResult = await adapter.executeQuery(
              `PRAGMA ${prefix}journal_mode`,
            );
            const previousMode =
              rowString(currentResult.rows?.[0], "journal_mode", "unknown");

            if (previousMode === "wal") {
              return {
                success: true,
                message: "WAL mode is already enabled",
                journalMode: "wal",
                previousMode: "wal",
                durationMs: Date.now() - start,
              };
            }

            // Enable WAL
            const enableResult = await adapter.rawQuery(
              `PRAGMA ${prefix}journal_mode=WAL`,
            );
            const newMode =
              rowString(enableResult.rows?.[0], "journal_mode", "unknown");

            if (newMode !== "wal") {
              throw new ValidationError(
                `Failed to enable WAL mode. The database returned journal mode: '${newMode}'. This typically occurs when WAL is not supported by the VFS (e.g., in-memory databases).`,
                "VALIDATION_ERROR",
                { suggestion: "Verify that the database file path supports WAL mode." }
              );
            }

            return {
              success: true,
              message: `Journal mode changed from '${previousMode}' to '${newMode}'`,
              journalMode: newMode,
              previousMode,
              durationMs: Date.now() - start,
            };
          }

          case "disable": {
            // Get current mode first
            const currentResult = await adapter.executeQuery(
              `PRAGMA ${prefix}journal_mode`,
            );
            const previousMode =
              rowString(currentResult.rows?.[0], "journal_mode", "unknown");

            if (previousMode === "delete") {
              return {
                success: true,
                message: "Already using default journal mode (DELETE)",
                journalMode: "delete",
                previousMode: "delete",
                durationMs: Date.now() - start,
              };
            }

            // Switch to DELETE mode
            const disableResult = await adapter.rawQuery(
              `PRAGMA ${prefix}journal_mode=DELETE`,
            );
            const newMode =
              rowString(disableResult.rows?.[0], "journal_mode", "unknown");

            if (newMode !== "delete") {
              const reason =
                newMode === "memory"
                  ? "In-memory databases always use 'memory' journal mode and do not support file-based DELETE or WAL modes."
                  : "Ensure there are no active connections blocking the change.";
              const suggestion =
                newMode === "memory"
                  ? "Verify that the target database is a file-backed database rather than ':memory:'."
                  : "Close active transactions or connections before disabling WAL.";
              throw new ValidationError(
                `Failed to disable WAL mode. The database returned journal mode: '${newMode}'. ${reason}`,
                "VALIDATION_ERROR",
                { suggestion },
              );
            }

            return {
              success: true,
              message: `Journal mode changed from '${previousMode}' to '${newMode}'`,
              journalMode: newMode,
              previousMode,
              durationMs: Date.now() - start,
            };
          }

          case "checkpoint": {
            let currentMode = "unknown";

            // Only validate journal mode if targeting a specific schema
            if (cleanSchema !== undefined) {
              const modeResult = await adapter.executeQuery(
                `PRAGMA ${prefix}journal_mode`,
              );
              currentMode = rowString(modeResult.rows?.[0], "journal_mode", "unknown");

              if (currentMode !== "wal") {
                throw new ValidationError(
                  `Database '${cleanSchema}' is not in WAL mode (current mode: ${currentMode})`,
                  "VALIDATION_ERROR",
                  {
                    suggestion:
                      "Enable WAL mode first using sqlite_wal({ action: 'enable' }).",
                  },
                );
              }
            } else {
              currentMode = "mixed"; // Since we're targeting all databases, we can't be sure
            }

            // Run checkpoint with specified mode
            let checkpointResult;
            try {
              checkpointResult = await adapter.rawQuery(
                `PRAGMA ${prefix}wal_checkpoint(${input.checkpointMode})`,
              );
            } catch (err: unknown) {
              if (
                typeof err === "object" &&
                err !== null &&
                "code" in err &&
                err.code === "DB_LOCKED"
              ) {
                return {
                  success: true,
                  message: `WAL checkpoint partially completed (blocked by concurrent operations or active transactions)`,
                  journalMode: currentMode,
                  walPages: -1,
                  checkpointedPages: -1,
                  busy: true,
                  durationMs: Date.now() - start,
                };
              }
              throw err;
            }

            // PRAGMA wal_checkpoint returns: busy, log, checkpointed
            const row = checkpointResult.rows?.[0];
            const busy = rowNumber(row, "busy") === 1;
            const walPages = rowNumber(row, "log");
            const checkpointedPages = rowNumber(row, "checkpointed");

            const statusText = busy ? "partially completed (blocked by concurrent operations)" : "completed";
            let formattedMessage = `WAL checkpoint ${statusText} (${input.checkpointMode}): ${checkpointedPages}/${walPages} pages checkpointed`;
            
            if (walPages === -1 && checkpointedPages === -1) {
              formattedMessage = "WAL checkpoint skipped: no databases are in WAL mode";
            }

            return {
              success: true,
              message: formattedMessage,
              journalMode: currentMode,
              walPages,
              checkpointedPages,
              busy,
              durationMs: Date.now() - start,
            };
          }
        }
      } catch (error: unknown) {
        const response = formatHandlerError(error);
        const rawSchema =
          typeof params === "object" && params !== null
            ? "schema" in params && typeof params.schema === "string"
              ? params.schema
              : "database" in params && typeof params.database === "string"
                ? params.database
                : "db" in params && typeof params.db === "string"
                  ? params.db
                  : "alias" in params && typeof params.alias === "string"
                    ? params.alias
                    : undefined
            : undefined;
        if (response.category === "resource") {
          if (rawSchema !== undefined) {
            const clean = unquoteIdentifier(rawSchema).trim();
            response.details = {
              ...response.details,
              resourceName: clean || rawSchema,
            };
          } else if (response.details?.["resourceName"] === "unknown") {
            response.details = {
              ...response.details,
              resourceName: "main",
            };
          }
        }
        return response;
      }
    },
  };
}
