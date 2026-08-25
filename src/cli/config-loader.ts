import { cosmiconfigSync } from "cosmiconfig";
import type { McpServerConfig } from "../types/index.js";

/**
 * Load configuration from file (auto-discovered or explicit)
 */
export function loadConfigFile(configPath?: string): Partial<McpServerConfig> | null {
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
    return null;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to load config file${configPath ? `: ${configPath}` : ""}. Details: ${msg}`, { cause: error });
  }
}
