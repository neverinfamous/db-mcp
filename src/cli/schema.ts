import { z } from "zod";

export const DatabaseConfigSchema = z.object({
  type: z.literal("sqlite"),
  connectionString: z.string().optional(),
  options: z.record(z.string(), z.unknown()).optional(),
});

export const OAuthConfigSchema = z.object({
  enabled: z.boolean(),
  authorizationServerUrl: z.string().optional(),
  tokenEndpoint: z.string().optional(),
  jwksUri: z.string().optional(),
  audience: z.string().optional(),
  issuer: z.string().optional(),
  clockTolerance: z.number().int().min(0).max(86400).optional(),
  jwksCacheTtl: z.number().int().min(1).max(86400 * 7).optional(),
  publicPaths: z.array(z.string()).optional(),
});

export const BackupConfigSchema = z.object({
  enabled: z.boolean(),
  includeData: z.boolean(),
  maxAgeDays: z.number().int().min(1),
  maxCount: z.number().int().min(1),
  maxDataSizeBytes: z.number().int().min(1),
});

export const AuditConfigSchema = z.object({
  enabled: z.boolean(),
  logPath: z.string(),
  redact: z.boolean(),
  auditReads: z.boolean(),
  maxSizeBytes: z.number().int().min(1024),
  backup: BackupConfigSchema.optional(),
});

export const McpServerConfigSchema = z.object({
  name: z.string(),
  version: z.string(),
  transport: z.enum(["stdio", "http"] as const),
  port: z.number().int().min(1).max(65535).optional(),
  host: z.string().optional(),
  databases: z.array(DatabaseConfigSchema),
  oauth: OAuthConfigSchema.optional(),
  authToken: z.string().optional(),
  toolFilter: z.string().optional(),
  statelessHttp: z.boolean().optional(),
  enableHSTS: z.boolean().optional(),
  audit: AuditConfigSchema.optional(),
  noAuthEnforcement: z.boolean().optional(),
  metricsExport: z.literal("prometheus").optional(),
  allowedIoRoots: z.array(z.string()).optional(),
});

export type DatabaseConfigType = z.infer<typeof DatabaseConfigSchema>;
export type OAuthConfigType = z.infer<typeof OAuthConfigSchema>;
export type BackupConfigType = z.infer<typeof BackupConfigSchema>;
export type AuditConfigType = z.infer<typeof AuditConfigSchema>;
export type McpServerConfigType = z.infer<typeof McpServerConfigSchema>;
