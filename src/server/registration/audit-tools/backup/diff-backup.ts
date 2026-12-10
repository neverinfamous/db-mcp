import type {
  McpServer,
  ToolCallback,
  ToolStructuredContent,
} from "@modelcontextprotocol/server";
import type { DatabaseAdapter } from "../../../../adapters/database-adapter.js";
import type { AuditInterceptor } from "../../../../audit/interceptor.js";
import type { BackupManager } from "../../../../audit/backup-manager.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  AuditDiffBackupOutputSchema,
  AuditDiffBackupSchema,
  AuditDiffBackupValidationSchema,
} from "../../../schemas/audit-admin.js";
import { stripSqlComments } from "../../../../utils/sql-comments.js";
import { unquoteIdentifier } from "../../../../utils/identifiers-quoting.js";
import { toSDK } from "../../../../utils/annotations.js";
import { withToolMetrics } from "../../metrics-wrapper.js";
import { readDdlToken } from "../ddl-scanner.js";
import {
  assertAuditToolScope,
  formatAuditToolError,
  formatAuditToolSuccess,
  parseSanitizedAuditOutput,
  redactSqlLiterals,
  splitSqlStatements,
  type AuditToolJsonResponse,
} from "../helpers.js";

type AuditDiffBackupOutput = ToolStructuredContent<
  typeof AuditDiffBackupOutputSchema
>;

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
  return Boolean(obj) && typeof obj === "object";
}

interface ParsedObjectDef {
  name: string;
  type: string;
  sql: string;
}

const DDL_OBJECT_TYPES = new Set(["TABLE", "INDEX", "VIEW", "TRIGGER"]);

function parseCreateDdlHeader(
  cleanSql: string,
): { type: string; name: string } | null {
  let tok = readDdlToken(cleanSql, 0);
  if (tok?.upper !== "CREATE") return null;
  tok = readDdlToken(cleanSql, tok.nextPos);
  if (tok?.upper === "VIRTUAL") tok = readDdlToken(cleanSql, tok.nextPos);
  if (tok?.upper === "TEMP" || tok?.upper === "TEMPORARY") {
    tok = readDdlToken(cleanSql, tok.nextPos);
  }
  if (tok?.upper === "UNIQUE") tok = readDdlToken(cleanSql, tok.nextPos);
  if (!tok || !DDL_OBJECT_TYPES.has(tok.upper)) return null;
  const type = tok.upper.toLowerCase();
  tok = readDdlToken(cleanSql, tok.nextPos);
  if (tok?.upper === "IF") {
    const notTok = readDdlToken(cleanSql, tok.nextPos);
    const existsTok = notTok ? readDdlToken(cleanSql, notTok.nextPos) : null;
    if (notTok?.upper === "NOT" && existsTok?.upper === "EXISTS") {
      tok = readDdlToken(cleanSql, existsTok.nextPos);
    }
  }
  if (!tok) return null;
  let identText = tok.text;
  let cursor = tok.nextPos;
  // Unquoted SQLite identifiers may contain '$' (which readDdlToken splits on).
  if (
    !identText.startsWith('"') &&
    !identText.startsWith("`") &&
    !identText.startsWith("[") &&
    !identText.startsWith("'")
  ) {
    while (cursor < cleanSql.length && /[A-Za-z0-9_$]/.test(cleanSql[cursor] ?? "")) {
      identText += cleanSql[cursor] ?? "";
      cursor++;
    }
  }
  const afterName = readDdlToken(cleanSql, cursor);
  if (afterName?.text === ".") {
    tok = readDdlToken(cleanSql, afterName.nextPos);
    if (!tok) return null;
    identText = tok.text;
    let subCursor = tok.nextPos;
    if (
      !identText.startsWith('"') &&
      !identText.startsWith("`") &&
      !identText.startsWith("[") &&
      !identText.startsWith("'")
    ) {
      while (subCursor < cleanSql.length && /[A-Za-z0-9_$]/.test(cleanSql[subCursor] ?? "")) {
        identText += cleanSql[subCursor] ?? "";
        subCursor++;
      }
    }
  }
  const name = unquoteIdentifier(identText);
  return name !== "" ? { type, name } : null;
}

function parseSnapshotDdlObjects(
  snapshotDdl: string,
): Map<string, ParsedObjectDef> {
  const snapshotObjects = new Map<string, ParsedObjectDef>();
  const statements = splitSqlStatements(snapshotDdl);

  for (const stmt of statements) {
    const clean = stripSqlComments(stmt).trim();
    const parsed = parseCreateDdlHeader(clean);
    if (parsed) {
      snapshotObjects.set(`${parsed.type}:${parsed.name}`, {
        name: parsed.name,
        type: parsed.type,
        sql: stmt,
      });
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
): Promise<AuditToolJsonResponse<AuditDiffBackupOutput>> {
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

    const validated = parseSanitizedAuditOutput(AuditDiffBackupOutputSchema, {
      success: true,
      diffs,
      snapshotTimestamp: snapRec.metadata?.timestamp ?? "",
      snapshotTarget: snapRec.metadata?.target ?? "",
    });
    if (!validated.ok) {
      return validated.error;
    }
    return formatAuditToolSuccess(validated.data);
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
  const handler: ToolCallback<
    typeof AuditDiffBackupSchema,
    typeof AuditDiffBackupOutputSchema
  > = (args) => executeDiffBackup(args, _backupManager, _adaptersMap);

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
      handler,
      auditInterceptor ? () => auditInterceptor : undefined,
    ),
  );
}
