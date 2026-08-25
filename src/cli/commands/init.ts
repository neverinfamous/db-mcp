import type { Command } from "commander";
import * as p from "@clack/prompts";
import pc from "picocolors";
import fs from "node:fs/promises";
import path from "node:path";
import type { McpServerConfig, DatabaseConfig } from "../../types/index.js";
import { z } from "zod";

const InitOptionsSchema = z.object({
  yes: z.boolean().optional(),
  json: z.boolean().optional(),
});

export function registerInitCommand(program: Command): void {
  program
    .command("init")
    .description("Interactive wizard to initialize db-mcp.config.json")
    .option("-y, --yes", "Skip interactive prompts and use defaults")
    .option("--json", "Output structured JSON on completion (implies --yes if no TTY or CI)")
    .action(async (rawOptions: unknown, command: Command) => {
      const options = InitOptionsSchema.parse(rawOptions);
      const globalOpts = command.parent?.opts() ?? {};
      const isJson = options.json ?? globalOpts["json"] === true;
      const isQuiet = globalOpts["quiet"] === true;
      const isCi = process.env["CI"] === "true" || process.env["CI"] === "1";
      const isTty = process.stdout.isTTY && process.stdin.isTTY;
      const isNonInteractive = options.yes ?? (isCi || !isTty);
      
      const config: Partial<McpServerConfig> = { databases: [] };

      if (!isJson && !isNonInteractive && !isQuiet) {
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
          process.exit(0);
        }

        config.transport = transport;

        if (transport === "http" || transport === "sse") {
          const port = await p.text({
            message: "What port should the server listen on?",
            defaultValue: "3000",
          });
          if (p.isCancel(port)) {
            process.exit(0);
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
            process.exit(0);
        }

        const dbPath = await p.text({
          message: "Path to your SQLite database (e.g. ./data.db):",
          placeholder: "./data.db",
        });

        if (p.isCancel(dbPath)) {
            process.exit(0);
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
      
      let s;
      if (!isJson && !isNonInteractive && !isQuiet) {
        s = p.spinner();
        s.start("Writing configuration file...");
      }
      
      try {
        await fs.writeFile(fullPath, JSON.stringify(config, null, 2), "utf-8");
        if (isJson) {
          process.stdout.write(JSON.stringify({ success: true, path: fullPath, config }, null, 2) + "\n");
        } else if (s) {
          s.stop(`Successfully wrote configuration to ${filename}`);
          p.outro(`You can now run ${pc.cyan("db-mcp start -c " + filename)}`);
        } else if (!isQuiet) {
          console.error(pc.green(`Successfully wrote configuration to ${filename}`));
        }
      } catch (err: unknown) {
        if (isJson) {
          const errMsg = err instanceof Error ? err.message : String(err);
          process.stdout.write(JSON.stringify({ valid: false, errors: [errMsg] }, null, 2) + "\n");
        } else {
          if (s) {
            s.stop();
          }
          if (err instanceof Error) {
              console.error(pc.red(`Failed to write configuration: ${err.message}`));
          } else {
              console.error(pc.red("Failed to write configuration."));
          }
        }
        process.exit(1);
      }
    });
}
