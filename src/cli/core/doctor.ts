import { ZodError } from "zod";
import { loadEnvConfig } from "../env.js";
import { loadConfigFile } from "../config-loader.js";
import { McpServerConfigSchema } from "../schema.js";
import { DEFAULT_CONFIG } from "../../server/mcp-server.js";
import type { McpServerConfig, DatabaseConfig } from "../../types/index.js";
import { ExitCode } from "../constants.js";
import { checkDatabaseAccessibility } from "../../utils/index.js";
import { z } from "zod";

export const DoctorOptionsSchema = z.object({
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
  
  const mergedOauth = (fileConfig.oauth || envConfig.oauth) ? {
    ...(fileConfig.oauth ?? {}),
    ...(envConfig.oauth ?? {})
  } : undefined;

  const mergedAuditBackup = (fileConfig.audit?.backup || envConfig.audit?.backup) ? {
    ...(fileConfig.audit?.backup ?? {}),
    ...(envConfig.audit?.backup ?? {})
  } : undefined;

  const mergedAudit = (fileConfig.audit || envConfig.audit) ? {
    ...(fileConfig.audit ?? {}),
    ...(envConfig.audit ?? {}),
    ...(mergedAuditBackup ? { backup: mergedAuditBackup } : {})
  } : undefined;

  const merged = {
    ...DEFAULT_CONFIG,
    ...fileConfig,
    ...envConfig,
    ...(mergedOauth ? { oauth: mergedOauth } : {}),
    ...(mergedAudit ? { audit: mergedAudit } : {}),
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
