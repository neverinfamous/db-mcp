import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DatabaseAdapter } from "../../../adapters/database-adapter.js";
import type { AuditInterceptor } from "../../../audit/interceptor.js";
import type { BackupManager } from "../../../audit/backup-manager.js";
import { logger } from "../../../utils/logger/index.js";
import {
  registerToolScopes,
} from "../../../auth/scopes/enforcement.js";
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
): void {
  if (!backupManager) return;
    registerListBackupsTool(server, backupManager, auditInterceptor);
    registerGetBackupTool(server, backupManager, auditInterceptor);
    registerCleanupTool(server, backupManager, auditInterceptor);
    registerDiffBackupTool(server, backupManager, adaptersMap, auditInterceptor);
    registerRestoreBackupTool(server, backupManager, adaptersMap, auditInterceptor);

  // sqlite_audit_list_backups
  // sqlite_audit_get_backup
  // sqlite_audit_cleanup
  // sqlite_audit_diff_backup
  // sqlite_audit_restore_backup
  registerToolScopes(
    new Map([
      ["sqlite_audit_list_backups", ["admin", "full"]],
      ["sqlite_audit_get_backup", ["admin", "full"]],
      ["sqlite_audit_cleanup", ["admin", "full"]],
      ["sqlite_audit_diff_backup", ["admin", "full"]],
      ["sqlite_audit_restore_backup", ["admin", "full"]],
    ]),
  );

  logger.info(
    "Registered audit backup tools: sqlite_audit_list_backups, sqlite_audit_get_backup, sqlite_audit_cleanup, sqlite_audit_diff_backup, sqlite_audit_restore_backup",
    { module: "AUDIT" },
  );
}
