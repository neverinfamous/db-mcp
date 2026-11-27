import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DatabaseAdapter } from "../../../../adapters/database-adapter.js";
import type { AuditInterceptor } from "../../../../audit/interceptor.js";
import type { BackupManager } from "../../../../audit/backup-manager.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  AuditDiffBackupOutputSchema,
  AuditDiffBackupSchema,
  AuditDiffBackupValidationSchema,
} from "../../../../adapters/sqlite/schemas/admin.js";
import { stripSqlComments } from "../../../../adapters/sqlite-helpers.js";
import { toSDK } from "../../../../utils/annotations.js";
import { sanitizePromptInjection } from "../../../../utils/index.js";
import { withToolMetrics } from "../../metrics-wrapper.js";
import {
  assertAuditToolScope,
  formatAuditToolError,
  formatAuditToolSuccess,
  redactPayloadStrings,
  redactSqlLiterals,
  splitSqlStatements,
  type AuditToolJsonResponse,
} from "../helpers.js";

interface SnapshotRecord {
  ddl?: string;
  metadata?: {
    target?: string;
    timestamp?: string;
  };
}

interface SchemaDiffEntry {
  object: string;
  type: string;
  status: "added" | "removed" | "modified";
  liveDefinition?: string;
  snapshotDefinition?: string;
}

function isSnapshotRecord(obj: unknown): obj is SnapshotRecord {
  return typeof obj === "object" && obj !== null;
}

interface ParsedObjectDef {
  name: string;
  type: string;
  sql: string;
}

const DDL_OBJECT_RE =
  /^CREATE\s+(?:VIRTUAL\s+)?(?:TEMP(?:ORARY)?\s+)?(?:UNIQUE\s+)?(TABLE|INDEX|VIEW|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"((?:""|[^"])+)"|`((?:``|[^`])+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_$]*))/i;

function parseSnapshotDdlObjects(
  snapshotDdl: string,
): Map<string, ParsedObjectDef> {
  const snapshotObjects = new Map<string, ParsedObjectDef>();
  const statements = splitSqlStatements(snapshotDdl);

  for (const stmt of statements) {
    const clean = stripSqlComments(stmt).trim();
    const match = DDL_OBJECT_RE.exec(clean);
    if (match) {
      const type = (match[1] ?? "").toLowerCase();
      const name =
        match[2] !== undefined
          ? match[2].replace(/""/g, '"')
          : match[3] !== undefined
            ? match[3].replace(/``/g, "`")
            : (match[4] ?? match[5] ?? "");
      if (name !== "") {
        snapshotObjects.set(`${type}:${name}`, { name, type, sql: stmt });
      }
    }
  }
  return snapshotObjects;
}

function computeSchemaDiffs(
  liveObjects: Map<string, ParsedObjectDef>,
  snapshotObjects: Map<string, ParsedObjectDef>,
  snapshotTarget: string | undefined,
): SchemaDiffEntry[] {
  const diffs: SchemaDiffEntry[] = [];

  for (const [key, live] of liveObjects) {
    if (live.name === snapshotTarget && !snapshotObjects.has(key)) {
      diffs.push({
        object: live.name,
        type: live.type,
        status: "added",
        liveDefinition: redactSqlLiterals(live.sql),
      });
    }
  }

  for (const [key, snap] of snapshotObjects) {
    const live = liveObjects.get(key);
    if (!live) {
      diffs.push({
        object: snap.name,
        type: snap.type,
        status: "removed",
        snapshotDefinition: redactSqlLiterals(snap.sql),
      });
    } else if (live.sql !== snap.sql) {
      diffs.push({
        object: live.name,
        type: live.type,
        status: "modified",
        liveDefinition: redactSqlLiterals(live.sql),
        snapshotDefinition: redactSqlLiterals(snap.sql),
      });
    }
  }

  return diffs;
}

async function executeDiffBackup(
  args: unknown,
  backupManager: BackupManager,
  adaptersMap: Map<string, DatabaseAdapter>,
): Promise<AuditToolJsonResponse> {
  assertAuditToolScope("sqlite_audit_diff_backup");

  let filename: string;
  try {
    const parsed = AuditDiffBackupValidationSchema.parse(args ?? {});
    filename = parsed.filename;
  } catch (error: unknown) {
    return formatAuditToolError({ ...formatHandlerError(error) });
  }

  let snapshot: Awaited<ReturnType<BackupManager["getSnapshot"]>>;
  try {
    snapshot = await backupManager.getSnapshot(filename);
  } catch (error: unknown) {
    return formatAuditToolError({ ...formatHandlerError(error) });
  }
  if (!snapshot) {
    return formatAuditToolError({
      success: false,
      error: `Snapshot not found: ${filename}`,
      code: "NOT_FOUND",
      category: "resource",
    });
  }

  const adapter = [...adaptersMap.values()][0];
  if (!adapter) {
    return formatAuditToolError({
      success: false,
      error: "No connected adapter available",
      code: "INTERNAL_ERROR",
      category: "internal",
    });
  }

  try {
    const liveResult = await adapter.executeReadQuery(
      "SELECT name, type, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name",
    );
    const liveObjects = new Map<string, ParsedObjectDef>();
    for (const row of liveResult.rows ?? []) {
      const name = String(row["name"]);
      const type = String(row["type"]).toLowerCase();
      liveObjects.set(`${type}:${name}`, {
        name,
        type,
        sql: String(row["sql"]),
      });
    }

    const snapRec: SnapshotRecord = isSnapshotRecord(snapshot)
      ? snapshot
      : { ddl: "" };
    const snapshotObjects = parseSnapshotDdlObjects(snapRec.ddl ?? "");
    const diffs = computeSchemaDiffs(
      liveObjects,
      snapshotObjects,
      snapRec.metadata?.target,
    );

    const redactedResult = redactPayloadStrings({
      success: true,
      diffs,
      snapshotTimestamp: snapRec.metadata?.timestamp ?? "",
      snapshotTarget: snapRec.metadata?.target ?? "",
    });
    const sanitizedResult = sanitizePromptInjection(redactedResult);
    const structured =
      typeof sanitizedResult === "object" && sanitizedResult !== null
        ? { ...sanitizedResult }
        : {};
    return formatAuditToolSuccess(structured);
  } catch (error: unknown) {
    return formatAuditToolError({ ...formatHandlerError(error) });
  }
}

export function registerDiffBackupTool(
  _server: McpServer,
  _backupManager: BackupManager,
  _adaptersMap: Map<string, DatabaseAdapter>,
  auditInterceptor?: AuditInterceptor | null,
): void {
  _server.registerTool(
    "sqlite_audit_diff_backup",
    {
      title: "Diff Audit Backup",
      description:
        "Compare a pre-mutation DDL snapshot against the live database schema. Shows objects that have been added, removed, or modified since the snapshot was taken.",
      inputSchema: AuditDiffBackupSchema,
      outputSchema: AuditDiffBackupOutputSchema,
      annotations: toSDK({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        sensitiveHint: true,
      }),
    },
    withToolMetrics(
      "sqlite_audit_diff_backup",
      (args: unknown) =>
        executeDiffBackup(args, _backupManager, _adaptersMap),
      auditInterceptor ? () => auditInterceptor : undefined,
    ),
  );
}
