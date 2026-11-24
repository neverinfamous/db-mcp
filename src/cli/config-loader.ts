import { cosmiconfigSync } from "cosmiconfig";
import type { McpServerConfig } from "../types/index.js";
import path from "node:path";

/**
 * Load configuration from file (auto-discovered or explicit)
 */
export function loadConfigFile(configPath?: string): Partial<McpServerConfig> | null {
  if (configPath?.trim() === "") {
    throw new Error("Configuration file path cannot be blank.");
  }
  try {
    const explorer = cosmiconfigSync("db-mcp");
    const result = configPath
      ? explorer.load(configPath)
      : explorer.search();

    if (result && !result.isEmpty) {
      if (typeof result.config === "object" && result.config !== null && !Array.isArray(result.config)) {
        const config = result.config as Partial<McpServerConfig>;
        
        // Resolve relative database paths against the config file's directory
        if (config.databases && Array.isArray(config.databases)) {
          const configDir = path.dirname(result.filepath);
          config.databases = config.databases.map(db => {
            if (
              db.connectionString && 
              db.connectionString !== ":memory:" && 
              !path.isAbsolute(db.connectionString)
            ) {
              return {
                ...db,
                connectionString: path.resolve(configDir, db.connectionString)
              };
            }
            return db;
          });
        }
        
        return config;
      }
    }
    return null;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to load config file${configPath ? `: ${configPath}` : ""}. Details: ${msg}`, { cause: error });
  }
}
