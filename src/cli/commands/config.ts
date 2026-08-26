import type { Command } from "commander";
import pc from "picocolors";
import * as p from "@clack/prompts";

import { ExitCode } from "../constants.js";
import { outputJson, getEnvironmentState, handleCliError } from "../utils.js";
import { loadEnvConfig } from "../env.js";
import { loadConfigFile } from "../config-loader.js";
import { resolveServerConfig } from "../core/start.js";
import type { McpServerConfig } from "../../types/index.js";
import { DoctorOptionsSchema } from "../core/doctor.js";
import { registerInitCommand } from "./init.js";

export function registerConfigCommand(program: Command): void {
  const configCmd = program
    .command("config")
    .description("Configuration management utilities");

  configCmd
    .command("dump")
    .description("Print the resolved configuration (merges file, env, and defaults)")
    .option("-c, --config <path>", "Path to config file to load")
    .action((rawOptions: unknown, command: Command) => {
      const { isJson } = getEnvironmentState(command);

      try {
        const options = DoctorOptionsSchema.parse(rawOptions);
        const fileConfig = loadConfigFile(options.config) ?? {};
        const envConfig = loadEnvConfig();
        
        // Use resolveServerConfig with empty CLI options to get the merged result
        // We cast because resolveServerConfig expects the CLI start options schema
        const parsedConfig = resolveServerConfig({}, fileConfig, envConfig);

        const safeConfig: McpServerConfig = structuredClone(parsedConfig);
        if (typeof safeConfig.authToken === "string") {
          safeConfig.authToken = "***REDACTED***";
        }
        if (safeConfig.oauth && typeof safeConfig.oauth.jwksUri === "string") {
          safeConfig.oauth.jwksUri = "***REDACTED***";
        }
        
        outputJson(safeConfig);
        process.exit(ExitCode.SUCCESS);
      } catch (error) {
        handleCliError(error, isJson, ExitCode.VALIDATION);
      }
    });

  configCmd
    .command("validate")
    .description("Validate the configuration schema without checking infrastructure")
    .option("-c, --config <path>", "Path to config file to validate")
    .action((rawOptions: unknown, command: Command) => {
      const { isJson, isInteractive, isQuiet } = getEnvironmentState(command);

      if (isInteractive) p.intro(pc.bgCyan(pc.black(" db-mcp config validate ")));

      let s;
      if (isInteractive) {
        s = p.spinner();
        s.start("Validating configuration schema");
      }

      try {
        const options = DoctorOptionsSchema.parse(rawOptions);
        const fileConfig = loadConfigFile(options.config) ?? {};
        const envConfig = loadEnvConfig();
        
        // resolveServerConfig will throw ZodError if invalid
        resolveServerConfig({}, fileConfig, envConfig);
        
        if (s) {
          s.stop(pc.green("Configuration schema is valid"));
          p.outro(pc.green("✔ Validation successful"));
        } else if (!isQuiet && !isJson) {
          console.error(pc.green("✔ Configuration schema is valid"));
        }

        if (isJson) {
          outputJson({ valid: true, errors: [] });
        }
        
        process.exit(ExitCode.SUCCESS);
      } catch (error) {
        if (s) s.stop(pc.red("Validation failed"));
        handleCliError(error, isJson, ExitCode.VALIDATION);
      }
    });

  // Alias `config init` to the global `init` command
  registerInitCommand(configCmd);
}
