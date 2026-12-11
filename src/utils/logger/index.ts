/**
 * db-mcp - Structured Logger (barrel export)
 *
 * Re-exports all logger sub-modules for backward-compatible imports.
 * Consumer import path changes from `../utils/logger.js` to `../utils/logger/index.js`.
 */

// Types
import type { LogLevel, LogModule, LogContext } from "./types.js";
export type { LogLevel, LogModule, LogContext };

// Error codes
export type { ErrorCode } from "./error-codes.js";
export { createErrorCode, ERROR_CODES } from "./error-codes.js";

// Logger
export { Logger } from "./logger.js";

// Module logger
export { ModuleLogger } from "./module-logger.js";

// MCP SDK logger adapter
import type { SdkLogger } from "@modelcontextprotocol/server";
import { createSdkLoggerAdapterFor } from "./sdk-adapter.js";
export { createSdkLoggerAdapterFor };

// =============================================================================
// Default Logger Instance
// =============================================================================

import { Logger } from "./logger.js";
import type { ModuleLogger } from "./module-logger.js";

/**
 * Default logger instance
 */
export const logger = new Logger();

const LOG_MODULE_MAP: ReadonlyMap<string, LogModule> = new Map<
  string,
  LogModule
>([
  ["SERVER", "SERVER"],
  ["ADAPTER", "ADAPTER"],
  ["AUTH", "AUTH"],
  ["TOOLS", "TOOLS"],
  ["RESOURCES", "RESOURCES"],
  ["PROMPTS", "PROMPTS"],
  ["TRANSPORT", "TRANSPORT"],
  ["QUERY", "QUERY"],
  ["POOL", "POOL"],
  ["FILTER", "FILTER"],
  ["SQLITE", "SQLITE"],
  ["NATIVE_SQLITE", "NATIVE_SQLITE"],
  ["HTTP", "HTTP"],
  ["DB", "DB"],
  ["CLI", "CLI"],
  ["CODEMODE", "CODEMODE"],
  ["AUDIT", "AUDIT"],
  ["METRICS", "METRICS"],
  ["SYSTEM_DB", "SYSTEM_DB"],
]);

/**
 * Create a module-specific logger
 */
export function createModuleLogger(module: string): ModuleLogger {
  const resolvedModule = LOG_MODULE_MAP.get(module) ?? "SERVER";
  return logger.child(resolvedModule);
}

/**
 * Create an MCP SDK-compatible logger routed through db-mcp's structured Logger.
 */
export function createSdkLoggerAdapter(
  module: LogModule = "SERVER",
  targetLogger: Logger = logger,
): SdkLogger {
  return createSdkLoggerAdapterFor(targetLogger, module);
}

// Initialize log level from environment
const LOG_LEVEL_MAP: ReadonlyMap<string, LogLevel> = new Map<string, LogLevel>(
  [
    ["debug", "debug"],
    ["info", "info"],
    ["notice", "notice"],
    ["warning", "warning"],
    ["error", "error"],
    ["critical", "critical"],
    ["alert", "alert"],
    ["emergency", "emergency"],
  ],
);

const envLevel = process.env["LOG_LEVEL"]?.toLowerCase();
const parsedEnvLevel =
  envLevel !== undefined ? LOG_LEVEL_MAP.get(envLevel) : undefined;
if (parsedEnvLevel !== undefined) {
  logger.setLevel(parsedEnvLevel);
}
