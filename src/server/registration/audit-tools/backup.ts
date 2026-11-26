import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DatabaseAdapter } from "../../../adapters/database-adapter.js";
import type { AuditInterceptor } from "../../../audit/interceptor.js";
import type { BackupManager } from "../../../audit/backup-manager.js";
import type { ToolFilterConfig } from "../../../types/index.js";
import { isToolEnabled } from "../../../filtering/tool-filter.js";
import { logger } from "../../../utils/logger/index.js";
import {
  registerToolScopes,
} from "../../../auth/scopes/enforcement.js";
import { registerToolScope } from "../../../auth/scope-map.js";
import { registerListBackupsTool } from "./backup/list-backups.js";
import { registerGetBackupTool } from "./backup/get-backup.js";
import { registerCleanupTool } from "./backup/cleanup.js";
import { registerDiffBackupTool } from "./backup/diff-backup.js";
import { registerRestoreBackupTool } from "./backup/restore-backup.js";

/**
 * Register audit backup tools for snapshot management.
 */
export function registerAuditBackupTools(
  server: McpServer,
  backupManager: BackupManager | null,
  adaptersMap: Map<string, DatabaseAdapter>,
  auditInterceptor?: AuditInterceptor | null,
  toolFilter?: ToolFilterConfig,
): void {
  if (!backupManager) return;

  const isEnabled = (toolName: string): boolean =>
    !toolFilter || isToolEnabled({ name: toolName, group: "admin" }, toolFilter);

  const registered: string[] = [];
  if (isEnabled("sqlite_audit_list_backups")) {
    registerListBackupsTool(server, backupManager, auditInterceptor);
    registered.push("sqlite_audit_list_backups");
  }
  if (isEnabled("sqlite_audit_get_backup")) {
    registerGetBackupTool(server, backupManager, auditInterceptor);
    registered.push("sqlite_audit_get_backup");
  }
  if (isEnabled("sqlite_audit_cleanup")) {
    registerCleanupTool(server, backupManager, auditInterceptor);
    registered.push("sqlite_audit_cleanup");
  }
  if (isEnabled("sqlite_audit_diff_backup")) {
    registerDiffBackupTool(server, backupManager, adaptersMap, auditInterceptor);
    registered.push("sqlite_audit_diff_backup");
  }
  if (isEnabled("sqlite_audit_restore_backup")) {
    registerRestoreBackupTool(
      server,
      backupManager,
      adaptersMap,
      auditInterceptor,
    );
    registered.push("sqlite_audit_restore_backup");
  }

  if (registered.length === 0) return;

  registerToolScopes(
    new Map(registered.map((toolName) => [toolName, ["admin", "full"]])),
  );
  for (const toolName of registered) {
    registerToolScope(toolName, "admin");
  }

  logger.info(`Registered audit backup tools: ${registered.join(", ")}`, {
    module: "AUDIT",
  });
}
