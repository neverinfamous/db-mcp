import { ExitCode } from "./constants.js";
import type { Command } from "commander";
import { logger } from "../utils/logger/index.js";
import { ZodError } from "zod";
import pc from "picocolors";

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
  const isCi = process.env["CI"] !== undefined || process.env["NONINTERACTIVE"] !== undefined;
  const isTty = (process.stdout.isTTY ?? false) && (process.stdin.isTTY ?? false);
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
export function handleCliError(err: unknown, isJson: boolean, exitCode?: ExitCode): never {
  let errors: string[];
  let finalExitCode = exitCode ?? ExitCode.ERROR;

  if (err instanceof ZodError) {
    errors = err.issues.map(issue => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "root";
      return `Invalid configuration at '${path}': ${issue.message}`;
    });
    if (exitCode === undefined) finalExitCode = ExitCode.VALIDATION;
  } else {
    errors = [err instanceof Error ? err.message : String(err)];
  }
  
  if (isJson) {
    outputJson({ valid: false, errors });
  } else {
    const rootError = err instanceof Error ? err : new Error(String(err));
    for (const msg of errors) {
      console.error(pc.red(`✖ Error: ${msg}`));
    }
    
    // Only dump raw stack traces if explicitly requested
    if (process.argv.includes("--debug") || process.argv.includes("--verbose")) {
      logger.error("Detailed error context:", { module: "CLI", error: rootError });
    }
  }
  
  process.exit(finalExitCode);
}
