import { ExitCode } from "./constants.js";
import type { Command } from "commander";
import { logger } from "../utils/logger/index.js";
import { redactString } from "../utils/redaction.js";
import { ZodError } from "zod";
import pc from "picocolors";
import { parseArgs } from "node:util";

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
 * Safely parse global CLI flags before Commander completes its pass.
 * Never throws, safe for fatal error boundaries.
 */
export function getGlobalCliFlags(): { isJson: boolean; isDebug: boolean; isVerbose: boolean } {
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        json: { type: "boolean" },
        debug: { type: "boolean" },
        verbose: { type: "boolean" },
      },
      strict: false,
    });
    return {
      isJson: values.json === true,
      isDebug: values.debug === true,
      isVerbose: values.verbose === true,
    };
  } catch {
    // Ultimate fallback if parseArgs fails (which it shouldn't with strict: false)
    return {
      isJson: process.argv.includes("--json"),
      isDebug: process.argv.includes("--debug"),
      isVerbose: process.argv.includes("--verbose"),
    };
  }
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
      return redactString(`Invalid configuration at '${path}': ${issue.message}`);
    });
    if (exitCode === undefined) finalExitCode = ExitCode.VALIDATION;
  } else {
    errors = [redactString(err instanceof Error ? err.message : String(err))];
  }
  
  if (isJson) {
    outputJson({ valid: false, errors });
  } else {
    const rootError = err instanceof Error ? err : new Error(String(err));
    for (const msg of errors) {
      console.error(pc.red(`✖ Error: ${msg}`));
    }
    
    // Only dump raw stack traces if explicitly requested
    const flags = getGlobalCliFlags();
    if (flags.isDebug || flags.isVerbose) {
      const safeError = new Error(redactString(rootError.message));
      if (rootError.stack !== undefined) {
        safeError.stack = redactString(rootError.stack);
      }
      logger.error("Detailed error context:", { module: "CLI", error: safeError });
    }
  }
  
  process.exit(finalExitCode);
}
