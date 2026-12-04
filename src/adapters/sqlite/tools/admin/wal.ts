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
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { createReadonlyViolationResponse } from "../../../../codemode/readonly-context.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  WalCodeModeValidationSchema,
  WalOutputSchema,
  WalSchema,
  WalValidationSchema,
} from "../../schemas/admin.js";
import { rowNumber, rowString } from "../../../../utils/row-accessors.js";
import { validateAdminSchemaIdentifier } from "./helpers.js";
import {
  enrichWalResourceError,
  resolveCodeModeWalInput,
} from "./wal-helpers.js";

async function executeWalModeChange(
  adapter: SqliteAdapter,
  prefix: string,
  targetAction: "enable" | "disable",
  start: number,
): Promise<Record<string, unknown>> {
  const currentResult = await adapter.executeQuery(
    `PRAGMA ${prefix}journal_mode`,
  );
  const previousMode = rowString(
    currentResult.rows?.[0],
    "journal_mode",
    "unknown",
  );
  const desiredMode = targetAction === "enable" ? "wal" : "delete";

  if (previousMode === desiredMode) {
    return {
      success: true,
      message:
        targetAction === "enable"
          ? "WAL mode is already enabled"
          : "Already using default journal mode (DELETE)",
      journalMode: desiredMode,
      previousMode: desiredMode,
      durationMs: Date.now() - start,
    };
  }

  const pragmaVal = targetAction === "enable" ? "WAL" : "DELETE";
  const changeResult = await adapter.rawQuery(
    `PRAGMA ${prefix}journal_mode=${pragmaVal}`,
  );
  const newMode = rowString(changeResult.rows?.[0], "journal_mode", "unknown");

  if (newMode !== desiredMode) {
    if (targetAction === "enable") {
      throw new ValidationError(
        `Failed to enable WAL mode. The database returned journal mode: '${newMode}'. This typically occurs when WAL is not supported by the VFS (e.g., in-memory databases).`,
        "VALIDATION_ERROR",
        { suggestion: "Verify that the database file path supports WAL mode." },
      );
    }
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

async function executeWalCheckpoint(
  adapter: SqliteAdapter,
  prefix: string,
  cleanSchema: string | undefined,
  checkpointMode: "PASSIVE" | "FULL" | "RESTART" | "TRUNCATE",
  start: number,
): Promise<Record<string, unknown>> {
  let currentMode: string;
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
    const modeResult = await adapter.executeQuery("PRAGMA journal_mode");
    currentMode = rowString(modeResult.rows?.[0], "journal_mode", "mixed");
  }

  let checkpointResult;
  try {
    checkpointResult = await adapter.rawQuery(
      `PRAGMA ${prefix}wal_checkpoint(${checkpointMode})`,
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
        message:
          "WAL checkpoint partially completed (blocked by concurrent operations or active transactions)",
        journalMode: currentMode,
        walPages: -1,
        checkpointedPages: -1,
        busy: true,
        durationMs: Date.now() - start,
      };
    }
    throw err;
  }

  const row = checkpointResult.rows?.[0];
  const busy = rowNumber(row, "busy") === 1;
  const walPages = rowNumber(row, "log");
  const checkpointedPages = rowNumber(row, "checkpointed");
  const statusText = busy
    ? "partially completed (blocked by concurrent operations)"
    : "completed";
  const formattedMessage =
    walPages === -1 && checkpointedPages === -1
      ? "WAL checkpoint skipped: no databases are in WAL mode"
      : `WAL checkpoint ${statusText} (${checkpointMode}): ${checkpointedPages}/${walPages} pages checkpointed`;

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
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let resolvedSchema: string | undefined;
      try {
        const start = Date.now();
        // [INVARIANT] Gate Code Mode container/quote/case-folding/snake_case/
        // attached-DB mode fallback heuristics behind context.isCodeMode === true
        // so direct MCP calls validate literally.
        const input = isCodeMode
          ? WalCodeModeValidationSchema.parse(
              await resolveCodeModeWalInput(adapter, params),
            )
          : WalValidationSchema.parse(params);

        if (context.readonly === true && input.action !== "status") {
          return createReadonlyViolationResponse("wal");
        }

        const cleanSchema =
          input.schema !== undefined
            ? validateAdminSchemaIdentifier(input.schema)
            : undefined;
        resolvedSchema = cleanSchema;
        const prefix =
          cleanSchema !== undefined
            ? `${quoteSingleIdentifier(cleanSchema)}.`
            : "";

        switch (input.action) {
          case "status": {
            const result = await adapter.executeQuery(
              `PRAGMA ${prefix}journal_mode`,
            );
            const journalMode = rowString(
              result.rows?.[0],
              "journal_mode",
              "unknown",
            );
            return {
              success: true,
              message: `Current journal mode: ${journalMode}`,
              journalMode,
              durationMs: Date.now() - start,
            };
          }
          case "enable":
          case "disable":
            return await executeWalModeChange(
              adapter,
              prefix,
              input.action,
              start,
            );
          case "checkpoint":
            return await executeWalCheckpoint(
              adapter,
              prefix,
              cleanSchema,
              input.checkpointMode,
              start,
            );
        }
      } catch (error: unknown) {
        const response = formatHandlerError(error);
        enrichWalResourceError(response, params, resolvedSchema);
        return response;
      }
    },
  };
}
