#!/usr/bin/env node
/**
 * db-mcp - Command Line Interface
 *
 * Entry point for running the db-mcp server from the command line.
 */

import { logger } from "./utils/logger/index.js";
import { createCli } from "./cli/index.js";
import { ExitCode } from "./cli/constants.js";
import { outputJson } from "./cli/utils.js";
import pc from "picocolors";

/**
 * Main entry point
 */
async function main(): Promise<void> {
  // Prevent raw stack traces from leaking to the terminal by default
  logger.setIncludeStacks(false);

  const program = createCli();
  
  try {
    await program.parseAsync(process.argv);
  } catch (err: unknown) {
    const isJson = program.opts()['json'] === true || process.argv.includes('--json');
    if (isJson) {
      const commanderErr = err as Error & { code?: string; exitCode?: number };
      
      if (commanderErr.code === 'commander.helpDisplayed') {
        outputJson({ success: true, help: program.helpInformation() });
        process.exit(commanderErr.exitCode ?? 0);
      }
      
      if (commanderErr.code === 'commander.version') {
        outputJson({ success: true, version: commanderErr.message });
        process.exit(commanderErr.exitCode ?? 0);
      }

      const msg = err instanceof Error ? err.message : String(err);
      outputJson({ valid: false, errors: [msg] });
      const exitCode = (err !== null && typeof err === 'object' && 'exitCode' in err && typeof err.exitCode === 'number') ? err.exitCode : ExitCode.ERROR;
      process.exit(exitCode);
    }

    if (err instanceof Error) {
      const commanderErr = err as Error & { code?: string; exitCode?: number };
      if (commanderErr.code?.startsWith('commander.')) {
        if (commanderErr.code !== 'commander.helpDisplayed' && commanderErr.code !== 'commander.version') {
          program.outputHelp({ error: true });
        }
        process.exit(commanderErr.exitCode ?? ExitCode.VALIDATION);
      } else {
        console.error(pc.red(`✖ Unhandled fatal error: ${commanderErr.message}`));
        if (process.argv.includes("--debug") || process.argv.includes("--verbose")) {
          logger.error("Unhandled fatal error", { error: commanderErr });
        }
        process.exit(ExitCode.ERROR);
      }
    } else {
      console.error(pc.red(`✖ Unhandled fatal error: ${String(err)}`));
      if (process.argv.includes("--debug") || process.argv.includes("--verbose")) {
        logger.error("Unhandled fatal error", { error: new Error(String(err)) });
      }
      process.exit(ExitCode.ERROR);
    }
  }
}

// Run
main().catch((error: unknown) => {
  const isJson = process.argv.includes('--json');
  if (isJson) {
    const msg = error instanceof Error ? error.message : String(error);
    outputJson({ valid: false, errors: [msg] });
    process.exit(ExitCode.ERROR);
  }

  const rootError = error instanceof Error ? error : new Error(String(error));
  console.error(pc.red(`✖ Unhandled fatal error: ${rootError.message}`));
  if (process.argv.includes("--debug") || process.argv.includes("--verbose")) {
    logger.error("Unhandled fatal error", { error: rootError });
  }
  process.exit(ExitCode.ERROR);
});
