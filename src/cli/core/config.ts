import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { cosmiconfigSync } from "cosmiconfig";
import yaml from "yaml";
import { resolveServerConfig } from "./start.js";
import { loadEnvConfig } from "../env.js";
import { isRecord } from "../../utils/type-guards.js";

export const ConfigOptionsSchema = z.object({
  config: z.string().optional(),
});

export type ConfigOptions = z.infer<typeof ConfigOptionsSchema>;

export async function setConfigValue(key: string, value: string, options: ConfigOptions): Promise<{ key: string; value: unknown; filepath: string }> {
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
  else if (!isNaN(Number(value))) parsedValue = Number(value);

  const parts = key.split(".");
  let current = configObj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (part === undefined) continue;
    const next = current[part];
    if (isRecord(next)) {
      current = next;
    } else {
      const created: Record<string, unknown> = {};
      current[part] = created;
      current = created;
    }
  }
  const lastPart = parts[parts.length - 1];
  if (lastPart !== undefined) {
    current[lastPart] = parsedValue;
  }

  // Validate the mutated configuration before saving to disk
  // resolveServerConfig will throw a ZodError if the change results in an invalid server state
  const envConfig = loadEnvConfig();
  resolveServerConfig({}, configObj, envConfig);

  // Write changes
  if (filepath) {
    if (filepath.endsWith(".yaml") || filepath.endsWith(".yml")) {
      await fs.writeFile(filepath, yaml.stringify(configObj), "utf-8");
    } else {
      await fs.writeFile(filepath, JSON.stringify(configObj, null, 2), "utf-8");
    }
  }

  return { key, value: parsedValue, filepath: filepath ?? "" };
}
