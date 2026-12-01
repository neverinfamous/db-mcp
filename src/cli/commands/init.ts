import type { Command } from "commander";
import pc from "picocolors";
import path from "node:path";
import type * as ClackPromptsModule from "@clack/prompts";
import { generateSecureToken } from "../core/auth.js";
import { z } from "zod";
import { ExitCode } from "../constants.js";
import { outputJson, handleCliError, getEnvironmentState } from "../utils.js";
import { type InitWizardState, generateInitConfig, checkConfigExists, writeInitConfig } from "../core/init.js";
import { getSafeConfig } from "../core/start.js";

type ClackPrompts = typeof ClackPromptsModule;

const InitOptionsSchema = z.object({
  yes: z.boolean().optional(),
  force: z.boolean().optional(),
  dryRun: z.boolean().optional(),
});

async function promptDatabases(
  p: ClackPrompts,
  collected: { type: "wasm" | "native"; path: string }[] = [],
): Promise<{ type: "wasm" | "native"; path: string }[]> {
  const dbCount = collected.length + 1;
  const dbType = await p.select({
    message: `Which SQLite backend do you want to use for database #${dbCount}?`,
    options: [
      { value: "wasm", label: "WASM (sql.js) - Sandbox friendly, lightweight" },
      {
        value: "native",
        label: "Native (better-sqlite3) - Performant, extensions support",
      },
    ],
  });
  if (p.isCancel(dbType)) process.exit(ExitCode.SUCCESS);

  const dbPath = await p.text({
    message: `Path to your SQLite database #${dbCount} (e.g. ./data.db):`,
    placeholder: "./data.db",
    validate: (val: string | undefined) => {
      if (!val || val.trim() === "") return "Database path cannot be empty";
      return;
    },
  });
  if (p.isCancel(dbPath)) process.exit(ExitCode.SUCCESS);

  const updated = [...collected, { type: dbType, path: dbPath.trim() }];
  return updated;
}

async function promptAdvancedSettings(
  p: ClackPrompts,
  state: InitWizardState,
): Promise<void> {
  const advanced = await p.confirm({
    message: "Configure advanced settings? (Auth, Audit, Metrics, Tool Filter)",
    initialValue: false,
  });
  if (p.isCancel(advanced)) process.exit(ExitCode.SUCCESS);
  if (!advanced) return;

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
    p.note(
      pc.green("Generated secure token: ") +
        token +
        pc.cyan("\nThis will be saved in your config."),
      "Auth",
    );
    state.authToken = token;
  } else if (authMode === "oauth") {
    const issuer = await p.text({
      message: "OAuth Issuer URL (e.g., https://auth.example.com):",
      validate: (val) =>
        val !== undefined && val.trim().length > 0 ? undefined : "OAuth Issuer URL cannot be empty",
    });
    if (p.isCancel(issuer)) process.exit(ExitCode.SUCCESS);
    state.oauthIssuer = issuer.trim();

    const audience = await p.text({
      message: "OAuth Audience (e.g., https://api.example.com):",
      validate: (val) =>
        val !== undefined && val.trim().length > 0 ? undefined : "OAuth Audience cannot be empty",
    });
    if (p.isCancel(audience)) process.exit(ExitCode.SUCCESS);
    state.oauthAudience = audience.trim();
  }

  const toolFilter = await p.text({
    message: "Tool filter expression (leave blank for all tools):",
    placeholder: "-admin,+core",
  });
  if (p.isCancel(toolFilter)) process.exit(ExitCode.SUCCESS);
  if (toolFilter.trim()) state.toolFilter = toolFilter.trim();

  const audit = await p.confirm({
    message: "Enable audit logging?",
    initialValue: false,
  });
  if (p.isCancel(audit)) process.exit(ExitCode.SUCCESS);
  if (audit) {
    const auditPath = await p.text({
      message: "Audit log path:",
      defaultValue: "./audit.db",
      validate: (val) =>
        val !== undefined && val.trim().length > 0 ? undefined : "Audit log path cannot be empty",
    });
    if (p.isCancel(auditPath)) process.exit(ExitCode.SUCCESS);
    state.auditLogPath = auditPath.trim();
  }

  const metrics = await p.confirm({
    message: "Enable Prometheus metrics export?",
    initialValue: false,
  });
  if (p.isCancel(metrics)) process.exit(ExitCode.SUCCESS);
  if (metrics) state.enableMetrics = true;
}

async function runInteractiveWizard(p: ClackPrompts): Promise<InitWizardState> {
  const state: InitWizardState = {};
  p.intro(pc.bgCyan(pc.black(" db-mcp configuration wizard ")));

  const transport = await p.select({
    message: "Which transport protocol will this server use?",
    options: [
      { value: "stdio", label: "stdio (Local integrations, Claude Desktop)" },
      { value: "http", label: "http (Networked, Streamable HTTP)" },
    ],
  });
  if (p.isCancel(transport)) {
    p.cancel("Wizard cancelled.");
    process.exit(ExitCode.SUCCESS);
  }
  state.transport = transport;

  if (state.transport === "http") {
    const port = await p.text({
      message: "What port should the server listen on?",
      defaultValue: "3000",
      validate: (val: string | undefined) => {
        const trimmed = val?.trim() ?? "";
        if (trimmed === "") return "Please enter a valid numeric port";
        if (!/^[1-9]\d*$/.test(trimmed)) return "Please enter a valid numeric port (no leading zeros)";
        const num = parseInt(trimmed, 10);
        if (num < 1 || num > 65535) return "Port must be between 1 and 65535";
        return;
      },
    });
    if (p.isCancel(port)) process.exit(ExitCode.SUCCESS);
    state.port = parseInt(port.trim(), 10);
  }

  state.databases = await promptDatabases(p);
  await promptAdvancedSettings(p, state);
  return state;
}

async function confirmOverwriteIfNeeded(
  fullPath: string,
  filename: string,
  force: boolean | undefined,
  isNonInteractive: boolean,
  isJson: boolean,
  p: ClackPrompts | undefined,
): Promise<void> {
  const exists = await checkConfigExists(fullPath);
  if (!exists || force) return;

  if (isNonInteractive || isJson || !p) {
    handleCliError(
      new Error(
        `Configuration file ${filename} already exists. Use --force to overwrite.`,
      ),
      isJson,
      ExitCode.VALIDATION,
    );
  }
  const shouldOverwrite = await p.confirm({
    message: `Configuration file ${filename} already exists. Overwrite?`,
    initialValue: false,
  });
  if (shouldOverwrite === false || p.isCancel(shouldOverwrite)) {
    p.cancel("Wizard cancelled.");
    process.exit(ExitCode.SUCCESS);
  }
}

async function runInitAction(
  rawOptions: unknown,
  command: Command,
): Promise<void> {
  const { isJson } = getEnvironmentState(command);
  let spinner: ReturnType<ClackPrompts["spinner"]> | undefined;

  try {
    const options = InitOptionsSchema.parse(rawOptions);
    const { isQuiet, isInteractive, isNonInteractive } = getEnvironmentState(
      command,
      { yes: options.yes },
    );

    if (isNonInteractive && !options.yes) {
      handleCliError(
        new Error(
          "Interactive prompts are unavailable in this environment. Please run with --yes to accept default configuration.",
        ),
        isJson,
        ExitCode.VALIDATION,
      );
    }

    const clack = isInteractive ? await import("@clack/prompts") : undefined;
    const state: InitWizardState = clack
      ? await runInteractiveWizard(clack)
      : {};
    const config = generateInitConfig(state);
    const safeConfig = getSafeConfig(config);

    if (options.dryRun) {
      if (isJson) {
        outputJson({ success: true, dryRun: true, config: safeConfig });
      } else {
        process.stdout.write(JSON.stringify(safeConfig, null, 2) + "\n");
      }
      process.exit(ExitCode.SUCCESS);
    }

    const filename = "db-mcp.config.json";
    const fullPath = path.join(process.cwd(), filename);
    await confirmOverwriteIfNeeded(
      fullPath,
      filename,
      options.force,
      isNonInteractive,
      isJson,
      clack,
    );

    if (clack) {
      spinner = clack.spinner();
      spinner.start("Writing configuration file...");
    }

    await writeInitConfig(config, fullPath);

    if (isJson) {
      outputJson({ success: true, path: fullPath, config: safeConfig });
    } else if (spinner && clack) {
      spinner.stop(`Successfully wrote configuration to ${filename}`);
      clack.outro(`You can now run ${pc.cyan("db-mcp start -c " + filename)}`);
    } else if (!isQuiet) {
      console.error(pc.green(`Successfully wrote configuration to ${filename}`));
    }
    process.exit(ExitCode.SUCCESS);
  } catch (err: unknown) {
    if (spinner) spinner.stop();
    handleCliError(err, isJson);
  }
}

export function registerInitCommand(program: Command): void {
  program
    .command("init")
    .description("Interactive wizard to initialize db-mcp.config.json")
    .option("-y, --yes", "Skip interactive prompts and use defaults")
    .option("-f, --force", "Overwrite existing configuration file without prompting")
    .option("--dry-run", "Preview the generated configuration without writing it to disk")
    .action(runInitAction);
}
