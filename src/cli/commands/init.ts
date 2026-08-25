import type { Command } from "commander";
import * as p from "@clack/prompts";
import pc from "picocolors";
import fs from "node:fs/promises";
import path from "node:path";
import type { McpServerConfig, DatabaseConfig } from "../../types/index.js";
import { z } from "zod";
import { ExitCode } from "../constants.js";
import { outputJson, handleCliError, getEnvironmentState } from "../utils.js";

const InitOptionsSchema = z.object({
  yes: z.boolean().optional(),
  json: z.boolean().optional(),
  force: z.boolean().optional(),
});

export function registerInitCommand(program: Command): void {
  program
    .command("init")
    .description("Interactive wizard to initialize db-mcp.config.json")
    .option("-y, --yes", "Skip interactive prompts and use defaults")
    .option("-f, --force", "Overwrite existing configuration file without prompting")
    .option("--json", "Output structured JSON on completion (implies --yes)")
    .action(async (rawOptions: unknown, command: Command) => {
      let options;
      try {
        options = InitOptionsSchema.parse(rawOptions);
      } catch (error) {
        // Need to parse options partially for JSON state, or fallback to global
        const { isJson } = getEnvironmentState(command);
        handleCliError(error, isJson, ExitCode.VALIDATION);
        return;
      }
      const envState = getEnvironmentState(command, { json: options.json, yes: options.yes });
      const { isJson, isQuiet, isInteractive, isNonInteractive } = envState;

      if (isNonInteractive && !options.yes && !options.json) {
        handleCliError(
          new Error("Interactive prompts are unavailable in this environment. Please run with --yes to accept default configuration."),
          isJson,
          ExitCode.VALIDATION
        );
        return;
      }

      const config: Partial<McpServerConfig> = { databases: [] };

      if (isInteractive) {
        p.intro(pc.bgCyan(pc.black(" db-mcp configuration wizard ")));
      }

      if (isNonInteractive) {
        config.transport = "stdio";
        if (config.databases) {
          config.databases.push({
            type: "sqlite",
            connectionString: ":memory:",
          });
        }
      } else {
        const transport = await p.select({
          message: "Which transport protocol will this server use?",
          options: [
            { value: "stdio", label: "stdio (Local integrations, Claude Desktop)" },
            { value: "http", label: "http (Networked, remote agents)" },
            { value: "sse", label: "sse (Server-sent events)" },
          ],
        });

        if (p.isCancel(transport)) {
          p.cancel("Wizard cancelled.");
          process.exit(ExitCode.SUCCESS);
        }

        config.transport = transport;

        if (transport === "http" || transport === "sse") {
          const port = await p.text({
            message: "What port should the server listen on?",
            defaultValue: "3000",
          });
          if (p.isCancel(port)) {
            process.exit(ExitCode.SUCCESS);
          }
          config.port = parseInt(port, 10);
        }

        const dbType = await p.select({
          message: "Which SQLite backend do you want to use?",
          options: [
            { value: "wasm", label: "WASM (sql.js) - Sandbox friendly, lightweight" },
            { value: "native", label: "Native (better-sqlite3) - Performant, extensions support" },
          ],
        });

        if (p.isCancel(dbType)) {
            process.exit(ExitCode.SUCCESS);
        }

        const dbPath = await p.text({
          message: "Path to your SQLite database (e.g. ./data.db):",
          placeholder: "./data.db",
        });

        if (p.isCancel(dbPath)) {
            process.exit(ExitCode.SUCCESS);
        }

        const dbObj: DatabaseConfig = {
          type: "sqlite",
          connectionString: dbPath,
        };

        if (dbType === "native") {
          dbObj.options = { backend: "better-sqlite3" };
        }

        if (config.databases) {
          config.databases.push(dbObj);
        }
      }

      const filename = "db-mcp.config.json";
      const fullPath = path.join(process.cwd(), filename);

      try {
        await fs.access(fullPath);
        // File exists
        if (!options.force) {
          if (isNonInteractive || isJson) {
            handleCliError(new Error(`Configuration file ${filename} already exists. Use --force to overwrite.`), isJson, ExitCode.VALIDATION);
            return;
          } else {
            const shouldOverwrite = await p.confirm({
              message: `Configuration file ${filename} already exists. Overwrite?`,
              initialValue: false,
            });
            if (shouldOverwrite === false || p.isCancel(shouldOverwrite)) {
              p.cancel("Wizard cancelled.");
              process.exit(ExitCode.SUCCESS);
            }
          }
        }
      } catch {
        // File does not exist or cannot be accessed, proceed
      }
      
      let s;
      if (isInteractive) {
        s = p.spinner();
        s.start("Writing configuration file...");
      }
      
      try {
        await fs.writeFile(fullPath, JSON.stringify(config, null, 2), "utf-8");
        if (isJson) {
          outputJson({ success: true, path: fullPath, config });
        } else if (s) {
          s.stop(`Successfully wrote configuration to ${filename}`);
          p.outro(`You can now run ${pc.cyan("db-mcp start -c " + filename)}`);
        } else if (!isQuiet) {
          console.error(pc.green(`Successfully wrote configuration to ${filename}`));
        }
      } catch (err: unknown) {
        if (s) {
          s.stop();
        }
        handleCliError(err, isJson, ExitCode.ERROR);
      }
    });
}
