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
import { createReadonlyViolationResponse } from "../../../../codemode/readonly-context.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  WalCodeModeValidationSchema,
  WalOutputSchema,
  WalSchema,
  WalValidationSchema,
} from "../../schemas/admin.js";
import {
  copySafePlainRecord,
  isMapValue,
  isSetValue,
  isUnknownArray,
  unwrapAdminScalarItem,
} from "../../schemas/admin/backup-analyze-preprocess.js";
import { extractSafeAdminRecord } from "../../schemas/admin/reindex-wal-preprocess.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { rowNumber, rowString } from "../../../../utils/row-accessors.js";
import {
  getAttachedDatabaseNames,
  validateAdminSchemaIdentifier,
} from "./helpers.js";

const VALID_CHECKPOINT_MODES = new Set([
  "PASSIVE",
  "FULL",
  "RESTART",
  "TRUNCATE",
]);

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
        let input;
        if (isCodeMode) {
          // [INVARIANT] Gate Code Mode container/quote/case-folding/snake_case/
          // attached-DB mode fallback heuristics behind context.isCodeMode === true
          // so direct MCP calls validate literally.
          let normalizedParams: unknown = params;
          if (isMapValue(params)) {
            normalizedParams = extractSafeAdminRecord(params);
          } else if (
            isRecord(params) &&
            !Array.isArray(params) &&
            !isSetValue(params)
          ) {
            normalizedParams = extractSafeAdminRecord(params);
          }
          const unwrapSingleStr = (v: unknown): string | undefined => {
            let item: unknown = v;
            if (isSetValue(v)) {
              if (!hasExtraContainerProperties(v, false)) {
                const arr = Array.from(v);
                if (arr.length === 1) {
                  item = arr[0];
                }
              }
            } else if (isUnknownArray(v)) {
              if (!hasExtraContainerProperties(v, true) && v.length === 1) {
                item = v[0];
              }
            }
            return typeof item === "string" && item.trim() !== ""
              ? item
              : undefined;
          };
          if (
            isPlainZeroArgObject(normalizedParams) &&
            Object.getOwnPropertySymbols(normalizedParams).length === 0 &&
            !Object.prototype.hasOwnProperty.call(normalizedParams, "__proto__")
          ) {
            const rawAction =
              ("action" in normalizedParams
                ? unwrapSingleStr(normalizedParams["action"])
                : undefined) ??
              ("operation" in normalizedParams
                ? unwrapSingleStr(normalizedParams["operation"])
                : undefined);
            const hasNonEmptyStr = (obj: object, key: string): boolean => {
              if (!(key in obj)) return false;
              const v: unknown = Reflect.get(obj, key);
              const strVal = unwrapSingleStr(v);
              return strVal !== undefined
                ? true
                : typeof v !== "string" &&
                    !Array.isArray(v) &&
                    !isSetValue(v) &&
                    v !== undefined &&
                    v !== null;
            };
            const hasExplicitSchema =
              hasNonEmptyStr(normalizedParams, "schema") ||
              hasNonEmptyStr(normalizedParams, "database") ||
              hasNonEmptyStr(normalizedParams, "db") ||
              hasNonEmptyStr(normalizedParams, "alias");
            const modeVal =
              "checkpointMode" in normalizedParams
                ? unwrapSingleStr(normalizedParams["checkpointMode"])
                : undefined;
            const snakeModeVal =
              modeVal === undefined && "checkpoint_mode" in normalizedParams
                ? unwrapSingleStr(normalizedParams["checkpoint_mode"])
                : undefined;
            const rawMode =
              modeVal ??
              snakeModeVal ??
              ("mode" in normalizedParams
                ? unwrapSingleStr(normalizedParams["mode"])
                : undefined);
            if (
              rawAction !== undefined &&
              unquoteIdentifier(rawAction.trim()).trim().toLowerCase() ===
                "checkpoint" &&
              !hasExplicitSchema &&
              typeof rawMode === "string"
            ) {
              const cleanCandidate = unquoteIdentifier(rawMode.trim()).trim();
              if (
                cleanCandidate !== "" &&
                !VALID_CHECKPOINT_MODES.has(cleanCandidate.toUpperCase())
              ) {
                const dbNames = await getAttachedDatabaseNames(adapter);
                const matchedDb = dbNames.find(
                  (n) => n.toLowerCase() === cleanCandidate.toLowerCase(),
                );
                if (matchedDb !== undefined) {
                  const clone = copySafePlainRecord(normalizedParams);
                  if (isRecord(clone)) {
                    if (modeVal !== undefined) {
                      Reflect.deleteProperty(clone, "checkpointMode");
                    } else if (snakeModeVal !== undefined) {
                      Reflect.deleteProperty(clone, "checkpoint_mode");
                    } else {
                      Reflect.deleteProperty(clone, "mode");
                    }
                    // Also clear blank/nullish sibling mode keys so
                    // WalCodeModeValidationSchema defaults checkpointMode cleanly.
                    for (const modeKey of [
                      "checkpointMode",
                      "checkpoint_mode",
                      "mode",
                    ]) {
                      if (modeKey in clone) {
                        const unwrapped = unwrapAdminScalarItem(clone[modeKey]);
                        if (
                          unwrapped === null ||
                          unwrapped === undefined ||
                          (typeof unwrapped === "string" &&
                            unwrapped.trim() === "")
                        ) {
                          Reflect.deleteProperty(clone, modeKey);
                        }
                      }
                    }
                    Object.defineProperty(clone, "schema", {
                      value: matchedDb,
                      enumerable: true,
                      writable: true,
                      configurable: true,
                    });
                    normalizedParams = clone;
                  }
                }
              }
            }
          }
          input = WalCodeModeValidationSchema.parse(normalizedParams);
        } else {
          input = WalValidationSchema.parse(params);
        }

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
              const modeResult = await adapter.executeQuery(
                "PRAGMA journal_mode",
              );
              currentMode = rowString(
                modeResult.rows?.[0],
                "journal_mode",
                "mixed",
              );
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
        const pickNonEmptyStr = (obj: object, key: string): string | undefined => {
          if (!(key in obj)) return undefined;
          const v: unknown = Reflect.get(obj, key);
          return typeof v === "string" && v.trim() !== "" ? v : undefined;
        };
        const rawSchema =
          resolvedSchema ??
          (typeof params === "object" && params !== null
            ? pickNonEmptyStr(params, "schema") ??
              pickNonEmptyStr(params, "database") ??
              pickNonEmptyStr(params, "db") ??
              pickNonEmptyStr(params, "alias")
            : undefined);
        if (response.category === "resource") {
          if (rawSchema !== undefined) {
            const clean = unquoteIdentifier(rawSchema).trim();
            if (clean !== "") {
              response.details = {
                ...response.details,
                resourceName: clean,
              };
            }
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
