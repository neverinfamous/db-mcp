#!/usr/bin/env node
/**
 * db-mcp - Command Line Interface
 *
 * Entry point for running the db-mcp server from the command line.
 */

import { logger } from "./utils/logger/index.js";
import { createCli } from "./cli/index.js";
import { ExitCode } from "./cli/constants.js";
import { outputJson, getGlobalCliFlags } from "./cli/utils.js";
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
    const flags = getGlobalCliFlags();
    const isJson = program.opts()['json'] === true || flags.isJson;
    if (isJson) {
      if (err instanceof Error && 'code' in err && err.code === 'commander.helpDisplayed') {
        outputJson({ success: true, help: program.helpInformation() });
        process.exit('exitCode' in err && typeof err.exitCode === 'number' ? err.exitCode : 0);
      }
      
      if (err instanceof Error && 'code' in err && err.code === 'commander.version') {
        outputJson({ success: true, version: err.message });
        process.exit('exitCode' in err && typeof err.exitCode === 'number' ? err.exitCode : 0);
      }

      const msg = err instanceof Error ? err.message : String(err);
      outputJson({ valid: false, errors: [msg] });
      const exitCode = (err !== null && typeof err === 'object' && 'exitCode' in err && typeof err.exitCode === 'number') ? err.exitCode : ExitCode.ERROR;
      process.exit(exitCode);
    }

    if (err instanceof Error) {
      if ('code' in err && typeof err.code === 'string' && err.code.startsWith('commander.')) {
        if (err.code !== 'commander.helpDisplayed' && err.code !== 'commander.version') {
          program.outputHelp({ error: true });
        }
        process.exit('exitCode' in err && typeof err.exitCode === 'number' ? err.exitCode : ExitCode.VALIDATION);
      } else {
        console.error(pc.red(`✖ Unhandled fatal error: ${err.message}`));
        if (flags.isDebug || flags.isVerbose) {
          logger.error("Unhandled fatal error", { error: err });
        }
        process.exit(ExitCode.ERROR);
      }
    } else {
      console.error(pc.red(`✖ Unhandled fatal error: ${String(err)}`));
      if (flags.isDebug || flags.isVerbose) {
        logger.error("Unhandled fatal error", { error: new Error(String(err)) });
      }
      process.exit(ExitCode.ERROR);
    }
  }
}

// Run
main().catch((error: unknown) => {
  const flags = getGlobalCliFlags();
  const isJson = flags.isJson;
  if (isJson) {
    const msg = error instanceof Error ? error.message : String(error);
    outputJson({ valid: false, errors: [msg] });
    process.exit(ExitCode.ERROR);
  }

  const rootError = error instanceof Error ? error : new Error(String(error));
  console.error(pc.red(`✖ Unhandled fatal error: ${rootError.message}`));
  if (flags.isDebug || flags.isVerbose) {
    logger.error("Unhandled fatal error", { error: rootError });
  }
  process.exit(ExitCode.ERROR);
});
