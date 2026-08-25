import type { Command } from "commander";
import pc from "picocolors";
import * as p from "@clack/prompts";

import { ExitCode } from "../constants.js";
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
      // Validate schema solely for proper error exit codes early
      try {
        DoctorOptionsSchema.parse(rawOptions);
      } catch (error) {
        const { isJson } = getEnvironmentState(command);
        handleCliError(error, isJson, ExitCode.VALIDATION);
        return;
      }
      
      const { isJson, isQuiet, isInteractive } = getEnvironmentState(command);
      
      if (isInteractive) p.intro(pc.bgCyan(pc.black(" db-mcp doctor ")));

      let s;
      if (isInteractive) {
        s = p.spinner();
        s.start("Analyzing configuration and environment");
      }

      let report: DoctorReport;
      try {
        report = await analyzeSetup(rawOptions);
      } catch (error) {
        if (s) s.stop(pc.red("Doctor check failed unexpectedly"));
        handleCliError(error, isJson, ExitCode.ERROR);
        return;
      }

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
    });
}
