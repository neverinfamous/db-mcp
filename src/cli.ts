#!/usr/bin/env node
/**
 * db-mcp - Command Line Interface
 *
 * Entry point for running the db-mcp server from the command line.
 */

import { logger } from "./utils/logger/index.js";
import { createCli } from "./cli/index.js";
import pc from "picocolors";

/**
 * Main entry point
 */
async function main(): Promise<void> {
  // Prevent raw stack traces from leaking to the terminal by default
  logger.setIncludeStacks(false);

  const program = createCli();
  
  // Custom error handling for commander
  program.exitOverride();
  
  try {
    await program.parseAsync(process.argv);
  } catch (err: unknown) {
    const isJson = program.opts()['json'] === true || process.argv.includes('--json');
    if (isJson) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stdout.write(JSON.stringify({ valid: false, errors: [msg] }, null, 2) + "\n");
      const exitCode = (err !== null && typeof err === 'object' && 'exitCode' in err && typeof err.exitCode === 'number') ? err.exitCode : 1;
      process.exit(exitCode);
    }

    if (err instanceof Error) {
      const commanderErr = err as Error & { code?: string; exitCode?: number };
      if (commanderErr.code?.startsWith('commander.')) {
        if (commanderErr.code !== 'commander.helpDisplayed' && commanderErr.code !== 'commander.version') {
          console.error(pc.red(`\nError: ${commanderErr.message}\n`));
          program.outputHelp({ error: true });
        }
        process.exit(commanderErr.exitCode ?? 4);
      } else {
        logger.error("Unhandled fatal error", {
          error: commanderErr,
        });
        process.exit(1);
      }
    } else {
        logger.error("Unhandled fatal error", {
          error: new Error(String(err)),
        });
        process.exit(1);
    }
  }
}

// Run
main().catch((error: unknown) => {
  const isJson = process.argv.includes('--json');
  if (isJson) {
    const msg = error instanceof Error ? error.message : String(error);
    process.stdout.write(JSON.stringify({ valid: false, errors: [msg] }, null, 2) + "\n");
    process.exit(1);
  }

  logger.error("Unhandled fatal error", {
    error: error instanceof Error ? error : new Error(String(error)),
  });
  process.exit(1);
});
