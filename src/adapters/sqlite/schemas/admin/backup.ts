import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";

const unwrapSingleCollectionItem = (val: unknown): unknown => {
  if (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]") {
    const arr = Array.from(val as Iterable<unknown>);
    return arr.length === 1 ? arr[0] : val;
  }
  return Array.isArray(val) && val.length === 1 ? (val as unknown[])[0] : val;
};

const unwrapPathQuotes = (rawVal: unknown): unknown => {
  const val = unwrapSingleCollectionItem(rawVal);
  if (typeof val !== "string") return val;
  const t = val.trim();
  const q = t.slice(0, 1);
  const hasBalancedQuotes =
    t.length >= 2 && (q === '"' || q === "'" || q === "`") && t.endsWith(q) && !t.slice(1, -1).includes(q);
  return hasBalancedQuotes ? t.slice(1, -1).trim() : t;
};

const ATTACH_PATH_ALIASES = ["filePath", "file_path", "path", "file", "targetPath", "target_path", "sourcePath", "source_path"] as const;
const ATTACH_SCHEMA_ALIASES = ["schema", "database", "db", "name", "target"] as const;
const DUMP_PATH_ALIASES = [
  "output_path", "targetPath", "target_path", "backupPath", "backup_path",
  "dumpPath", "dump_path", "sqlPath", "sql_path", "exportPath", "export_path",
  "filePath", "file_path", "filepath", "path", "file", "destination", "dest",
] as const;
const DUMP_SCHEMA_ALIASES = ["database", "alias", "db"] as const;

const isNonBlankAliasVal = (v: unknown): boolean => {
  const u = unwrapPathQuotes(v);
  return typeof u === "string" && unquoteIdentifier(u.trim()).trim().length > 0;
};

const isAttachPathLike = (s: string): boolean => {
  const u = String(unwrapPathQuotes(s));
  return s.trim() === "" || u === "" || u.toLowerCase() === ":memory:" || /[\\/.:]/.test(s);
};

const isDumpSchemaLike = (s: string): boolean => {
  const u = String(unwrapPathQuotes(s));
  return u.length > 0 && !u.includes("/") && !u.includes("\\") && !/\.(db|sqlite|sqlite3|sql)$/i.test(u);
};

const isDumpPathLike = (s: string, other?: string): boolean => {
  const u = String(unwrapPathQuotes(s));
  const uOther = other !== undefined ? String(unwrapPathQuotes(other)) : "";
  return u.includes("/") || u.includes("\\") || /\.(db|sqlite|sqlite3|sql)$/i.test(u) || (other !== undefined && !uOther.includes(".") && u.includes("."));
};

const unwrapBackupSchemaInput = (val: unknown, primaryKey: string, secondaryKey?: string): unknown => {
  if (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]") {
    return Object.fromEntries(val as Iterable<[unknown, unknown]>);
  }
  const rawList =
    val instanceof Set || Object.prototype.toString.call(val) === "[object Set]"
      ? Array.from(val as Iterable<unknown>)
      : Array.isArray(val)
        ? (val as unknown[])
        : undefined;
  if (rawList !== undefined) {
    const listVal = rawList.some((x) => x !== null && x !== undefined)
      ? rawList.filter((x) => x !== null && x !== undefined)
      : rawList;
    if (listVal.length === 1) return isRecord(listVal[0]) ? listVal[0] : { [primaryKey]: listVal[0] };
    if (listVal.length >= 2) {
      if (primaryKey === "alias" && secondaryKey === undefined) {
        if (typeof listVal[0] === "string" && typeof listVal[1] === "string") {
          const c0 = unquoteIdentifier(String(unwrapPathQuotes(listVal[0])).trim()).trim();
          const c1 = unquoteIdentifier(String(unwrapPathQuotes(listVal[1])).trim()).trim();
          return { alias: !/^[a-zA-Z_]\w*$/.test(c0) && /^[a-zA-Z_]\w*$/.test(c1) ? listVal[1] : listVal[0] };
        }
        return isRecord(listVal[0])
          ? { ...listVal[0], ...(typeof listVal[1] === "string" && !["alias", ...ATTACH_SCHEMA_ALIASES].some((k) => isNonBlankAliasVal((listVal[0] as Record<string, unknown>)[k])) ? { alias: listVal[1] } : {}) }
          : isRecord(listVal[1]) ? { alias: listVal[0], ...listVal[1] } : { alias: listVal[0] };
      }
      if (secondaryKey !== undefined) {
        if (typeof coerceBoolean(listVal[0]) === "boolean" && typeof listVal[1] === "string") {
          return { [primaryKey]: listVal[1], [secondaryKey]: listVal[0] };
        }
        if (primaryKey === "filepath" && secondaryKey === "alias") {
          if (typeof listVal[0] === "string" && typeof listVal[1] === "string") {
            const c0 = unquoteIdentifier(String(unwrapPathQuotes(listVal[0])).trim()).trim();
            if (/^[a-zA-Z_]\w*$/.test(c0) && isAttachPathLike(listVal[1])) {
              return { alias: listVal[0], filepath: listVal[1], ...(isRecord(listVal[2]) ? listVal[2] : {}) };
            }
          } else if (typeof listVal[0] === "string" && isRecord(listVal[1])) {
            const c0 = unquoteIdentifier(String(unwrapPathQuotes(listVal[0])).trim()).trim();
            const hasAlias = ["alias", ...ATTACH_SCHEMA_ALIASES].some((k) => isNonBlankAliasVal((listVal[1] as Record<string, unknown>)[k]));
            if (/^[a-zA-Z_]\w*$/.test(c0) && !hasAlias) return { alias: listVal[0], ...listVal[1] };
          } else if (isRecord(listVal[0]) && typeof listVal[1] === "string") {
            const hasAlias = ["alias", ...ATTACH_SCHEMA_ALIASES].some((k) => isNonBlankAliasVal((listVal[0] as Record<string, unknown>)[k]));
            return hasAlias ? { ...listVal[0], filepath: listVal[1] } : { ...listVal[0], alias: listVal[1] };
          }
        }
        if (primaryKey === "outputPath" && secondaryKey === "schema") {
          if (typeof listVal[0] === "string" && typeof listVal[1] === "string") {
            if (isDumpSchemaLike(listVal[0]) && isDumpPathLike(listVal[1], listVal[0])) {
              return { schema: listVal[0], outputPath: listVal[1], ...(isRecord(listVal[2]) ? listVal[2] : {}) };
            }
          } else if (typeof listVal[0] === "string" && isRecord(listVal[1])) {
            const hasSchema = ["schema", ...DUMP_SCHEMA_ALIASES].some((k) => isNonBlankAliasVal((listVal[1] as Record<string, unknown>)[k]));
            const hasPath = ["outputPath", ...DUMP_PATH_ALIASES].some((k) => isNonBlankAliasVal((listVal[1] as Record<string, unknown>)[k]));
            if (isDumpSchemaLike(listVal[0]) && !hasSchema && hasPath) return { schema: listVal[0], ...listVal[1] };
          } else if (isRecord(listVal[0]) && typeof listVal[1] === "string") {
            const hasSchema = ["schema", ...DUMP_SCHEMA_ALIASES].some((k) => isNonBlankAliasVal((listVal[0] as Record<string, unknown>)[k]));
            return hasSchema || isDumpPathLike(listVal[1]) ? { ...listVal[0], outputPath: listVal[1] } : { ...listVal[0], schema: listVal[1] };
          }
        }
        return { [primaryKey]: listVal[0], ...(isRecord(listVal[1]) ? listVal[1] : { [secondaryKey]: listVal[1] }) };
      }
    }
  }
  return val;
};

const stripNullAliasFields = (val: unknown, keys: readonly string[], canonicalKey?: string): unknown => {
  if (!isRecord(val)) return val;
  const hasValidCanonical =
    canonicalKey !== undefined &&
    (canonicalKey === "filepath"
      ? typeof val[canonicalKey] === "string" && (val[canonicalKey] === "" || String(unwrapPathQuotes(val[canonicalKey])).length > 0)
      : isNonBlankAliasVal(val[canonicalKey]));
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    const isNullOrUndefined = v === null || v === undefined;
    const isBlankWhenCanonicalPresent =
      hasValidCanonical && typeof v === "string" && (canonicalKey === "filepath" ? String(unwrapPathQuotes(v)).length === 0 : !isNonBlankAliasVal(v));
    if (!(keys.includes(k) && (isNullOrUndefined || isBlankWhenCanonicalPresent))) copy[k] = v;
  }
  return copy;
};

const backupPathField = z.preprocess(
  unwrapPathQuotes,
  z.string().trim().min(1, "Target path cannot be empty").max(1024, "Path exceeds maximum allowed length of 1024 characters"),
);

export const BackupSchema = z.preprocess(
  (val) =>
    stripNullAliasFields(
      resolveAliasesMoved(unwrapBackupSchemaInput(val, "targetPath"), {
        backupPath: "targetPath", outputPath: "targetPath", filePath: "targetPath", filepath: "targetPath",
        path: "targetPath", file: "targetPath", destination: "targetPath", dest: "targetPath",
      }),
      ["backupPath", "outputPath", "filePath", "filepath", "path", "file", "destination", "dest"],
      "targetPath",
    ),
  z
    .object({
      targetPath: backupPathField.describe("Path for backup file"),
      backupPath: backupPathField.optional().describe("Alias for targetPath"),
      outputPath: backupPathField.optional().describe("Alias for targetPath"),
      filePath: backupPathField.optional().describe("Alias for targetPath"),
      filepath: backupPathField.optional().describe("Alias for targetPath"),
      path: backupPathField.optional().describe("Alias for targetPath"),
      file: backupPathField.optional().describe("Alias for targetPath"),
      destination: backupPathField.optional().describe("Alias for targetPath"),
      dest: backupPathField.optional().describe("Alias for targetPath"),
    })
    .strict(),
);

const coerceBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    const lower = String(unwrapPathQuotes(val)).trim().toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on") return true;
    if (lower === "false" || lower === "0" || lower === "no" || lower === "off") return false;
  }
  if (typeof val === "number") return val === 1 ? true : val === 0 ? false : val;
  if (typeof val === "bigint") return val === 1n ? true : val === 0n ? false : val;
  return val;
};

const restorePathField = z.preprocess(
  unwrapPathQuotes,
  z.string().trim().min(1, "Source path cannot be empty").max(1024, "Path exceeds maximum allowed length of 1024 characters"),
);

const RESTORE_PATH_ALIASES = [
  "source_path", "backupPath", "backup_path", "targetPath", "target_path",
  "outputPath", "output_path", "filePath", "file_path", "filepath",
  "path", "file", "source", "from", "backup",
] as const;

export const RestoreSchema = z.preprocess(
  (val) =>
    stripNullAliasFields(
      resolveAliasesMoved(
        unwrapBackupSchemaInput(val, "sourcePath", "allowTriggers"),
        { ...Object.fromEntries(RESTORE_PATH_ALIASES.map((k) => [k, "sourcePath"])), allow_triggers: "allowTriggers" },
      ),
      [...RESTORE_PATH_ALIASES, "allow_triggers"],
      "sourcePath",
    ),
  z
    .object({
      sourcePath: restorePathField.describe("Path to backup file to restore from"),
      backupPath: restorePathField.optional().describe("Alias for sourcePath"),
      targetPath: restorePathField.optional().describe("Alias for sourcePath"),
      outputPath: restorePathField.optional().describe("Alias for sourcePath"),
      filePath: restorePathField.optional().describe("Alias for sourcePath"),
      filepath: restorePathField.optional().describe("Alias for sourcePath"),
      path: restorePathField.optional().describe("Alias for sourcePath"),
      file: restorePathField.optional().describe("Alias for sourcePath"),
      source: restorePathField.optional().describe("Alias for sourcePath"),
      from: restorePathField.optional().describe("Alias for sourcePath"),
      backup: restorePathField.optional().describe("Alias for sourcePath"),
      allowTriggers: z.preprocess(
        coerceBoolean,
        z.boolean().optional().default(false).describe("If true, allows triggers in the backup file to be restored. This is a security risk if the backup file is untrusted."),
      ),
    })
    .strict(),
);

const verifyPathField = z.preprocess(
  unwrapPathQuotes,
  z.string().trim().min(1, "Backup path cannot be empty").max(1024, "Path exceeds maximum allowed length of 1024 characters"),
);

const VERIFY_PATH_ALIASES = [
  "backup_path", "sourcePath", "source_path", "targetPath", "target_path",
  "outputPath", "output_path", "filePath", "file_path", "filepath",
  "path", "file", "source", "backup",
] as const;

export const VerifyBackupSchema = z.preprocess(
  (val) =>
    stripNullAliasFields(
      resolveAliasesMoved(
        unwrapBackupSchemaInput(val, "backupPath"),
        Object.fromEntries(VERIFY_PATH_ALIASES.map((k) => [k, "backupPath"])),
      ),
      VERIFY_PATH_ALIASES,
      "backupPath",
    ),
  z
    .object({
      backupPath: verifyPathField.describe("Path to backup file to verify"),
      sourcePath: verifyPathField.optional().describe("Alias for backupPath"),
      targetPath: verifyPathField.optional().describe("Alias for backupPath"),
      outputPath: verifyPathField.optional().describe("Alias for backupPath"),
      filePath: verifyPathField.optional().describe("Alias for backupPath"),
      filepath: verifyPathField.optional().describe("Alias for backupPath"),
      path: verifyPathField.optional().describe("Alias for backupPath"),
      file: verifyPathField.optional().describe("Alias for backupPath"),
      source: verifyPathField.optional().describe("Alias for backupPath"),
      backup: verifyPathField.optional().describe("Alias for backupPath"),
    })
    .strict(),
);

const attachPathFieldSchema = z.preprocess(
  (rawVal) => {
    const val = unwrapSingleCollectionItem(rawVal);
    if (typeof val === "string") {
      if (val === "") return "";
      const trimmed = val.trim();
      if (trimmed === "") return " ";
      const unquoted = String(unwrapPathQuotes(trimmed));
      if (unquoted === "" && (trimmed === '""' || trimmed === "''" || trimmed === "``")) return "";
      if (unquoted === "") return " ";
      if (unquoted.toLowerCase() === ":memory:") return ":memory:";
      return unquoted;
    }
    return val;
  },
  z
    .string()
    .max(1024, "Path exceeds maximum allowed length of 1024 characters")
    .refine(
      (s) => s === "" || s.trim().length > 0,
      "Database filepath cannot be whitespace-only (use '' for an unnamed temporary database or ':memory:' for in-memory)",
    )
    .transform((s) => s.trim()),
);

const attachedAliasFieldSchema = z.preprocess(
  (rawVal) => {
    const val = unwrapSingleCollectionItem(rawVal);
    return typeof val === "string" ? unquoteIdentifier(String(unwrapPathQuotes(val)).trim()).trim() : val;
  },
  z.string().trim().max(64, "Alias exceeds maximum allowed length of 64 characters").regex(/^[a-zA-Z_]\w*$/, "Alias must start with a letter or underscore and contain only alphanumeric characters"),
);

const normalizeQuotedEmptyAlias = (val: unknown): unknown => {
  if (!isRecord(val)) return val;
  const copy: Record<string, unknown> = { ...val };
  if (typeof copy["alias"] === "string" && !isNonBlankAliasVal(copy["alias"]) && ATTACH_SCHEMA_ALIASES.some((k) => isNonBlankAliasVal(copy[k]))) {
    copy["alias"] = "";
  }
  const fp = copy["filepath"];
  if (
    typeof fp === "string" && fp.length > 0 && String(unwrapPathQuotes(fp)).length === 0 && !['""', "''", "``"].includes(fp.trim()) &&
    ATTACH_PATH_ALIASES.some((k) => typeof copy[k] === "string" && (copy[k] === "" || String(unwrapPathQuotes(copy[k])).length > 0 || ['""', "''", "``"].includes(copy[k].trim())))
  ) {
    Reflect.deleteProperty(copy, "filepath");
  }
  return copy;
};

export const AttachDatabaseSchema = z.preprocess(
  (val) => {
    const resolved = stripNullAliasFields(
      resolveAliasesMoved(
        normalizeQuotedEmptyAlias(unwrapBackupSchemaInput(val, "filepath", "alias")),
        {
          ...Object.fromEntries(ATTACH_PATH_ALIASES.map((k) => [k, "filepath"])),
          ...Object.fromEntries(ATTACH_SCHEMA_ALIASES.map((k) => [k, "alias"])),
        },
      ),
      [...ATTACH_PATH_ALIASES],
      "filepath",
    );
    return stripNullAliasFields(resolved, [...ATTACH_SCHEMA_ALIASES], "alias");
  },
  z
    .object({
      filepath: attachPathFieldSchema.describe("Path to the database file to attach (use '' for unnamed temporary database, or ':memory:' for in-memory)"),
      filePath: attachPathFieldSchema.optional().describe("Alias for filepath"),
      file_path: attachPathFieldSchema.optional().describe("Alias for filepath"),
      path: attachPathFieldSchema.optional().describe("Alias for filepath"),
      file: attachPathFieldSchema.optional().describe("Alias for filepath"),
      targetPath: attachPathFieldSchema.optional().describe("Alias for filepath"),
      target_path: attachPathFieldSchema.optional().describe("Alias for filepath"),
      sourcePath: attachPathFieldSchema.optional().describe("Alias for filepath"),
      source_path: attachPathFieldSchema.optional().describe("Alias for filepath"),
      alias: attachedAliasFieldSchema.describe("Schema alias for the attached database (e.g., 'analytics')"),
      schema: attachedAliasFieldSchema.optional().describe("Alias for alias"),
      database: attachedAliasFieldSchema.optional().describe("Alias for alias"),
      db: attachedAliasFieldSchema.optional().describe("Alias for alias"),
      name: attachedAliasFieldSchema.optional().describe("Alias for alias"),
      target: attachedAliasFieldSchema.optional().describe("Alias for alias"),
    })
    .strict(),
);

export const DetachDatabaseSchema = z.preprocess(
  (val) => {
    const resolved = stripNullAliasFields(
      resolveAliasesMoved(
        normalizeQuotedEmptyAlias(unwrapBackupSchemaInput(val, "alias")),
        Object.fromEntries(ATTACH_SCHEMA_ALIASES.map((k) => [k, "alias"])),
      ),
      [...ATTACH_SCHEMA_ALIASES],
      "alias",
    );
    if (!isRecord(resolved)) return resolved;
    const copy: Record<string, unknown> = { ...resolved };
    for (const k of ["filepath", ...ATTACH_PATH_ALIASES]) {
      if (copy["alias"] !== undefined || copy[k] === null || copy[k] === undefined) {
        Reflect.deleteProperty(copy, k);
      }
    }
    return copy;
  },
  z
    .object({
      alias: attachedAliasFieldSchema.describe("Schema alias of the database to detach (cannot be 'main' or 'temp')"),
      schema: attachedAliasFieldSchema.optional().describe("Alias for alias"),
      database: attachedAliasFieldSchema.optional().describe("Alias for alias"),
      db: attachedAliasFieldSchema.optional().describe("Alias for alias"),
      name: attachedAliasFieldSchema.optional().describe("Alias for alias"),
      target: attachedAliasFieldSchema.optional().describe("Alias for alias"),
    })
    .strict(),
);

const dumpPathField = z.preprocess(
  unwrapPathQuotes,
  z.string().trim().min(1, "Output path cannot be empty").max(1024, "Path exceeds maximum allowed length of 1024 characters"),
);

const dumpSchemaField = z.preprocess(
  unwrapSingleCollectionItem,
  z.string().trim().min(1, "Schema cannot be empty").max(100, "Schema name exceeds maximum allowed length of 100 characters"),
);

export const SqlDumpSchema = z.preprocess(
  (rawVal) => {
    const unwrapped = unwrapBackupSchemaInput(rawVal, "outputPath", "schema");
    const val =
      isRecord(unwrapped) &&
      typeof unwrapped["schema"] === "string" &&
      !isNonBlankAliasVal(unwrapped["schema"]) &&
      DUMP_SCHEMA_ALIASES.some((k) => isNonBlankAliasVal(unwrapped[k]))
        ? { ...unwrapped, schema: "" }
        : unwrapped;
    const resolved = stripNullAliasFields(
      resolveAliasesMoved(val, {
        ...Object.fromEntries(DUMP_PATH_ALIASES.map((k) => [k, "outputPath"])),
        ...Object.fromEntries(DUMP_SCHEMA_ALIASES.map((k) => [k, "schema"])),
      }),
      DUMP_PATH_ALIASES,
      "outputPath",
    );
    if (!isRecord(resolved)) return resolved;
    const copy = stripNullAliasFields(resolved, DUMP_SCHEMA_ALIASES, "schema");
    if (isRecord(copy) && copy["schema"] === null) {
      copy["schema"] = undefined;
    }
    return copy;
  },
  z
    .object({
      schema: dumpSchemaField.optional().describe("Specific schema to dump (e.g., 'main', 'temp', or an attached database name). Defaults to main."),
      database: dumpSchemaField.optional().describe("Alias for schema"),
      alias: dumpSchemaField.optional().describe("Alias for schema"),
      db: dumpSchemaField.optional().describe("Alias for schema"),
      outputPath: dumpPathField.describe("Absolute path where the SQL text dump file will be written (e.g. '/path/to/dump.sql')"),
      targetPath: dumpPathField.optional().describe("Alias for outputPath"),
      backupPath: dumpPathField.optional().describe("Alias for outputPath"),
      dumpPath: dumpPathField.optional().describe("Alias for outputPath"),
      sqlPath: dumpPathField.optional().describe("Alias for outputPath"),
      exportPath: dumpPathField.optional().describe("Alias for outputPath"),
      filePath: dumpPathField.optional().describe("Alias for outputPath"),
      filepath: dumpPathField.optional().describe("Alias for outputPath"),
      path: dumpPathField.optional().describe("Alias for outputPath"),
      file: dumpPathField.optional().describe("Alias for outputPath"),
      destination: dumpPathField.optional().describe("Alias for outputPath"),
      dest: dumpPathField.optional().describe("Alias for outputPath"),
    })
    .strict(),
);

export const BackupOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  path: z.string().optional(),
  sizeBytes: z.number().optional(),
  durationMs: z.number().optional(),
  wasmLimitation: z.boolean().optional(),
  note: z.string().optional(),
}).extend(ErrorResponseFields.shape);

export const SqlDumpOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  path: z.string().optional(),
  durationMs: z.number().optional(),
  wasmLimitation: z.boolean().optional(),
}).extend(ErrorResponseFields.shape);

export const RestoreOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  sourcePath: z.string().optional(),
  durationMs: z.number().optional(),
  wasmLimitation: z.boolean().optional(),
  skippedTables: z.array(z.string()).optional(),
  note: z.string().optional(),
}).extend(ErrorResponseFields.shape);

export const VerifyBackupOutputSchema = z.object({
  success: z.boolean(),
  valid: z.boolean().optional(),
  pageCount: z.number().optional(),
  pageSize: z.number().optional(),
  integrity: z.enum(["ok", "errors_found"]).optional(),
  messages: z.array(z.string()).optional(),
  message: z.string().optional(),
  wasmLimitation: z.boolean().optional(),
  backupPath: z.string().optional(),
}).extend(ErrorResponseFields.shape);

export const AttachDatabaseOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  alias: z.string().optional(),
  filepath: z.string().optional(),
  wasmLimitation: z.boolean().optional(),
}).extend(ErrorResponseFields.shape);

export const DetachDatabaseOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  alias: z.string().optional(),
}).extend(ErrorResponseFields.shape);

export type BackupInput = z.infer<typeof BackupSchema>;
export type RestoreInput = z.infer<typeof RestoreSchema>;
export type VerifyBackupInput = z.infer<typeof VerifyBackupSchema>;
export type AttachDatabaseInput = z.infer<typeof AttachDatabaseSchema>;
export type DetachDatabaseInput = z.infer<typeof DetachDatabaseSchema>;

