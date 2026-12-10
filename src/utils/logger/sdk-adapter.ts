/**
 * db-mcp - MCP SDK Logger Adapter
 *
 * Bridges @modelcontextprotocol/server SdkLogger diagnostics into db-mcp's
 * structured stderr-only Logger with level-gated short-circuiting, key-based
 * secret redaction, and bounded formatting.
 */

import type { SdkLogger } from "@modelcontextprotocol/server";
import type { Logger } from "./logger.js";
import type { LogContext, LogModule } from "./types.js";
import { sanitizeContext } from "./context-sanitizer.js";

const MAX_SDK_MESSAGE_LEN = 4096;

function safeFormatArg(arg: unknown): string {
  if (typeof arg === "string") {
    return arg;
  }
  if (arg instanceof Error) {
    return arg.message ? `${arg.name}: ${arg.message}` : arg.name;
  }
  if (typeof arg === "bigint") {
    return `${arg.toString()}n`;
  }
  if (typeof arg === "object" && arg !== null) {
    // [INVARIANT]: Route objects through sanitizeContext() before serialization so
    // SENSITIVE_KEYS redaction, cycle/BigInt handling, and depth/node caps apply.
    const sanitized = sanitizeContext({ v: arg });
    const safeVal = sanitized !== undefined ? sanitized["v"] : undefined;
    if (safeVal === undefined) {
      return "{}";
    }
    try {
      const serialized = JSON.stringify(safeVal);
      return serialized ?? "{}";
    } catch {
      return "[UnserializableObject]";
    }
  }
  return String(arg);
}

function formatSdkArgs(args: readonly unknown[]): {
  message: string;
  errorName?: string;
} {
  if (args.length === 0) {
    return { message: "" };
  }

  let firstErrorName: string | undefined;
  const parts: string[] = [];

  for (const arg of args) {
    if (firstErrorName === undefined && arg instanceof Error) {
      firstErrorName = arg.name;
    }
    const formatted = safeFormatArg(arg);
    if (formatted.length > 0) {
      parts.push(formatted);
    }
  }

  const joined = parts.join(" ").trim();
  if (joined.length === 0) {
    return { message: "" };
  }

  const message =
    joined.length > MAX_SDK_MESSAGE_LEN
      ? `${joined.slice(0, MAX_SDK_MESSAGE_LEN)}... [TRUNCATED]`
      : joined;

  return firstErrorName !== undefined
    ? { message, errorName: firstErrorName }
    : { message };
}

/**
 * Create an MCP SDK-compatible logger backed by a db-mcp Logger instance.
 */
export function createSdkLoggerAdapterFor(
  targetLogger: Logger,
  module: LogModule = "SERVER",
): SdkLogger {
  return {
    debug(...args: unknown[]): void {
      if (!targetLogger.isLevelEnabled("debug")) {
        return;
      }
      const { message, errorName } = formatSdkArgs(args);
      if (message.length === 0) {
        return;
      }
      const context: LogContext = {
        module,
        code: "MCP_SDK_DEBUG",
        ...(errorName !== undefined ? { errorName } : {}),
      };
      targetLogger.debug(message, context);
    },

    warn(...args: unknown[]): void {
      if (!targetLogger.isLevelEnabled("warning")) {
        return;
      }
      const { message, errorName } = formatSdkArgs(args);
      if (message.length === 0) {
        return;
      }
      const context: LogContext = {
        module,
        code: "MCP_SDK_WARN",
        ...(errorName !== undefined ? { errorName } : {}),
      };
      targetLogger.warning(message, context);
    },
  };
}
