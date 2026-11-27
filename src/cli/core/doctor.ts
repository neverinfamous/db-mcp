import { ZodError } from "zod";
import { loadEnvConfig } from "../env.js";
import { loadConfigFile } from "../config-loader.js";
import { resolveServerConfig } from "./start.js";
import type {
  McpServerConfig,
  McpServerConfigLayer,
  DatabaseConfig,
} from "../../types/index.js";
import { ExitCode } from "../constants.js";
import { checkDatabaseAccessibility } from "../../utils/index.js";
import { redactString } from "../../utils/redaction.js";
import { z } from "zod";

export const DoctorOptionsSchema = z.object({
  config: z
    .string()
    .refine((s) => s.trim().length > 0, { message: "config must not be empty" })
    .optional(),
});

export interface DoctorReport {
  valid: boolean;
  exitCode: number;
  warnings: string[];
  errors: string[];
}

export async function analyzeSetup(
  rawOptions: unknown,
  fileConfigResolver: (configPath?: string) => McpServerConfigLayer | null = loadConfigFile,
  envConfigResolver: () => McpServerConfigLayer = loadEnvConfig,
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

  let fileConfig: McpServerConfigLayer = {};
  try {
    const loaded = fileConfigResolver(options.config);
    if (loaded) {
      fileConfig = loaded;
    } else {
      report.warnings.push("No configuration file found, using defaults and environment variables");
    }
  } catch (err: unknown) {
    const msg = redactString(err instanceof Error ? err.message : String(err));
    report.errors.push(`Error loading configuration file: ${msg}`);
    hasErrors = true;
    exitCode = Math.max(exitCode, ExitCode.VALIDATION);
  }
  
  let envConfig: McpServerConfigLayer = {};
  try {
    envConfig = envConfigResolver();
  } catch (err: unknown) {
    const msg = redactString(err instanceof Error ? err.message : String(err));
    report.errors.push(`Error loading environment configuration: ${msg}`);
    hasErrors = true;
    exitCode = Math.max(exitCode, ExitCode.VALIDATION);
  }

  let parsedConfig: McpServerConfig | undefined;
  
  try {
    parsedConfig = resolveServerConfig({}, fileConfig, envConfig);
  } catch (error) {
    hasErrors = true;
    exitCode = Math.max(exitCode, ExitCode.VALIDATION);
    if (error instanceof ZodError) {
      error.issues.forEach(issue => {
        const path = issue.path.join(".");
        const errMsg = redactString(`${path ? `'${path}': ` : ""}${issue.message}`);
        report.errors.push(`schema: ${errMsg}`);
      });
    } else {
      report.errors.push(`config: ${redactString(error instanceof Error ? error.message : String(error))}`);
    }
  }

  if (parsedConfig) {
    const databases: DatabaseConfig[] = parsedConfig.databases ?? [];
    if (databases.length === 0) {
      hasErrors = true;
      exitCode = Math.max(exitCode, ExitCode.VALIDATION);
      report.errors.push("No databases configured.");
    } else {
      const accessibilityErrors = await dbAccessibilityChecker(databases);
      if (accessibilityErrors.length > 0) {
        exitCode = Math.max(exitCode, ExitCode.NOT_FOUND);
        for (const errMsg of accessibilityErrors) {
          report.errors.push(`database: ${redactString(errMsg)}`);
        }
        hasErrors = true;
      }
    }
  }

  report.valid = !hasErrors;
  report.exitCode = hasErrors ? (exitCode > 0 ? exitCode : ExitCode.ERROR) : ExitCode.SUCCESS;
  
  return report;
}
