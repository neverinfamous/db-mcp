import type { Command } from "commander";
import pc from "picocolors";
import * as p from "@clack/prompts";
import { generateSecureToken } from "../core/auth.js";
import { outputJson, handleCliError, getEnvironmentState } from "../utils.js";
import { ExitCode } from "../constants.js";
import { loadEnvConfig } from "../env.js";
import { loadConfigFile } from "../config-loader.js";
import { resolveServerConfig } from "../core/start.js";
import { AuthStatusOptionsSchema } from "../core/auth.js";
import { redactString } from "../../utils/redaction.js";

function handleAuthStatusAction(rawOptions: unknown, command: Command): void {
  const { isJson, isInteractive, isQuiet } = getEnvironmentState(command);

  if (isInteractive) p.intro(pc.bgCyan(pc.black(" db-mcp auth status ")));

  try {
    const options = AuthStatusOptionsSchema.parse(rawOptions);
    const fileConfig = loadConfigFile(options.config) ?? {};
    const envConfig = loadEnvConfig();
    const parsedConfig = resolveServerConfig({}, fileConfig, envConfig);

    let authMode = "none";
    if (parsedConfig.oauth?.enabled === true) {
      authMode = "oauth";
    } else if (parsedConfig.authToken) {
      authMode = "token";
    }

    if (isJson) {
      outputJson({ mode: authMode });
    } else if (isInteractive) {
      if (authMode === "token") {
        p.log.success("Authentication mode: " + pc.green("Static Bearer Token"));
        p.note("A static token is configured and active.", "Status");
      } else if (authMode === "oauth") {
        p.log.success("Authentication mode: " + pc.green("OAuth 2.1"));
        const issuerDisplay =
          parsedConfig.oauth?.issuer ??
          parsedConfig.oauth?.authorizationServerUrl ??
          "(not configured)";
        p.note(`Configured with issuer: ${redactString(issuerDisplay)}`, "Status");
      } else {
        p.log.warn("Authentication mode: " + pc.yellow("None (Open Access)"));
        p.note("The server is currently running with NO authentication.", "Status");
      }
      p.outro("Status check complete.");
    } else if (!isQuiet) {
      if (authMode === "none") {
        console.error(pc.yellow("Warning: The server is currently configured for Open Access (No Authentication)."));
      } else {
        console.error(pc.green(`Authentication mode: ${authMode}`));
      }
    }

    process.exit(ExitCode.SUCCESS);
  } catch (error) {
    handleCliError(error, isJson, ExitCode.VALIDATION);
  }
}

export function registerAuthCommand(program: Command): void {
  const auth = program
    .command("auth")
    .description("Authentication utilities");

  auth
    .command("generate")
    .alias("generate-token")
    .description("Generate a cryptographically secure 32-byte hex token")
    .action((_rawOptions: unknown, command: Command) => {
      try {
        const { isJson, isInteractive } = getEnvironmentState(command);
        
        const token = generateSecureToken();

        if (isJson) {
          outputJson({ token });
        } else if (!isInteractive) {
          process.stdout.write(token + "\n");
        } else {
          p.intro(pc.bgCyan(pc.black(" db-mcp auth ")));
          p.note(
            pc.green("✔ Generated secure bearer token:") + "\n\n" +
            pc.cyan("Store this securely in your .env file as ") + pc.bold("MCP_AUTH_TOKEN="),
            "Success"
          );
          process.stdout.write(token + "\n");
          p.outro("Token generated.");
        }
        process.exit(ExitCode.SUCCESS);
      } catch (err: unknown) {
        // auth global options parsing might fail
        const { isJson } = getEnvironmentState(command);
        handleCliError(err, isJson, ExitCode.VALIDATION);
      }
    });

  auth
    .command("status")
    .description("Check the authentication status based on current configuration")
    .option("-c, --config <path>", "Path to config file to load")
    .action(handleAuthStatusAction);
}

