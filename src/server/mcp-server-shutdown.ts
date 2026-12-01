import type { McpServer } from "@modelcontextprotocol/server";
import type { DatabaseAdapter } from "../adapters/database-adapter.js";
import type { AuditLogger } from "../audit/logger.js";
import type { BackupManager } from "../audit/backup-manager.js";
import type { SystemDb } from "../observability/system-db.js";
import { metrics } from "../observability/metrics.js";
import { logger } from "../utils/logger/index.js";

export interface ShutdownResources {
  sessionServers: Set<McpServer>;
  adapters: Map<string, DatabaseAdapter>;
  auditLogger: AuditLogger | null;
  systemDb: SystemDb | null;
  backupManager: BackupManager | null;
}

export type ShutdownStepRunner = (
  stepName: string,
  fn: () => Promise<void> | void,
) => Promise<void>;

export type ShutdownErrorRecorder = (stepName: string, error: unknown) => void;

export async function closeSessionServers(
  sessionServers: Set<McpServer>,
): Promise<void> {
  if (sessionServers.size === 0) return;
  await Promise.allSettled(
    [...sessionServers].map((sessionServer) => sessionServer.close()),
  );
  sessionServers.clear();
}

export async function disconnectAllAdapters(
  adapters: Map<string, DatabaseAdapter>,
  recordError: ShutdownErrorRecorder,
): Promise<void> {
  await Promise.allSettled(
    [...adapters.entries()].map(async ([id, adapter]) => {
      try {
        await adapter.disconnect();
        logger.info(`Disconnected adapter: ${id}`, { module: "SERVER" });
      } catch (error: unknown) {
        recordError(`adapter.disconnect(${id})`, error);
      }
    }),
  );
}

export async function closeAuditAndStorage(
  resources: ShutdownResources,
  runCleanupStep: ShutdownStepRunner,
): Promise<void> {
  if (resources.auditLogger) {
    const auditLogger = resources.auditLogger;
    resources.auditLogger = null;
    await runCleanupStep("auditLogger.close", async () => {
      await auditLogger.close();
      logger.info("Audit logger closed", { module: "AUDIT" });
    });
  }
  await runCleanupStep("metrics.close", () => metrics.close());
  if (resources.systemDb) {
    const systemDb = resources.systemDb;
    resources.systemDb = null;
    await runCleanupStep("systemDb.close", () => {
      systemDb.close();
      logger.info("System database closed", { module: "SYSTEM_DB" });
    });
  }
  if (resources.backupManager) {
    const backupManager = resources.backupManager;
    resources.backupManager = null;
    await runCleanupStep("backupManager.flush", async () => {
      await backupManager.flush();
      logger.info("Backup manager flushed", { module: "AUDIT" });
    });
  }
}
