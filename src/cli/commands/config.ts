import type { Command } from "commander";
import pc from "picocolors";
import * as p from "@clack/prompts";
import fs from "node:fs/promises";
import path from "node:path";
import { cosmiconfigSync } from "cosmiconfig";

import { ExitCode } from "../constants.js";
import { outputJson, getEnvironmentState, handleCliError } from "../utils.js";
import { loadEnvConfig } from "../env.js";
import { loadConfigFile } from "../config-loader.js";
import { resolveServerConfig, getSafeConfig } from "../core/start.js";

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

  configCmd
    .command("set <key> <value>")
    .description("Set a configuration value (e.g. config set port 3001, config set audit.enabled true)")
    .option("-c, --config <path>", "Path to config file to modify")
    .action(async (key: string, value: string, rawOptions: unknown, command: Command) => {
      const { isJson, isQuiet } = getEnvironmentState(command);
      try {
        const options = DoctorOptionsSchema.parse(rawOptions);
        
        const explorer = cosmiconfigSync("db-mcp");
        const result = options.config
          ? explorer.load(options.config)
          : explorer.search();

        let filepath = result?.filepath;
        let configObj: Record<string, unknown> = {};
        
        if (result && !result.isEmpty && typeof result.config === "object" && result.config !== null) {
          configObj = result.config as Record<string, unknown>;
        } else {
          filepath = options.config || path.join(process.cwd(), "db-mcp.config.json");
        }

        let parsedValue: unknown = value;
        if (value === "true") parsedValue = true;
        else if (value === "false") parsedValue = false;
        else if (!isNaN(Number(value))) parsedValue = Number(value);

        const parts = key.split(".");
        let current = configObj;
        for (let i = 0; i < parts.length - 1; i++) {
          const part = parts[i];
          if (part === undefined) continue;
          if (typeof current[part] !== "object" || current[part] === null) {
            current[part] = {};
          }
          current = current[part] as Record<string, unknown>;
        }
        const lastPart = parts[parts.length - 1];
        if (lastPart !== undefined) {
          current[lastPart] = parsedValue;
        }

        if (filepath) {
          await fs.writeFile(filepath, JSON.stringify(configObj, null, 2), "utf-8");
        }

        if (isJson) {
          outputJson({ success: true, key, value: parsedValue, filepath });
        } else if (!isQuiet) {
          console.error(pc.green(`✔ Set ${key} to ${String(parsedValue)} in ${filepath}`));
        }
        process.exit(ExitCode.SUCCESS);
      } catch (error) {
        handleCliError(error, isJson, ExitCode.VALIDATION);
      }
    });

  // Alias `config init` to the global `init` command
  registerInitCommand(configCmd);
}
