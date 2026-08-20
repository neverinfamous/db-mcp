import fs from "node:fs";
import yaml from "yaml";
import { logger } from "../utils/logger/index.js";
import type { McpServerConfig } from "../types/index.js";

/**
 * Load configuration from a JSON or YAML file
 */
export function loadConfigFile(configPath: string): Partial<McpServerConfig> {
  try {
    const fileContent = fs.readFileSync(configPath, "utf-8");
    const parsed: unknown = configPath.endsWith(".yaml") || configPath.endsWith(".yml")
      ? yaml.parse(fileContent)
      : JSON.parse(fileContent);

    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed;
    }
    return {};
  } catch (error) {
    logger.error(`Failed to load config file: ${configPath}`, {
      error: error instanceof Error ? error : new Error(String(error)),
      module: "CLI",
    });
    process.exit(1);
  }
}
