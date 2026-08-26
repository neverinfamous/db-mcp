import type { Command } from "commander";
import pc from "picocolors";
import * as p from "@clack/prompts";

import { outputJson, getEnvironmentState, handleCliError } from "../utils.js";
import { DoctorOptionsSchema, analyzeSetup } from "../core/doctor.js";
import type { DoctorReport } from "../core/doctor.js";

export function registerDoctorCommand(program: Command): void {
  program
    .command("doctor")
    .alias("check")
    .description("Validate current configuration and environment")
    .option("-c, --config <path>", "Path to config file to validate")
    .action(async (rawOptions: unknown, command: Command) => {
      const { isJson, isQuiet, isInteractive } = getEnvironmentState(command);
      let s;

      try {
        // Validate schema solely for proper error exit codes early
        DoctorOptionsSchema.parse(rawOptions);
        
        if (isInteractive) p.intro(pc.bgCyan(pc.black(" db-mcp doctor ")));

        if (isInteractive) {
          s = p.spinner();
          s.start("Analyzing configuration and environment");
        }

        const report: DoctorReport = await analyzeSetup(rawOptions);

        if (s) {
          if (report.valid) {
            s.stop(pc.green("Analysis complete"));
          } else {
            s.stop(pc.red("Analysis complete - Issues detected"));
          }
        }

        if (isJson) {
          outputJson({
            valid: report.valid,
            warnings: report.warnings,
            errors: report.errors
          });
          process.exit(report.exitCode);
        } else {
          if (!isQuiet) {
            if (isInteractive) {
               if (report.warnings.length > 0 || report.errors.length > 0) {
                 p.log.step("Diagnostic Report");
               }
               for (const warning of report.warnings) {
                 p.log.warn(warning);
               }
               for (const error of report.errors) {
                 p.log.error(error);
               }
            } else {
               for (const warning of report.warnings) {
                 console.error(pc.yellow(`⚠ ${warning}`));
               }
               for (const error of report.errors) {
                 console.error(pc.red(`✖ ${error}`));
               }
            }
          }

          if (report.valid) {
            if (isInteractive) {
              p.outro(pc.green("✔ Your db-mcp setup looks healthy!"));
            } else if (!isQuiet) {
              console.error(pc.green("Your db-mcp setup looks healthy!"));
            }
          } else {
            if (isInteractive) {
              p.outro(pc.red("✖ Please fix the issues above before starting the server."));
            } else if (!isQuiet) {
              console.error(pc.red("Please fix the issues above before starting the server."));
            }
          }
          process.exit(report.exitCode);
        }
      } catch (error) {
        if (s) s.stop(pc.red("Doctor check failed unexpectedly"));
        handleCliError(error, isJson);
      }
    });
}
