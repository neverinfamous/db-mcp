import type { Command } from "commander";
import pc from "picocolors";
import type * as ClackPrompts from "@clack/prompts";

import { outputJson, getEnvironmentState, handleCliError } from "../utils.js";
import { DoctorOptionsSchema, analyzeSetup } from "../core/doctor.js";
import type { DoctorReport } from "../core/doctor.js";

function renderDoctorTextReport(
  report: DoctorReport,
  clack: typeof ClackPrompts | undefined,
  isQuiet: boolean,
): void {
  if (!isQuiet) {
    if (clack) {
      if (report.warnings.length > 0 || report.errors.length > 0) {
        clack.log.step("Diagnostic Report");
      }
      for (const warning of report.warnings) clack.log.warn(warning);
      for (const error of report.errors) clack.log.error(error);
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
    if (clack) {
      clack.outro(pc.green("✔ Your db-mcp setup looks healthy!"));
    } else if (!isQuiet) {
      console.error(pc.green("Your db-mcp setup looks healthy!"));
    }
    return;
  }

  if (clack) {
    clack.outro(pc.red("✖ Please fix the issues above before starting the server."));
  } else if (!isQuiet) {
    console.error(
      pc.red("Please fix the issues above before starting the server."),
    );
  }
}

export function registerDoctorCommand(program: Command): void {
  program
    .command("doctor")
    .alias("check")
    .description("Validate current configuration and environment")
    .option("-c, --config <path>", "Path to config file to validate")
    .action(async (rawOptions: unknown, command: Command) => {
      const { isJson, isQuiet, isInteractive } = getEnvironmentState(command);
      let s: { start(msg?: string): void; stop(msg?: string): void } | undefined;

      try {
        // Validate schema solely for proper error exit codes early
        DoctorOptionsSchema.parse(rawOptions);

        const clack = isInteractive ? await import("@clack/prompts") : undefined;
        if (clack) {
          clack.intro(pc.bgCyan(pc.black(" db-mcp doctor ")));
          s = clack.spinner();
          s.start("Analyzing configuration and environment");
        }

        const report: DoctorReport = await analyzeSetup(rawOptions);

        if (s) {
          s.stop(
            report.valid
              ? pc.green("Analysis complete")
              : pc.red("Analysis complete - Issues detected"),
          );
        }

        if (isJson) {
          outputJson({
            valid: report.valid,
            warnings: report.warnings,
            errors: report.errors,
          });
          process.exit(report.exitCode);
        }

        renderDoctorTextReport(report, clack, isQuiet);
        process.exit(report.exitCode);
      } catch (error) {
        if (s) s.stop(pc.red("Doctor check failed unexpectedly"));
        handleCliError(error, isJson);
      }
    });
}
