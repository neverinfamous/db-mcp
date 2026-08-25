import { Command } from "commander";
import { VERSION } from "../version.js";
import { registerStartCommand } from "./commands/start.js";
import { registerInitCommand } from "./commands/init.js";
import { registerDoctorCommand } from "./commands/doctor.js";
import { registerAuthCommand } from "./commands/auth.js";

export function createCli(): Command {
  const program = new Command();

  program
    .name("db-mcp")
    .description("SQLite MCP Server — Secure Database Administration & Observability")
    .version(VERSION)
    .option("--debug", "Enable debug logging")
    .option("--verbose", "Enable verbose logging")
    .option("-q, --quiet", "Suppress all non-error output")
    .option("--log-level <level>", "Set exact log level")
    .option("--json", "Output structured JSON on completion");

  // Register commands
  registerStartCommand(program);
  registerInitCommand(program);
  registerDoctorCommand(program);
  registerAuthCommand(program);

  return program;
}
