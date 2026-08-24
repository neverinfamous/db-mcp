import { cosmiconfigSync } from "cosmiconfig";
import { logger } from "../utils/logger/index.js";
import type { McpServerConfig } from "../types/index.js";

/**
 * Load configuration from file (auto-discovered or explicit)
 */
export function loadConfigFile(configPath?: string): Partial<McpServerConfig> {
  try {
    const explorer = cosmiconfigSync("db-mcp");
    const result = configPath
      ? explorer.load(configPath)
      : explorer.search();

    if (result && !result.isEmpty) {
      if (typeof result.config === "object" && result.config !== null && !Array.isArray(result.config)) {
        return result.config as Partial<McpServerConfig>;
      }
    }
    return {};
  } catch (error) {
    logger.error(`Failed to load config file${configPath ? `: ${configPath}` : ""}`, {
      error: error instanceof Error ? error : new Error(String(error)),
      module: "CLI",
    });
    process.exit(4);
  }
}
