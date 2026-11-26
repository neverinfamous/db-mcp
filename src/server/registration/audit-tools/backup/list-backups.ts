import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuditInterceptor } from "../../../../audit/interceptor.js";
import type { BackupManager } from "../../../../audit/backup-manager.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  AuditListBackupsSchema,
  AuditListBackupsValidationSchema,
  AuditListBackupsOutputSchema,
} from "../../../../adapters/sqlite/schemas/admin.js";
import { toSDK } from "../../../../utils/annotations.js";
import {
  estimateTokens,
  sanitizePromptInjection,
} from "../../../../utils/index.js";
import { withToolMetrics } from "../../metrics-wrapper.js";
import {
  assertAuditToolScope,
  formatAuditToolError,
  formatAuditToolSuccess,
  redactPayloadStrings,
  type AuditToolJsonResponse,
} from "../helpers.js";

async function executeListBackups(
  args: unknown,
  backupManager: BackupManager,
): Promise<AuditToolJsonResponse> {
  assertAuditToolScope("sqlite_audit_list_backups");
  let parsed;
  try {
    parsed = AuditListBackupsValidationSchema.parse(args ?? {});
  } catch (error: unknown) {
    return formatAuditToolError({ ...formatHandlerError(error) });
  }

  try {
    const limit = parsed.limit ?? 10;
    const offset = parsed.offset ?? 0;
    const { snapshots, total } = await backupManager.listSnapshots(
      limit,
      offset,
    );
    const result = {
      success: true,
      snapshots,
      count: snapshots.length,
      totalCount: total,
    };
    const sanitizedResult = sanitizePromptInjection(redactPayloadStrings(result));
    const payload =
      typeof sanitizedResult === "object" && sanitizedResult !== null
        ? { ...sanitizedResult }
        : {};
    const tokenEstimate = estimateTokens(JSON.stringify(payload), "json");
    return formatAuditToolSuccess(
      payload,
      JSON.stringify({ ...payload, _meta: { tokenEstimate } }, null, 2),
    );
  } catch (error: unknown) {
    return formatAuditToolError({ ...formatHandlerError(error) });
  }
}

export function registerListBackupsTool(
  _server: McpServer,
  _backupManager: BackupManager,
  auditInterceptor?: AuditInterceptor | null,
): void {
  _server.registerTool(
    "sqlite_audit_list_backups",
    {
      title: "List Audit Backups",
      description:
        "List pre-mutation DDL snapshots captured before destructive operations. Returns metadata for each snapshot including timestamp, tool, target, and size.",
      inputSchema: AuditListBackupsSchema,
      outputSchema: AuditListBackupsOutputSchema,
      annotations: toSDK({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        sensitiveHint: true,
      }),
    },
    withToolMetrics(
      "sqlite_audit_list_backups",
      (args: unknown) => executeListBackups(args, _backupManager),
      auditInterceptor ? () => auditInterceptor : undefined,
    ),
  );
}
