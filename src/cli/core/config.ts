import { z } from "zod";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { cosmiconfigSync } from "cosmiconfig";
import yaml from "yaml";
import { resolveServerConfig } from "./start.js";
import { loadEnvConfig } from "../env.js";
import { isRecord } from "../../utils/type-guards.js";
import {
  AuditConfigSchema,
  BackupConfigSchema,
  DatabaseConfigSchema,
  McpServerConfigSchema,
  OAuthConfigSchema,
} from "../schema.js";
import { isSensitiveConfigKey } from "./redaction.js";

export { isSensitiveConfigKey };

export const ConfigOptionsSchema = z.object({
  config: z
    .string()
    .refine((s) => s.trim().length > 0, "Config path cannot be blank")
    .optional(),
});

export type ConfigOptions = z.infer<typeof ConfigOptionsSchema>;

const FORBIDDEN_CONFIG_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const StrictConfigFileSchema = McpServerConfigSchema.omit({
  audit: true,
  oauth: true,
  databases: true,
})
  .extend({
    $schema: z.string().optional(),
    databases: z.array(DatabaseConfigSchema.strict()).optional(),
    oauth: OAuthConfigSchema.partial().strict().optional(),
    audit: AuditConfigSchema.omit({ backup: true })
      .extend({
        backup: BackupConfigSchema.partial().strict().optional(),
      })
      .partial()
      .strict()
      .optional(),
  })
  .partial()
  .strict();

const WRITABLE_CONFIG_EXTENSIONS = new Set([".json", ".yaml", ".yml"]);

function assertWritableConfigFilepath(filepath: string): void {
  const base = path.basename(filepath).toLowerCase();
  const ext = path.extname(filepath).toLowerCase();
  if (base === "package.json" || !WRITABLE_CONFIG_EXTENSIONS.has(ext)) {
    throw new Error(
      `Cannot modify configuration file '${filepath}': 'config set' only supports standalone .json, .yaml, and .yml configuration files. Pass --config <path> pointing to a JSON/YAML config file.`,
    );
  }
}

function resolveWritableConfigTarget(filepath: string): string {
  assertWritableConfigFilepath(filepath);
  const resolved = path.resolve(filepath);
  const directStat = fsSync.lstatSync(resolved, { throwIfNoEntry: false });
  if (directStat?.isSymbolicLink()) {
    throw new Error(
      `Refusing to write configuration through symbolic link '${filepath}'`,
    );
  }
  if (directStat !== undefined) {
    const real = fsSync.realpathSync(resolved);
    assertWritableConfigFilepath(real);
    return real;
  }
  try {
    const realParent = fsSync.realpathSync(path.dirname(resolved));
    const target = path.join(realParent, path.basename(resolved));
    assertWritableConfigFilepath(target);
    return target;
  } catch {
    return resolved;
  }
}

const SEARCH_CONFIG_PLACES = [
  "package.json",
  ".db-mcprc.json",
  ".db-mcprc.yaml",
  ".db-mcprc.yml",
  "db-mcp.config.json",
  "db-mcp.config.yaml",
  "db-mcp.config.yml",
];

function assertSafeReadableConfigTarget(filepath: string): void {
  const stat = fsSync.lstatSync(path.resolve(filepath), { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) {
    throw new Error(`Refusing to read configuration through symbolic link '${filepath}'`);
  }
}

async function writeSafeConfigFile(
  filepath: string,
  configObj: Record<string, unknown>,
): Promise<void> {
  const resolvedTarget = resolveWritableConfigTarget(filepath);
  const lowerPath = resolvedTarget.toLowerCase();
  const serialized =
    lowerPath.endsWith(".yaml") || lowerPath.endsWith(".yml")
      ? yaml.stringify(configObj)
      : JSON.stringify(configObj, null, 2);
  const tmpPath = `${resolvedTarget}.tmp.${String(process.pid)}.${String(Date.now())}.${randomBytes(6).toString("hex")}`;
  await fs.writeFile(tmpPath, serialized, {
    encoding: "utf-8",
    flag: "wx",
    mode: 0o600,
  });
  try {
    await fs.chmod(tmpPath, 0o600);
    await fs.rename(tmpPath, resolvedTarget);
  } catch (error: unknown) {
    await fs.unlink(tmpPath).catch(() => undefined);
    throw error;
  }
}

function loadExistingConfigForSet(
  resolvedExplicitTarget: string | undefined,
): ReturnType<ReturnType<typeof cosmiconfigSync>["search"]> {
  const explorer = cosmiconfigSync("db-mcp", {
    searchPlaces: SEARCH_CONFIG_PLACES,
    loaders: {
      ".json": (fp, content) => {
        assertSafeReadableConfigTarget(fp);
        return JSON.parse(content) as unknown;
      },
      ".yaml": (fp, content) => {
        assertSafeReadableConfigTarget(fp);
        return yaml.parse(content) as unknown;
      },
      ".yml": (fp, content) => {
        assertSafeReadableConfigTarget(fp);
        return yaml.parse(content) as unknown;
      },
    },
  });
  return resolvedExplicitTarget !== undefined
    ? fsSync.existsSync(resolvedExplicitTarget)
      ? explorer.load(resolvedExplicitTarget)
      : null
    : explorer.search();
}

export async function setConfigValue(key: string, value: string, options: ConfigOptions): Promise<{ key: string; value: unknown; filepath: string }> {
  if (options.config?.trim() === "") {
    throw new Error("Config path cannot be blank");
  }
  const resolvedExplicitTarget =
    options.config !== undefined ? resolveWritableConfigTarget(options.config) : undefined;
  const parts = key.split(".");
  if (parts.length === 0 || parts.some((p) => p.trim() === "" || FORBIDDEN_CONFIG_KEYS.has(p))) {
    throw new Error(`Invalid or unsafe configuration key: '${key}'`);
  }

  const result = loadExistingConfigForSet(resolvedExplicitTarget);

  let filepath = result?.filepath;
  if (filepath !== undefined) {
    filepath = resolveWritableConfigTarget(filepath);
  }
  let configObj: Record<string, unknown> = {};

  if (result && !result.isEmpty && isRecord(result.config)) {
    configObj = result.config;
  } else {
    filepath =
      resolvedExplicitTarget ??
      resolveWritableConfigTarget(path.join(process.cwd(), "db-mcp.config.json"));
  }

  let parsedValue: unknown = value;
  if (value === "true") parsedValue = true;
  else if (value === "false") parsedValue = false;
  else if (/^-?\d+(?:\.\d+)?$/.test(value)) {
    const num = Number(value);
    if (Number.isFinite(num)) parsedValue = num;
  }

  let current: Record<string, unknown> = configObj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (part === undefined) continue;
    const next = Object.hasOwn(current, part) ? current[part] : undefined;
    if (isRecord(next)) {
      current = next;
    } else if (next !== undefined) {
      throw new Error(`Cannot set nested key '${key}': '${part}' is not an object`);
    } else {
      const created: Record<string, unknown> = {};
      Object.defineProperty(current, part, {
        value: created,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      current = created;
    }
  }
  const lastPart = parts[parts.length - 1];
  if (lastPart !== undefined) {
    Object.defineProperty(current, lastPart, {
      value: parsedValue,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  // Validate the mutated configuration before saving to disk:
  // StrictConfigFileSchema rejects unknown/typo keys, and resolveServerConfig validates cross-field invariants
  StrictConfigFileSchema.parse(configObj);
  const envConfig = loadEnvConfig();
  resolveServerConfig({}, configObj, envConfig);

  if (filepath) {
    await writeSafeConfigFile(filepath, configObj);
  }

  return { key, value: parsedValue, filepath: filepath ?? "" };
}
