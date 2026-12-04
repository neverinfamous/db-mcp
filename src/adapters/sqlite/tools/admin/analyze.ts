import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { admin } from "../../../../utils/annotations.js";
import { assertWriteAllowedInContext } from "../../../../codemode/readonly-context.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  AnalyzeCodeModeValidationSchema,
  AnalyzeOutputSchema,
  AnalyzeSchema,
  AnalyzeValidationSchema,
} from "../../schemas/admin.js";
import {
  enrichAdminResourceError,
  getAttachedDatabaseNames,
  resolveAdminTarget,
  validateAdminSchemaIdentifier,
} from "./helpers.js";

/**
  * Analyze tables for query optimization
  */
export function createAnalyzeTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_analyze",
    description: "Analyze table statistics to improve query performance.",
    group: "admin",
    inputSchema: AnalyzeSchema,
    outputSchema: AnalyzeOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("Analyze Tables"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let resolvedTargetInput: string | undefined;
      try {
        // [INVARIANT] Gate Code Mode container/swapping/snake_case heuristics
        // behind context.isCodeMode === true so direct MCP calls validate literally.
        const input = isCodeMode
          ? AnalyzeCodeModeValidationSchema.parse(params)
          : AnalyzeValidationSchema.parse(params);
        assertWriteAllowedInContext("sqlite_analyze", context.readonly);

        let sql: string;
        let displayTarget = input.table;
        if (input.table) {
          const resolved = await resolveAdminTarget(
            adapter,
            input.table,
            input.schema,
            isCodeMode,
          );
          const { targetSchema, actualTarget } = resolved;
          displayTarget = resolved.displayTarget;
          resolvedTargetInput = resolved.resolvedTargetInput;

          const sanitized = targetSchema
            ? `${quoteSingleIdentifier(targetSchema)}.${quoteSingleIdentifier(actualTarget)}`
            : quoteSingleIdentifier(actualTarget);
          sql = `ANALYZE ${sanitized}`;
        } else if (input.schema !== undefined) {
          const requestedSchema = validateAdminSchemaIdentifier(input.schema);
          const dbNames = await getAttachedDatabaseNames(adapter);
          const matchedDb = dbNames.find(
            (n) => n.toLowerCase() === requestedSchema.toLowerCase(),
          );
          if (matchedDb === undefined) {
            throw new ResourceNotFoundError(
              `Unknown database "${requestedSchema}"`,
              "DATABASE_NOT_FOUND",
              {
                resourceType: "database",
                resourceName: requestedSchema,
                suggestion:
                  "Database alias not found. Check if the database was attached or if the alias is correct.",
              },
            );
          }
          displayTarget = requestedSchema;
          sql = `ANALYZE ${quoteSingleIdentifier(matchedDb)}`;
        } else {
          sql = "ANALYZE";
        }

        const start = Date.now();
        await adapter.executeQuery(sql);
        const duration = Date.now() - start;

        return {
          success: true,
          message: displayTarget
            ? `Table '${displayTarget}' analyzed`
            : "All tables analyzed",
          durationMs: duration,
        };
      } catch (error: unknown) {
        const response = formatHandlerError(error);
        enrichAdminResourceError(response, params, resolvedTargetInput);
        return response;
      }
    },
  };
}
