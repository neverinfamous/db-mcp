#!/usr/bin/env node
/**
 * db-mcp - Command Line Interface
 *
 * Entry point for running the db-mcp server from the command line.
 */

import { logger } from "./utils/logger/index.js";
import { redactString } from "./utils/redaction.js";
import { createCli } from "./cli/index.js";
import { ExitCode } from "./cli/constants.js";
import { outputJson, getGlobalCliFlags, handleCliError } from "./cli/utils.js";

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

      if (err instanceof Error && 'code' in err && typeof err.code === 'string' && err.code.startsWith('commander.')) {
        outputJson({ valid: false, errors: [redactString(err.message)] });
        const exitCode = ('exitCode' in err && typeof err.exitCode === 'number') ? err.exitCode : ExitCode.ERROR;
        process.exit(exitCode);
      }

      handleCliError(err, true);
    }

    if (err instanceof Error && 'code' in err && typeof err.code === 'string' && err.code.startsWith('commander.')) {
      if (err.code !== 'commander.helpDisplayed' && err.code !== 'commander.version') {
        program.outputHelp({ error: true });
      }
      process.exit('exitCode' in err && typeof err.exitCode === 'number' ? err.exitCode : ExitCode.VALIDATION);
    }

    handleCliError(err, false);
  }
}

// Run
main().catch((error: unknown) => {
  const flags = getGlobalCliFlags();
  handleCliError(error, flags.isJson);
});
