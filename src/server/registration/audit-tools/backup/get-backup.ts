import type {
  McpServer,
  ToolCallback,
  ToolStructuredContent,
} from "@modelcontextprotocol/server";
import type { AuditInterceptor } from "../../../../audit/interceptor.js";
import type { BackupManager } from "../../../../audit/backup-manager.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  AuditGetBackupOutputSchema,
  AuditGetBackupSchema,
  AuditGetBackupValidationSchema,
} from "../../../schemas/audit-admin.js";
import {
  assertAuditToolScope,
  formatAuditToolError,
  formatAuditToolSuccess,
  parseSanitizedAuditOutput,
  type AuditToolJsonResponse,
} from "../helpers.js";
import { toSDK } from "../../../../utils/annotations.js";
import { withToolMetrics } from "../../metrics-wrapper.js";

type AuditGetBackupOutput = ToolStructuredContent<
  typeof AuditGetBackupOutputSchema
>;

async function executeGetBackup(
  args: unknown,
  backupManager: BackupManager,
): Promise<AuditToolJsonResponse<AuditGetBackupOutput>> {
  assertAuditToolScope("sqlite_audit_get_backup");

  let filename: string;
  try {
    const parsed = AuditGetBackupValidationSchema.parse(args ?? {});
    filename = parsed.filename;
  } catch (error: unknown) {
    return formatAuditToolError({ ...formatHandlerError(error) });
  }

  try {
    const snapshot = await backupManager.getSnapshot(filename);
    if (!snapshot) {
      return formatAuditToolError({
        success: false,
        error: `Snapshot not found: ${filename}`,
        code: "NOT_FOUND",
        category: "resource",
      });
    }

    const validated = parseSanitizedAuditOutput(AuditGetBackupOutputSchema, {
      success: true,
      ...snapshot,
    });
    if (!validated.ok) {
      return validated.error;
    }

    return formatAuditToolSuccess(
      validated.data,
      JSON.stringify(validated.data, null, 2),
    );
  } catch (error: unknown) {
    return formatAuditToolError({ ...formatHandlerError(error) });
  }
}

export function registerGetBackupTool(
  _server: McpServer,
  _backupManager: BackupManager,
  auditInterceptor?: AuditInterceptor | null,
): void {
  const handler: ToolCallback<
    typeof AuditGetBackupSchema,
    typeof AuditGetBackupOutputSchema
  > = (args) => executeGetBackup(args, _backupManager);

  _server.registerTool(
    "sqlite_audit_get_backup",
    {
      title: "Get Audit Backup",
      description:
        "Retrieve a specific pre-mutation DDL snapshot by filename. Returns the full snapshot content including DDL and optional data.",
      inputSchema: AuditGetBackupSchema,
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
      handler,
      auditInterceptor ? () => auditInterceptor : undefined,
    ),
  );
}
