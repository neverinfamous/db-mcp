import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { cosmiconfigSync } from "cosmiconfig";
import yaml from "yaml";
import { resolveServerConfig } from "./start.js";
import { loadEnvConfig } from "../env.js";
import { isRecord } from "../../utils/type-guards.js";

export const ConfigOptionsSchema = z.object({
  config: z
    .string()
    .refine((s) => s.trim().length > 0, "Config path cannot be blank")
    .optional(),
});

export type ConfigOptions = z.infer<typeof ConfigOptionsSchema>;

const FORBIDDEN_CONFIG_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SENSITIVE_CONFIG_KEY_RE =
  /(?:token|secret|password|passwd|encryptionkey|privatekey|apikey|api_key|jwksuri)/i;

export function isSensitiveConfigKey(key: string): boolean {
  return SENSITIVE_CONFIG_KEY_RE.test(key);
}

export async function setConfigValue(key: string, value: string, options: ConfigOptions): Promise<{ key: string; value: unknown; filepath: string }> {
  if (options.config?.trim() === "") {
    throw new Error("Config path cannot be blank");
  }
  const parts = key.split(".");
  if (parts.length === 0 || parts.some((p) => p.trim() === "" || FORBIDDEN_CONFIG_KEYS.has(p))) {
    throw new Error(`Invalid or unsafe configuration key: '${key}'`);
  }

  const explorer = cosmiconfigSync("db-mcp");
  const result = options.config
    ? explorer.load(options.config)
    : explorer.search();

  let filepath = result?.filepath;
  let configObj: Record<string, unknown> = {};

  if (result && !result.isEmpty && isRecord(result.config)) {
    configObj = result.config;
  } else {
    filepath = options.config || path.join(process.cwd(), "db-mcp.config.json");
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

  // Validate the mutated configuration before saving to disk
  // resolveServerConfig will throw a ZodError if the change results in an invalid server state
  const envConfig = loadEnvConfig();
  resolveServerConfig({}, configObj, envConfig);

  // Write changes with owner-only permissions
  if (filepath) {
    const serialized =
      filepath.endsWith(".yaml") || filepath.endsWith(".yml")
        ? yaml.stringify(configObj)
        : JSON.stringify(configObj, null, 2);
    await fs.writeFile(filepath, serialized, { encoding: "utf-8", mode: 0o600 });
  }

  return { key, value: parsedValue, filepath: filepath ?? "" };
}
