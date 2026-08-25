import { ExitCode } from "./constants.js";
import type { Command } from "commander";
import { logger } from "../utils/logger/index.js";

export interface EnvironmentState {
  isJson: boolean;
  isQuiet: boolean;
  isCi: boolean;
  isTty: boolean;
  isInteractive: boolean;
  isNonInteractive: boolean;
}

/**
 * Standardize detection of CLI environment context
 */
export function getEnvironmentState(
  command: Command,
  localOptions: { json?: boolean | undefined; yes?: boolean | undefined } = {}
): EnvironmentState {
  const allOpts = command.optsWithGlobals();
  const isJson = localOptions.json ?? allOpts["json"] === true;
  const isQuiet = allOpts["quiet"] === true;
  const isCi = process.env["CI"] === "true" || process.env["CI"] === "1";
  const isTty = process.stdout.isTTY && process.stdin.isTTY;
  const isInteractive =
    !isJson && !isQuiet && isTty && !isCi && localOptions.yes !== true;

  return {
    isJson,
    isQuiet,
    isCi,
    isTty,
    isInteractive,
    isNonInteractive: !isInteractive,
  };
}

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
