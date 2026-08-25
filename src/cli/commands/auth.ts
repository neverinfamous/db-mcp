import type { Command } from "commander";
import pc from "picocolors";
import crypto from "node:crypto";
import { z } from "zod";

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
      const options = AuthGenerateOptionsSchema.parse(rawOptions);
      // auth is a subcommand, so the root is parent.parent
      const globalOpts = command.parent?.parent?.opts() ?? command.parent?.opts() ?? {};
      const isJson = options.json ?? globalOpts["json"] === true;
      const isQuiet = globalOpts["quiet"] === true;
      
      const token = crypto.randomBytes(32).toString("hex");

      if (isJson) {
        process.stdout.write(JSON.stringify({ token }, null, 2) + "\n");
      } else if (isQuiet) {
        process.stdout.write(token + "\n");
      } else {
        // Decorative UI goes to stderr
        console.error(pc.green("✔ Generated secure bearer token:"));
        console.error(pc.gray("------------------------------------------------------------------"));
        
        // Payload strictly to stdout for piping
        process.stdout.write(token + "\n");
        
        console.error(pc.gray("------------------------------------------------------------------"));
        console.error(pc.cyan("Store this securely in your .env file as ") + pc.bold("MCP_AUTH_TOKEN="));
      }
    });
}
