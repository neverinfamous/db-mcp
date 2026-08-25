import type { Command } from "commander";
import * as p from "@clack/prompts";
import pc from "picocolors";
import fs from "node:fs/promises";
import path from "node:path";
import type { McpServerConfig, DatabaseConfig } from "../../types/index.js";
import { generateSecureToken } from "./auth.js";
import { z } from "zod";
import { ExitCode } from "../constants.js";
import { outputJson, handleCliError, getEnvironmentState } from "../utils.js";

const InitOptionsSchema = z.object({
  yes: z.boolean().optional(),
  force: z.boolean().optional(),
});

export interface InitWizardState {
  transport?: "stdio" | "http" | "sse";
  port?: number;
  databases?: { type: "wasm" | "native"; path: string }[];
  authToken?: string;
  oauthIssuer?: string;
  toolFilter?: string;
  auditLogPath?: string;
  enableMetrics?: boolean;
}

export function generateInitConfig(state: InitWizardState = {}): Partial<McpServerConfig> {
  const config: Partial<McpServerConfig> = { databases: [] };
  
  if (state.transport) {
    config.transport = state.transport;
    if (state.transport === "http" || state.transport === "sse") {
      config.port = state.port ?? 3000;
    }
  } else {
    config.transport = "stdio";
  }

  if (state.databases && state.databases.length > 0) {
    for (const db of state.databases) {
      const dbObj: DatabaseConfig = {
        type: "sqlite",
        connectionString: db.path,
      };
      if (db.type === "native") {
        dbObj.options = { backend: "better-sqlite3" };
      }
      config.databases?.push(dbObj);
    }
  } else {
    config.databases?.push({
      type: "sqlite",
      connectionString: ":memory:",
    });
  }

  if (state.authToken) config.authToken = state.authToken;
  if (state.oauthIssuer) config.oauth = { enabled: true, issuer: state.oauthIssuer, authorizationServerUrl: state.oauthIssuer };
  if (state.toolFilter) config.toolFilter = state.toolFilter;
  if (state.auditLogPath) config.audit = { enabled: true, logPath: state.auditLogPath, redact: true, auditReads: false, maxSizeBytes: 10485760 };
  if (state.enableMetrics) config.metricsExport = "prometheus";

  return config;
}

export async function checkConfigExists(fullPath: string, fsModule = fs): Promise<boolean> {
  try {
    await fsModule.access(fullPath);
    return true;
  } catch {
    return false;
  }
}

export async function writeInitConfig(config: Partial<McpServerConfig>, fullPath: string, fsModule = fs): Promise<void> {
  await fsModule.writeFile(fullPath, JSON.stringify(config, null, 2), "utf-8");
}

export function registerInitCommand(program: Command): void {
  program
    .command("init")
    .description("Interactive wizard to initialize db-mcp.config.json")
    .option("-y, --yes", "Skip interactive prompts and use defaults")
    .option("-f, --force", "Overwrite existing configuration file without prompting")
    .action(async (rawOptions: unknown, command: Command) => {
      let options;
      try {
        options = InitOptionsSchema.parse(rawOptions);
      } catch (error) {
        const { isJson } = getEnvironmentState(command);
        handleCliError(error, isJson, ExitCode.VALIDATION);
        return;
      }
      const envState = getEnvironmentState(command, { yes: options.yes });
      const { isJson, isQuiet, isInteractive, isNonInteractive } = envState;

      if (isNonInteractive && !options.yes && !isJson) {
        handleCliError(
          new Error("Interactive prompts are unavailable in this environment. Please run with --yes to accept default configuration."),
          isJson,
          ExitCode.VALIDATION
        );
        return;
      }

      const state: InitWizardState = {};

      if (isInteractive) {
        p.intro(pc.bgCyan(pc.black(" db-mcp configuration wizard ")));
        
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
        state.transport = transport;

        if (state.transport === "http" || state.transport === "sse") {
          const port = await p.text({
            message: "What port should the server listen on?",
            defaultValue: "3000",
          });
          if (p.isCancel(port)) process.exit(ExitCode.SUCCESS);
          state.port = parseInt(port, 10);
        }

        state.databases = [];
        let addAnotherDb = true;
        let dbCount = 1;
        while (addAnotherDb) {
          const dbType = await p.select({
            message: `Which SQLite backend do you want to use for database #${dbCount}?`,
            options: [
              { value: "wasm", label: "WASM (sql.js) - Sandbox friendly, lightweight" },
              { value: "native", label: "Native (better-sqlite3) - Performant, extensions support" },
            ],
          });

          if (p.isCancel(dbType)) process.exit(ExitCode.SUCCESS);

          const dbPath = await p.text({
            message: `Path to your SQLite database #${dbCount} (e.g. ./data.db):`,
            placeholder: "./data.db",
          });

          if (p.isCancel(dbPath)) process.exit(ExitCode.SUCCESS);
          
          state.databases.push({ type: dbType, path: dbPath });
          
          const confirmAddAnother = await p.confirm({
            message: "Add another database?",
            initialValue: false,
          });
          
          if (p.isCancel(confirmAddAnother)) process.exit(ExitCode.SUCCESS);
          addAnotherDb = confirmAddAnother;
          dbCount++;
        }

        const advanced = await p.confirm({
          message: "Configure advanced settings? (Auth, Audit, Metrics, Tool Filter)",
          initialValue: false,
        });

        if (p.isCancel(advanced)) process.exit(ExitCode.SUCCESS);

        if (advanced) {
          const authMode = await p.select({
            message: "How should the server authenticate clients?",
            options: [
              { value: "none", label: "None (Open access)" },
              { value: "token", label: "Static Bearer Token" },
              { value: "oauth", label: "OAuth 2.1" },
            ],
          });
          if (p.isCancel(authMode)) process.exit(ExitCode.SUCCESS);

          if (authMode === "token") {
            const token = generateSecureToken();
            p.note(pc.green("Generated secure token: ") + token + pc.cyan("\nThis will be saved in your config."), "Auth");
            state.authToken = token;
          } else if (authMode === "oauth") {
            const issuer = await p.text({
              message: "OAuth Issuer URL (e.g., https://auth.example.com):",
            });
            if (p.isCancel(issuer)) process.exit(ExitCode.SUCCESS);
            state.oauthIssuer = issuer;
          }

          const toolFilter = await p.text({
            message: "Tool filter expression (leave blank for all tools):",
            placeholder: "-admin,+core",
          });
          if (p.isCancel(toolFilter)) process.exit(ExitCode.SUCCESS);
          if (toolFilter) state.toolFilter = toolFilter;

          const audit = await p.confirm({ message: "Enable audit logging?", initialValue: false });
          if (p.isCancel(audit)) process.exit(ExitCode.SUCCESS);
          if (audit) {
            const auditPath = await p.text({
              message: "Audit log path:",
              defaultValue: "./audit.jsonl",
            });
            if (p.isCancel(auditPath)) process.exit(ExitCode.SUCCESS);
            state.auditLogPath = auditPath;
          }

          const metrics = await p.confirm({ message: "Enable Prometheus metrics export?", initialValue: false });
          if (p.isCancel(metrics)) process.exit(ExitCode.SUCCESS);
          if (metrics) state.enableMetrics = true;
        }
      }

      const config = generateInitConfig(state);

      const filename = "db-mcp.config.json";
      const fullPath = path.join(process.cwd(), filename);

      const exists = await checkConfigExists(fullPath);
      
      if (exists && !options.force) {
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
      
      let s;
      if (isInteractive) {
        s = p.spinner();
        s.start("Writing configuration file...");
      }
      
      try {
        await writeInitConfig(config, fullPath);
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
