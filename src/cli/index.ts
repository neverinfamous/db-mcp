import { Command } from "commander";
import { VERSION } from "../version.js";
import { registerStartCommand } from "./commands/start.js";
import { registerInitCommand } from "./commands/init.js";
import { registerDoctorCommand } from "./commands/doctor.js";
import { registerAuthCommand } from "./commands/auth.js";
import { registerConfigCommand } from "./commands/config.js";
import { logger, type LogLevel } from "../utils/logger/index.js";
import { getGlobalCliFlags } from "./utils.js";

export function createCli(): Command {
  const program = new Command();

  program.configureOutput({
    writeOut: (str) => {
      const flags = getGlobalCliFlags();
      if (!flags.isJson) process.stdout.write(str);
    },
    writeErr: (str) => {
      const flags = getGlobalCliFlags();
      if (!flags.isJson) process.stderr.write(str);
    },
    getOutHelpWidth: () => process.stdout.isTTY && process.stdout.columns ? process.stdout.columns : 80,
    getErrHelpWidth: () => process.stderr.isTTY && process.stderr.columns ? process.stderr.columns : 80,
  });

  program.exitOverride();

  program
    .name("db-mcp")
    .description("SQLite MCP Server — Secure Database Administration & Observability")
    .version(VERSION)
    .option("--debug", "Enable debug logging")
    .option("--verbose", "Enable verbose logging")
    .option("-q, --quiet", "Suppress all non-error output")
    .option("--log-level <level>", "Set exact log level")
    .option("--json", "Output structured JSON on completion")
    .hook("preAction", () => {
      const globalOpts = program.opts();

      // Handle standard stream discipline and logger levels globally
      if (globalOpts["quiet"] === true || globalOpts["json"] === true) {
        logger.setLevel("error");
      } else if (globalOpts["debug"] === true) {
        logger.setLevel("debug");
        logger.setIncludeStacks(true);
      } else if (globalOpts["verbose"] === true) {
        logger.setLevel("info");
        logger.setIncludeStacks(true);
      } else if (typeof globalOpts["logLevel"] === "string") {
        logger.setLevel(globalOpts["logLevel"] as LogLevel);
      }
    });

  // Register commands
  registerStartCommand(program);
  registerInitCommand(program);
  registerDoctorCommand(program);
  registerAuthCommand(program);
  registerConfigCommand(program);

  return program;
}
