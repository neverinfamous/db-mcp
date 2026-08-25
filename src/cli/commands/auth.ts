import type { Command } from "commander";
import pc from "picocolors";
import * as p from "@clack/prompts";
import crypto from "node:crypto";
import { z } from "zod";
import { outputJson, handleCliError, getEnvironmentState } from "../utils.js";
import { ExitCode } from "../constants.js";

const AuthGenerateOptionsSchema = z.object({
  json: z.boolean().optional(),
});

export function registerAuthCommand(program: Command): void {
  const auth = program
    .command("auth")
    .description("Authentication utilities");

  auth
    .command("generate-token")
    .description("Generate a cryptographically secure 32-byte hex token")
    .option("--json", "Output structured JSON")
    .action((rawOptions: unknown, command: Command) => {
      try {
        const options = AuthGenerateOptionsSchema.parse(rawOptions);
        const { isJson, isInteractive } = getEnvironmentState(command, { json: options.json });
        
        const token = crypto.randomBytes(32).toString("hex");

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
      } catch (err: unknown) {
        // auth global options parsing might fail
        const { isJson } = getEnvironmentState(command);
        handleCliError(err, isJson, ExitCode.VALIDATION);
      }
    });
}

