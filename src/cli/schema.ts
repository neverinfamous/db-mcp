import path from "node:path";
import { z } from "zod";

const nonBlankString = z
  .string()
  .refine((s) => s.trim().length > 0, "Value cannot be blank or whitespace-only");

export const DatabaseConfigSchema = z
  .object({
    type: z.literal("sqlite"),
    connectionString: nonBlankString.optional(),
    options: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export const OAuthConfigSchema = z
  .object({
    enabled: z.boolean(),
    authorizationServerUrl: nonBlankString.optional(),
    tokenEndpoint: nonBlankString.optional(),
    jwksUri: nonBlankString.optional(),
    audience: nonBlankString.optional(),
    issuer: nonBlankString.optional(),
    clockTolerance: z.number().int().min(0).max(86400).optional(),
    jwksCacheTtl: z.number().int().min(1).max(86400 * 7).optional(),
    publicPaths: z.array(nonBlankString).optional(),
  })
  .strict();

export const BackupConfigSchema = z
  .object({
    enabled: z.boolean(),
    includeData: z.boolean(),
    maxAgeDays: z.number().int().min(1),
    maxCount: z.number().int().min(1),
    maxDataSizeBytes: z.number().int().min(1),
  })
  .strict();

export const AuditConfigSchema = z
  .object({
    enabled: z.boolean(),
    logPath: nonBlankString,
    redact: z.boolean(),
    auditReads: z.boolean(),
    maxSizeBytes: z.number().int().min(1024),
    backup: BackupConfigSchema.optional(),
  })
  .strict();

export const McpServerConfigSchema = z
  .object({
    name: nonBlankString,
    version: nonBlankString,
    transport: z.enum(["stdio", "http"] as const),
    port: z.number().int().min(1).max(65535).optional(),
    host: nonBlankString.optional(),
    databases: z
      .array(DatabaseConfigSchema)
      .max(
        1,
        "At most one database is supported per db-mcp server instance; use SQLite ATTACH DATABASE for additional database files.",
      ),
    oauth: OAuthConfigSchema.optional(),
    authToken: nonBlankString.optional(),
    toolFilter: nonBlankString.optional(),
    statelessHttp: z.boolean().optional(),
    enableHSTS: z.boolean().optional(),
    audit: AuditConfigSchema.optional(),
    noAuthEnforcement: z.boolean().optional(),
    metricsExport: z.literal("prometheus").optional(),
    allowedIoRoots: z
      .array(nonBlankString.transform((s) => s.trim()))
      .refine(
        (roots) => roots.every((root) => path.isAbsolute(root)),
        "Each allowedIoRoots entry must be an absolute path",
      )
      .optional(),
  })
  .strict();

export type DatabaseConfigType = z.infer<typeof DatabaseConfigSchema>;
export type OAuthConfigType = z.infer<typeof OAuthConfigSchema>;
export type BackupConfigType = z.infer<typeof BackupConfigSchema>;
export type AuditConfigType = z.infer<typeof AuditConfigSchema>;
export type McpServerConfigType = z.infer<typeof McpServerConfigSchema>;
