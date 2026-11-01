/**
 * REINDEX Tool
 *
 * Rebuild indexes to fix corruption or update after collation changes.
 * Supports targeting specific indexes, tables, or the entire database.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { admin } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { ReindexSchema, ReindexOutputSchema } from "../../schemas/admin.js";
import {
  enrichAdminResourceError,
  getAttachedDatabaseNames,
  resolveAdminTarget,
  validateAdminSchemaIdentifier,
} from "./helpers.js";

export function createReindexTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_reindex",
    description:
      "Rebuild indexes to fix corruption or update after collation changes. Targets a specific index, all indexes on a table, or all indexes in the database. Use after sqlite_integrity_check reports index issues.",
    group: "admin",
    inputSchema: ReindexSchema,
    outputSchema: ReindexOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("Reindex"),
    handler: async (params: unknown, _context: RequestContext) => {
      let resolvedTargetInput: string | undefined;
      try {
        const input = ReindexSchema.parse(params);
        resolvedTargetInput = input.target;
        const start = Date.now();

        if (input.schema !== undefined) {
          if (!input.target) {
            try {
              validateAdminSchemaIdentifier(input.schema);
            } catch (e: unknown) {
              throw new ValidationError(
                e instanceof Error ? e.message : String(e),
                "VALIDATION_ERROR",
                { suggestion: "Specify a valid schema name" },
              );
            }
            throw new ValidationError(
              "Target table or index name is required when 'schema' is specified. Omit both 'target' and 'schema' to reindex all databases.",
              "VALIDATION_ERROR",
              {
                suggestion:
                  "Specify a target table or index name, or call sqlite_reindex({}) to reindex everything.",
              },
            );
          }
          try {
            validateAdminSchemaIdentifier(input.schema);
          } catch (e: unknown) {
            const dbNames = await getAttachedDatabaseNames(adapter);
            const targetClean = input.target
              .trim()
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim()
              .toLowerCase();
            const isSwappedAttachedDb = dbNames.some(
              (n) =>
                n.toLowerCase() === targetClean &&
                n.toLowerCase() !== "main" &&
                n.toLowerCase() !== "temp",
            );
            if (!isSwappedAttachedDb) {
              throw new ValidationError(
                e instanceof Error ? e.message : String(e),
                "VALIDATION_ERROR",
                { suggestion: "Specify a valid schema name" },
              );
            }
          }
        }

        let sql: string;
        let displayTarget = input.target;
        if (input.target) {
          let targetSchema: string | undefined;
          let actualTarget: string;
          try {
            const resolved = await resolveAdminTarget(
              adapter,
              input.target,
              input.schema,
            );
            targetSchema = resolved.targetSchema;
            actualTarget = resolved.actualTarget;
            displayTarget = resolved.displayTarget;
            resolvedTargetInput = resolved.resolvedTargetInput;
          } catch (e: unknown) {
            throw new ValidationError(
              e instanceof Error ? e.message : String(e),
              "VALIDATION_ERROR",
              { suggestion: "Specify a valid table or index name" },
            );
          }

          const quotedTarget = targetSchema
            ? `${quoteSingleIdentifier(targetSchema)}.${quoteSingleIdentifier(actualTarget)}`
            : quoteSingleIdentifier(actualTarget);
          sql = `REINDEX ${quotedTarget}`;
        } else {
          sql = "REINDEX";
        }

        await adapter.executeQuery(sql);
        const durationMs = Date.now() - start;

        return {
          success: true,
          message: displayTarget
            ? `Reindexed '${displayTarget}' successfully`
            : "Reindexed entire database successfully",
          sql,
          durationMs,
        };
      } catch (error: unknown) {
        const response = formatHandlerError(error);
        enrichAdminResourceError(response, params, resolvedTargetInput);
        return { ...response, sql: "" };
      }
    },
  };
}
