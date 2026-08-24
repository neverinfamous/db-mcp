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

import { z } from "zod";

const DoctorOptionsSchema = z.object({
  config: z.string().optional(),
});

export function registerDoctorCommand(program: Command): void {
  program
    .command("doctor")
    .alias("check")
    .description("Validate current configuration and environment")
    .option("-c, --config <path>", "Path to config file to validate")
    .action(async (rawOptions: unknown) => {
      const options = DoctorOptionsSchema.parse(rawOptions);
      
      p.intro(pc.bgCyan(pc.black(" db-mcp doctor ")));

      let hasErrors = false;

      const s1 = p.spinner();
      s1.start("Loading configuration");

      let fileConfig: Partial<McpServerConfig> = {};
      try {
        fileConfig = loadConfigFile(options.config);
        s1.stop("Configuration file loaded successfully");
      } catch (err: unknown) {
        if (err instanceof Error) {
            s1.stop(pc.yellow(`No configuration file found or loaded: ${err.message}`));
        } else {
            s1.stop(pc.yellow(`No configuration file found or loaded.`));
        }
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

      const s2 = p.spinner();
      s2.start("Validating configuration schema");

      try {
        McpServerConfigSchema.parse(merged);
        s2.stop(pc.green("Configuration schema is valid"));
      } catch (error) {
        hasErrors = true;
        s2.stop(pc.red("Configuration schema validation failed"));
        if (error instanceof ZodError) {
          error.issues.forEach(issue => {
            const path = issue.path.join(".");
            console.error(pc.red(`  - ${path ? `'${path}': ` : ""}${issue.message}`));
          });
        }
      }

      const s3 = p.spinner();
      s3.start("Checking database accessibility");
      
      const databases: DatabaseConfig[] = merged.databases ?? [];
      if (databases.length === 0) {
        hasErrors = true;
        s3.stop(pc.yellow("No databases configured. Server will warn on startup."));
      } else {
        let dbErrors = 0;
        for (const db of databases) {
          if (db.type === "sqlite" && db.connectionString && db.connectionString !== ":memory:") {
            try {
              await fs.access(db.connectionString);
            } catch {
              dbErrors++;
              console.error(pc.red(`  - Cannot access database at ${db.connectionString}`));
            }
          }
        }
        if (dbErrors > 0) {
          hasErrors = true;
          s3.stop(pc.red(`${dbErrors} databases are inaccessible`));
        } else {
          s3.stop(pc.green(`All ${databases.length} configured databases are accessible`));
        }
      }

      if (hasErrors) {
        p.outro(pc.red("Doctor found issues with your setup. Please fix them before starting the server."));
        process.exit(1);
      } else {
        p.outro(pc.green("Your db-mcp setup looks healthy!"));
      }
    });
}
