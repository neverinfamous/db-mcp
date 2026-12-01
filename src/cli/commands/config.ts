import type { Command } from "commander";
import pc from "picocolors";


import { ExitCode } from "../constants.js";
import { outputJson, getEnvironmentState, handleCliError } from "../utils.js";
import { loadEnvConfig } from "../env.js";
import { loadConfigFile } from "../config-loader.js";
import { resolveServerConfig, getSafeConfig } from "../core/start.js";

import { ConfigOptionsSchema, isSensitiveConfigKey, setConfigValue } from "../core/config.js";
import { redactString } from "../../utils/redaction.js";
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
        const options = ConfigOptionsSchema.parse(rawOptions);
        const fileConfig = loadConfigFile(options.config) ?? {};
        const envConfig = loadEnvConfig();
        
        // Use resolveServerConfig with empty CLI options to get the merged result
        // We cast because resolveServerConfig expects the CLI start options schema
        const parsedConfig = resolveServerConfig({}, fileConfig, envConfig);

        const safeConfig = getSafeConfig(parsedConfig);
        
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
    .action(async (rawOptions: unknown, command: Command) => {
      const { isJson, isInteractive, isQuiet } = getEnvironmentState(command);
      const clack = isInteractive ? await import("@clack/prompts") : undefined;

      if (clack) clack.intro(pc.bgCyan(pc.black(" db-mcp config validate ")));

      let s: { start(msg?: string): void; stop(msg?: string): void } | undefined;
      if (clack) {
        s = clack.spinner();
        s.start("Validating configuration schema");
      }

      try {
        const options = ConfigOptionsSchema.parse(rawOptions);
        const fileConfig = loadConfigFile(options.config) ?? {};
        const envConfig = loadEnvConfig();
        
        // resolveServerConfig will throw ZodError if invalid
        resolveServerConfig({}, fileConfig, envConfig);
        
        if (s && clack) {
          s.stop(pc.green("Configuration schema is valid"));
          clack.outro(pc.green("✔ Validation successful"));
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

  configCmd
    .command("set <key> <value>")
    .description("Set a configuration value (e.g. config set port 3001, config set audit.enabled true)")
    .option("-c, --config <path>", "Path to config file to modify")
    .action(async (key: string, value: string, rawOptions: unknown, command: Command) => {
      const { isJson, isQuiet } = getEnvironmentState(command);
      try {
        const options = ConfigOptionsSchema.parse(rawOptions);
        const result = await setConfigValue(key, value, options);

        const displayValue = isSensitiveConfigKey(result.key)
          ? "***REDACTED***"
          : redactString(String(result.value));
        if (isJson) {
          outputJson({ success: true, key: result.key, value: displayValue, filepath: result.filepath });
        } else if (!isQuiet) {
          console.error(pc.green(`✔ Set ${result.key} to ${displayValue} in ${result.filepath}`));
        }
        process.exit(ExitCode.SUCCESS);
      } catch (error) {
        handleCliError(error, isJson, ExitCode.VALIDATION);
      }
    });

  // Alias `config init` to the global `init` command
  registerInitCommand(configCmd);
}
