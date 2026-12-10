import type {
  McpServer,
  ToolCallback,
  ToolStructuredContent,
} from "@modelcontextprotocol/server";
import type { AuditInterceptor } from "../../../../audit/interceptor.js";
import type { BackupManager } from "../../../../audit/backup-manager.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  AuditListBackupsSchema,
  AuditListBackupsValidationSchema,
  AuditListBackupsOutputSchema,
} from "../../../schemas/audit-admin.js";
import { toSDK } from "../../../../utils/annotations.js";
import {
  estimateTokens,
  recordPrecomputedTokenEstimate,
  replaceTrailingTokenEstimate,
} from "../../../../utils/index.js";
import { withToolMetrics } from "../../metrics-wrapper.js";
import {
  assertAuditToolScope,
  formatAuditToolError,
  formatAuditToolSuccess,
  parseSanitizedAuditOutput,
  type AuditToolJsonResponse,
} from "../helpers.js";

type AuditListBackupsOutput = ToolStructuredContent<
  typeof AuditListBackupsOutputSchema
>;

async function executeListBackups(
  args: unknown,
  backupManager: BackupManager,
): Promise<AuditToolJsonResponse<AuditListBackupsOutput>> {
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
    const validated = parseSanitizedAuditOutput(AuditListBackupsOutputSchema, {
      success: true,
      snapshots,
      count: snapshots.length,
      totalCount: total,
    });
    if (!validated.ok) {
      return validated.error;
    }
    const payload = validated.data;
    const withMeta = JSON.stringify(
      { ...payload, _meta: { tokenEstimate: 0 } },
      null,
      2,
    );
    const tokenEstimate = estimateTokens(withMeta, "json");
    const response = formatAuditToolSuccess(
      payload,
      replaceTrailingTokenEstimate(
        withMeta,
        '"tokenEstimate": 0',
        `"tokenEstimate": ${String(tokenEstimate)}`,
      ),
    );
    recordPrecomputedTokenEstimate(response, tokenEstimate);
    return response;
  } catch (error: unknown) {
    return formatAuditToolError({ ...formatHandlerError(error) });
  }
}

export function registerListBackupsTool(
  _server: McpServer,
  _backupManager: BackupManager,
  auditInterceptor?: AuditInterceptor | null,
): void {
  const handler: ToolCallback<
    typeof AuditListBackupsSchema,
    typeof AuditListBackupsOutputSchema
  > = (args) => executeListBackups(args, _backupManager);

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
      handler,
      auditInterceptor ? () => auditInterceptor : undefined,
    ),
  );
}
