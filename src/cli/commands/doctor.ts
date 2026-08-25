import type { Command } from "commander";
import pc from "picocolors";
import * as p from "@clack/prompts";

import { ZodError } from "zod";
import { loadEnvConfig } from "../env.js";
import { loadConfigFile } from "../config-loader.js";
import { McpServerConfigSchema } from "../schema.js";
import { DEFAULT_CONFIG } from "../../server/mcp-server.js";
import type { McpServerConfig, DatabaseConfig } from "../../types/index.js";
import { ExitCode } from "../constants.js";
import { outputJson, getEnvironmentState, handleCliError } from "../utils.js";

import { checkDatabaseAccessibility } from "../../utils/index.js";
import { z } from "zod";

const DoctorOptionsSchema = z.object({
  config: z.string().optional(),
});

export interface DoctorReport {
  valid: boolean;
  exitCode: number;
  warnings: string[];
  errors: string[];
}

export async function analyzeSetup(
  rawOptions: unknown,
  fileConfigResolver: (configPath?: string) => Partial<McpServerConfig> | null = loadConfigFile,
  envConfigResolver: () => Partial<McpServerConfig> = loadEnvConfig,
  dbAccessibilityChecker: (databases: DatabaseConfig[]) => Promise<string[]> = checkDatabaseAccessibility
): Promise<DoctorReport> {
  const options = DoctorOptionsSchema.parse(rawOptions);
  
  let hasErrors = false;
  let exitCode: number = ExitCode.SUCCESS;
  const report: DoctorReport = {
    valid: false,
    exitCode: ExitCode.SUCCESS,
    warnings: [],
    errors: [],
  };

  let fileConfig: Partial<McpServerConfig> = {};
  try {
    const loaded = fileConfigResolver(options.config);
    if (loaded) {
      fileConfig = loaded;
    } else {
      report.warnings.push("No configuration file found, using defaults and environment variables");
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    report.errors.push(`Error loading configuration file: ${msg}`);
    hasErrors = true;
    exitCode = Math.max(exitCode, ExitCode.VALIDATION);
  }

  const envConfig = envConfigResolver();
  const merged = {
    ...DEFAULT_CONFIG,
    ...fileConfig,
    ...envConfig,
    databases: [
      ...(fileConfig.databases ?? []),
      ...(envConfig.databases ?? []),
    ],
  };

  try {
    McpServerConfigSchema.parse(merged);
  } catch (error) {
    hasErrors = true;
    exitCode = Math.max(exitCode, ExitCode.VALIDATION);
    if (error instanceof ZodError) {
      error.issues.forEach(issue => {
        const path = issue.path.join(".");
        const errMsg = `${path ? `'${path}': ` : ""}${issue.message}`;
        report.errors.push(`schema: ${errMsg}`);
      });
    }
  }

  const databases: DatabaseConfig[] = merged.databases ?? [];
  if (databases.length === 0) {
    hasErrors = true;
    exitCode = Math.max(exitCode, ExitCode.VALIDATION);
    report.errors.push("No databases configured.");
  } else {
    const accessibilityErrors = await dbAccessibilityChecker(databases);
    if (accessibilityErrors.length > 0) {
      exitCode = Math.max(exitCode, ExitCode.NOT_FOUND);
      for (const errMsg of accessibilityErrors) {
        report.errors.push(`database: ${errMsg}`);
      }
      hasErrors = true;
    }
  }

  report.valid = !hasErrors;
  report.exitCode = hasErrors ? (exitCode > 0 ? exitCode : ExitCode.ERROR) : ExitCode.SUCCESS;
  
  return report;
}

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
