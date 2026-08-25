import { ExitCode } from "./constants.js";
import { logger } from "../utils/logger/index.js";

/**
 * Standardized JSON output for automation/agentic mode
 */
export function outputJson(payload: unknown): void {
  process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
}

/**
 * Handle unhandled errors in CLI commands, formatting appropriately
 * based on whether JSON mode is enabled.
 */
export function handleCliError(err: unknown, isJson: boolean, exitCode: ExitCode = ExitCode.ERROR): void {
  const msg = err instanceof Error ? err.message : String(err);
  
  if (isJson) {
    outputJson({ valid: false, errors: [msg] });
  } else {
    logger.error(`Error: ${msg}`, { module: "CLI" });
  }
  
  process.exit(exitCode);
}
