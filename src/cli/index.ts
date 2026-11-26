import { Command } from "commander";
import { VERSION } from "../version.js";
import { registerStartCommand } from "./commands/start.js";
import { registerInitCommand } from "./commands/init.js";
import { registerDoctorCommand } from "./commands/doctor.js";
import { registerAuthCommand } from "./commands/auth.js";
import { registerConfigCommand } from "./commands/config.js";
import { logger, type LogLevel } from "../utils/logger/index.js";
import { getGlobalCliFlags } from "./utils.js";

const VALID_LOG_LEVEL_MAP = new Map<string, LogLevel>([
  ["debug", "debug"],
  ["info", "info"],
  ["notice", "notice"],
  ["warning", "warning"],
  ["error", "error"],
  ["critical", "critical"],
  ["alert", "alert"],
  ["emergency", "emergency"],
]);

export function createCli(): Command {
  const program = new Command();

  program.configureOutput({
    writeOut: (str) => {
      const flags = getGlobalCliFlags();
      if (!flags.isJson) process.stdout.write(str);
    },
    writeErr: (str) => {
      const flags = getGlobalCliFlags();
      if (!flags.isJson) {
        if (str.includes("unknown option")) {
          const hint = [
            "🛠️ AUTONOMOUS HEALING: Common flag mappings:",
            "  --db / --database  -> --sqlite-native <path> (or --sqlite <path>)",
            "  --host             -> --server-host <host>",
            "  --filter           -> --tool-filter <filter>",
            "  --dump-config      -> db-mcp config dump",
            "",
          ].join("\n");
          process.stderr.write(str + hint);
        } else {
          process.stderr.write(str);
        }
      }
    },
    getOutHelpWidth: () => process.stdout.isTTY && process.stdout.columns ? process.stdout.columns : 80,
    getErrHelpWidth: () => process.stderr.isTTY && process.stderr.columns ? process.stderr.columns : 80,
  });

  program.showSuggestionAfterError(true);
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
      let resolvedLogLevel: ReturnType<typeof VALID_LOG_LEVEL_MAP.get>;

      if (typeof globalOpts["logLevel"] === "string") {
        resolvedLogLevel = VALID_LOG_LEVEL_MAP.get(
          globalOpts["logLevel"].trim().toLowerCase(),
        );
        if (resolvedLogLevel === undefined) {
          throw new Error(
            `🛠️ AUTONOMOUS HEALING: Invalid --log-level '${globalOpts["logLevel"]}'. Valid values: ${[...VALID_LOG_LEVEL_MAP.keys()].join(", ")}.`,
          );
        }
      }

      // Handle standard stream discipline and logger levels globally
      if (globalOpts["quiet"] === true || globalOpts["json"] === true) {
        logger.setLevel("error");
      } else if (globalOpts["debug"] === true) {
        logger.setLevel("debug");
        logger.setIncludeStacks(true);
      } else if (globalOpts["verbose"] === true) {
        logger.setLevel("info");
        logger.setIncludeStacks(true);
      } else if (resolvedLogLevel !== undefined) {
        logger.setLevel(resolvedLogLevel);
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
