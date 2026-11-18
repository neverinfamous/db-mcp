import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { IntegrityCheckOutputSchema } from "../../schemas/admin.js";
import {
  IntegrityCheckCodeModeValidationSchema,
  IntegrityCheckSchema,
  IntegrityCheckValidationSchema,
} from "../../schemas/admin.js";

import {
  quoteSingleIdentifier,
} from "../../../../utils/identifiers.js";
import {
  buildAdminSchemaSearchOrder,
  checkAdminObjectExistsInDb,
  enrichAdminResourceError,
  resolveAdminTarget,
  validateAdminSchemaIdentifier,
} from "./helpers.js";

/**
 * Check database integrity
 */
export function createIntegrityCheckTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_integrity_check",
    description: "Check database integrity for corruption or errors.",
    group: "admin",
    inputSchema: IntegrityCheckSchema,
    outputSchema: IntegrityCheckOutputSchema,
    requiredScopes: ["admin"],
    annotations: readOnly("Integrity Check"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let resolvedTargetInput: string | undefined;
      try {
        // [INVARIANT] Gate Code Mode container/swapping/snake_case/coercion heuristics
        // behind context.isCodeMode === true so direct MCP calls validate literally.
        const input = isCodeMode
          ? IntegrityCheckCodeModeValidationSchema.parse(params)
          : IntegrityCheckValidationSchema.parse(params);
        let targetTable = input.tableName ?? input.table;

        let sql = `PRAGMA integrity_check(${input.maxErrors})`;
        if (targetTable) {
          const { targetSchema, actualTarget, resolvedTargetInput: resolvedInput, dbNames } =
            await resolveAdminTarget(adapter, targetTable, input.schema, isCodeMode);
          resolvedTargetInput = resolvedInput;
          if (targetSchema) {
            const quotedSchema = quoteSingleIdentifier(targetSchema);
            sql = `PRAGMA ${quotedSchema}.integrity_check('${actualTarget.replace(/'/g, "''")}')`;
          } else {
            const matchedAttachedDb =
              isCodeMode && input.schema === undefined
                ? dbNames.find(
                    (n) =>
                      n.toLowerCase() === actualTarget.toLowerCase() &&
                      n.toLowerCase() !== "main" &&
                      n.toLowerCase() !== "temp",
                  )
                : undefined;
            let isAttachedSchemaOnly = false;
            if (matchedAttachedDb !== undefined) {
              const searchOrder = buildAdminSchemaSearchOrder(dbNames);
              let objectExists = false;
              for (const schemaName of searchOrder) {
                if (
                  await checkAdminObjectExistsInDb(
                    adapter,
                    schemaName,
                    actualTarget,
                  )
                ) {
                  objectExists = true;
                  break;
                }
              }
              isAttachedSchemaOnly = !objectExists;
            }
            if (isAttachedSchemaOnly && matchedAttachedDb !== undefined) {
              targetTable = undefined;
              sql = `PRAGMA ${quoteSingleIdentifier(matchedAttachedDb)}.integrity_check(${input.maxErrors})`;
            } else {
              sql = `PRAGMA integrity_check('${actualTarget.replace(/'/g, "''")}')`;
            }
          }
        } else if (input.schema !== undefined) {
          const requestedSchema = validateAdminSchemaIdentifier(input.schema);
          sql = `PRAGMA ${quoteSingleIdentifier(requestedSchema)}.integrity_check(${input.maxErrors})`;
        }

        const messages: string[] = [];
        const result = await adapter.executeQuery(sql);
        const rows = result.rows ?? [];
        for (const r of rows) {
          if (r !== null && r !== undefined)
            messages.push(String(r["integrity_check"]));
        }

        const isOk = messages.length === 1 && messages[0] === "ok";
        const trueErrorCount = isOk ? 0 : messages.length;

        if (!isOk && targetTable && messages.length > input.maxErrors) {
          messages.length = input.maxErrors;
        }

        return {
          success: true,
          integrity: isOk ? "ok" : "errors_found",
          errorCount: trueErrorCount,
          ...(isOk ? {} : { messages }),
        };
      } catch (error: unknown) {
        const response = formatHandlerError(error);
        enrichAdminResourceError(response, params, resolvedTargetInput);
        return response;
      }
    },
  };
}
