import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuditInterceptor } from "../../../../audit/interceptor.js";
import type { BackupManager } from "../../../../audit/backup-manager.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { z } from "zod";
import { AuditGetBackupOutputSchema } from "../../../../adapters/sqlite/schemas/admin.js";
import {
  assertAuditToolScope,
  formatAuditToolError,
  formatAuditToolSuccess,
  redactPayloadStrings,
  type AuditToolJsonResponse,
} from "../helpers.js";
import { toSDK } from "../../../../utils/annotations.js";
import { sanitizePromptInjection } from "../../../../utils/index.js";
import { withToolMetrics } from "../../metrics-wrapper.js";

async function executeGetBackup(
  args: unknown,
  backupManager: BackupManager,
): Promise<AuditToolJsonResponse> {
  assertAuditToolScope("sqlite_audit_get_backup");

  let filename: string;
  try {
    const parsed = z
      .object({ filename: z.string().min(1, "filename is required") })
      .parse(args);
    filename = parsed.filename;
  } catch (error: unknown) {
    return formatAuditToolError({ ...formatHandlerError(error) });
  }

  const snapshot = await backupManager.getSnapshot(filename);
  if (!snapshot) {
    return formatAuditToolError({
      success: false,
      error: `Snapshot not found: ${filename}`,
      code: "NOT_FOUND",
      category: "not_found",
    });
  }

  const redactedResult = redactPayloadStrings({ success: true, ...snapshot });
  const sanitizedResult = sanitizePromptInjection(redactedResult);
  const snapshotStr = JSON.stringify(sanitizedResult, null, 2);
  const structured =
    typeof sanitizedResult === "object" && sanitizedResult !== null
      ? { ...sanitizedResult }
      : {};

  return formatAuditToolSuccess(structured, snapshotStr);
}

export function registerGetBackupTool(
  _server: McpServer,
  _backupManager: BackupManager,
  auditInterceptor?: AuditInterceptor | null,
): void {
  _server.registerTool(
    "sqlite_audit_get_backup",
    {
      title: "Get Audit Backup",
      description:
        "Retrieve a specific pre-mutation DDL snapshot by filename. Returns the full snapshot content including DDL and optional data.",
      inputSchema: z.object({
        filename: z
          .string()
          .default("")
          .describe("Snapshot filename from sqlite_audit_list_backups results"),
      }),
      outputSchema: AuditGetBackupOutputSchema,
      annotations: toSDK({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        sensitiveHint: true,
      }),
    },
    withToolMetrics(
      "sqlite_audit_get_backup",
      (args: unknown) => executeGetBackup(args, _backupManager),
      auditInterceptor ? () => auditInterceptor : undefined,
    ),
  );
}
