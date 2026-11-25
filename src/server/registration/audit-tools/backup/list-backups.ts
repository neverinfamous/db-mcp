import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuditInterceptor } from "../../../../audit/interceptor.js";
import type { BackupManager } from "../../../../audit/backup-manager.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { scopesGrantToolAccess } from "../../../../auth/scopes/enforcement.js";
import { getAuthContext } from "../../../../auth/auth-context.js";
import { InsufficientScopeError } from "../../../../auth/errors.js";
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
import { redactPayloadStrings, type AuditToolJsonResponse } from "../helpers.js";

async function executeListBackups(
  args: unknown,
  backupManager: BackupManager,
): Promise<AuditToolJsonResponse> {
  const authCtx = getAuthContext();
  if (
    authCtx &&
    !scopesGrantToolAccess(authCtx.scopes, "sqlite_audit_list_backups")
  ) {
    throw new InsufficientScopeError(["admin", "full"], authCtx.scopes);
  }
  let parsed;
  try {
    parsed = AuditListBackupsValidationSchema.parse(args ?? {});
  } catch (error: unknown) {
    const structured = formatHandlerError(error);
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(structured, null, 2),
        },
      ],
      isError: true,
      structuredContent: { ...structured },
    };
  }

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
  const tokenEstimate = estimateTokens(
    JSON.stringify(sanitizedResult),
    "json",
  );
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          typeof sanitizedResult === "object" && sanitizedResult !== null
            ? { ...sanitizedResult, _meta: { tokenEstimate } }
            : { _meta: { tokenEstimate } },
          null,
          2,
        ),
      },
    ],
    structuredContent:
      typeof sanitizedResult === "object" && sanitizedResult !== null
        ? { ...sanitizedResult }
        : {},
  };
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
