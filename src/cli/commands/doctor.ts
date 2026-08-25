import type { Command } from "commander";
import pc from "picocolors";
import * as p from "@clack/prompts";
import fs from "node:fs/promises";
import { ZodError } from "zod";
import { loadEnvConfig } from "../env.js";
import { loadConfigFile } from "../config-loader.js";
import { McpServerConfigSchema } from "../schema.js";
import { DEFAULT_CONFIG } from "../../server/mcp-server.js";
import type { McpServerConfig, DatabaseConfig } from "../../types/index.js";
import { ExitCode } from "../constants.js";
import { outputJson, getEnvironmentState, handleCliError } from "../utils.js";

import { z } from "zod";

const DoctorOptionsSchema = z.object({
  config: z.string().optional(),
  json: z.boolean().optional(),
});

export function registerDoctorCommand(program: Command): void {
  program
    .command("doctor")
    .alias("check")
    .description("Validate current configuration and environment")
    .option("-c, --config <path>", "Path to config file to validate")
    .option("--json", "Output structured JSON results")
    .action(async (rawOptions: unknown, command: Command) => {
      let options;
      try {
        options = DoctorOptionsSchema.parse(rawOptions);
      } catch (error) {
        const { isJson } = getEnvironmentState(command);
        handleCliError(error, isJson, ExitCode.VALIDATION);
        return;
      }
      const { isJson, isQuiet, isInteractive } = getEnvironmentState(command, { json: options.json });
      
      if (isInteractive) p.intro(pc.bgCyan(pc.black(" db-mcp doctor ")));

      let hasErrors = false;
      let exitCode: number = ExitCode.SUCCESS;
      const jsonReport = {
        valid: false,
        warnings: [] as string[],
        errors: [] as string[],
      };

      let s1;
      if (isInteractive) {
        s1 = p.spinner();
        s1.start("Loading configuration");
      }

      let fileConfig: Partial<McpServerConfig> = {};
      try {
        const loaded = loadConfigFile(options.config);
        if (loaded) {
          fileConfig = loaded;
          if (s1) s1.stop("Configuration file loaded successfully");
          else if (!isJson && !isQuiet) console.error(pc.green("Configuration file loaded successfully"));
        } else {
          if (s1) s1.stop(pc.yellow("No configuration file found, using defaults and environment variables"));
          else if (!isJson && !isQuiet) console.error(pc.yellow("No configuration file found, using defaults and environment variables"));
          jsonReport.warnings.push("No configuration file found, using defaults and environment variables");
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (s1) {
            s1.stop(pc.red(`Error loading configuration file: ${msg}`));
        } else if (!isJson) {
            console.error(pc.red(`Error loading configuration file: ${msg}`));
        }
        jsonReport.errors.push(`Error loading configuration file: ${msg}`);
        hasErrors = true;
        exitCode = Math.max(exitCode, ExitCode.VALIDATION);
      }

      const envConfig = loadEnvConfig();
      const merged = {
        ...DEFAULT_CONFIG,
        ...fileConfig,
        ...envConfig,
        databases: [
          ...(fileConfig.databases ?? []),
          ...(envConfig.databases ?? []),
        ],
      };

      let s2;
      if (isInteractive) {
        s2 = p.spinner();
        s2.start("Validating configuration schema");
      }

      try {
        McpServerConfigSchema.parse(merged);
        if (s2) s2.stop(pc.green("Configuration schema is valid"));
        else if (!isJson && !isQuiet) console.error(pc.green("Configuration schema is valid"));
      } catch (error) {
        hasErrors = true;
        exitCode = Math.max(exitCode, ExitCode.VALIDATION); // VALIDATION
        if (s2) s2.stop(pc.red("Configuration schema validation failed"));
        else if (!isJson) console.error(pc.red("Configuration schema validation failed"));
        if (error instanceof ZodError) {
          error.issues.forEach(issue => {
            const path = issue.path.join(".");
            const errMsg = `${path ? `'${path}': ` : ""}${issue.message}`;
            if (!isJson) console.error(pc.red(`  - ${errMsg}`));
            jsonReport.errors.push(`schema: ${errMsg}`);
          });
        }
      }

      let s3;
      if (isInteractive) {
        s3 = p.spinner();
        s3.start("Checking database accessibility");
      }
      
      const databases: DatabaseConfig[] = merged.databases ?? [];
      if (databases.length === 0) {
        hasErrors = true;
        exitCode = Math.max(exitCode, ExitCode.VALIDATION); // VALIDATION
        if (s3) s3.stop(pc.yellow("No databases configured. Server will warn on startup."));
        else if (!isJson) console.error(pc.yellow("No databases configured. Server will warn on startup."));
        jsonReport.errors.push("No databases configured.");
      } else {
        let dbErrors = 0;
        for (const db of databases) {
          if (db.type === "sqlite" && db.connectionString && db.connectionString !== ":memory:") {
            try {
              await fs.access(db.connectionString);
            } catch {
              dbErrors++;
              exitCode = Math.max(exitCode, ExitCode.NOT_FOUND); // NOT_FOUND
              const errMsg = `Cannot access database at ${db.connectionString}`;
              if (!isJson) console.error(pc.red(`  - ${errMsg}`));
              jsonReport.errors.push(`database: ${errMsg}`);
            }
          }
        }
        if (dbErrors > 0) {
          hasErrors = true;
          if (s3) s3.stop(pc.red(`${dbErrors} databases are inaccessible`));
          else if (!isJson) console.error(pc.red(`${dbErrors} databases are inaccessible`));
        } else {
          if (s3) s3.stop(pc.green(`All ${databases.length} configured databases are accessible`));
          else if (!isJson && !isQuiet) console.error(pc.green(`All ${databases.length} configured databases are accessible`));
        }
      }

      jsonReport.valid = !hasErrors;
      const finalExitCode = hasErrors ? (exitCode > 0 ? exitCode : ExitCode.ERROR) : ExitCode.SUCCESS;

      if (isJson) {
        outputJson(jsonReport);
        process.exit(finalExitCode);
      } else {
        if (hasErrors) {
          if (isInteractive) {
            p.outro(pc.red("Doctor found issues with your setup. Please fix them before starting the server."));
          } else {
            console.error(pc.red("Doctor found issues with your setup. Please fix them before starting the server."));
          }
          process.exit(finalExitCode);
        } else {
          if (isInteractive) {
            p.outro(pc.green("Your db-mcp setup looks healthy!"));
          } else {
            console.error(pc.green("Your db-mcp setup looks healthy!"));
          }
        }
      }
    });
}
