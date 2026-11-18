import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { destructive } from "../../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import { formatHandlerError, ValidationError, ResourceNotFoundError } from "../../../../../utils/errors/index.js";
import { stripSqlComments } from "../../../../sqlite-helpers.js";
import {
  DropVirtualTableCodeModeValidationSchema,
  DropVirtualTableOutputSchema,
  DropVirtualTableSchema,
  DropVirtualTableValidationSchema,
} from "../../../schemas/virtual.js";
import { lookupVirtualTable } from "../helpers.js";

export function createDropVirtualTableTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_drop_virtual_table",
    description: "Drop a virtual table.",
    group: "admin",
    inputSchema: DropVirtualTableSchema,
    outputSchema: DropVirtualTableOutputSchema,
    requiredScopes: ["admin"],
    annotations: destructive("Drop Virtual Table"),
    handler: async (params: unknown, _context: RequestContext) => {
      const isCodeMode = _context.isCodeMode === true;
      try {
        // [INVARIANT] Gate Code Mode container/boolean-coercion/snake_case/blank-override/
        // swapping/outer-quoted splitting heuristics behind context.isCodeMode === true.
        const input = isCodeMode
          ? DropVirtualTableCodeModeValidationSchema.parse(params)
          : DropVirtualTableValidationSchema.parse(params);

        const {
          displayTable,
          schemaPart,
          safeSchemaPrefix,
          actualTableName,
          schemaNotFound,
          matchedRow,
        } = await lookupVirtualTable(adapter, input, isCodeMode);

        if (schemaNotFound) {
          if (input.ifExists) {
            return {
              success: true,
              message: `Virtual table '${displayTable}' did not exist (no action taken)`,
            };
          }
          throw new ResourceNotFoundError(
            `Virtual table '${displayTable}' not found`,
            "TABLE_NOT_FOUND",
            { resourceType: "table", resourceName: displayTable },
          );
        }

        const tableExists = matchedRow !== undefined;
        const sqlValue = matchedRow?.["sql"];
        const tableType = matchedRow?.["type"];
        const isVirtualTable =
          tableExists &&
          tableType === "table" &&
          typeof sqlValue === "string" &&
          /^CREATE\s+VIRTUAL\s+TABLE/i.test(stripSqlComments(sqlValue).trim());

        if (!tableExists && !input.ifExists) {
          throw new ResourceNotFoundError(
            `Virtual table '${displayTable}' not found`,
            "TABLE_NOT_FOUND",
            { resourceType: "table", resourceName: displayTable },
          );
        }

        if (tableExists && tableType === "view") {
          throw new ValidationError(
            `'${displayTable}' is a view, not a virtual table. Use sqlite_drop_view instead.`,
            "VALIDATION_ERROR",
            { suggestion: "Use sqlite_drop_view for views" },
          );
        }

        if (tableExists && !isVirtualTable) {
          throw new ValidationError(
            `'${displayTable}' is a regular table, not a virtual table. Use sqlite_drop_table instead.`,
            "VALIDATION_ERROR",
            { suggestion: "Use sqlite_drop_table for regular tables" },
          );
        }

        if (tableExists) {
          const matchedName = matchedRow?.["name"];
          const resolvedTableName =
            typeof matchedName === "string" ? matchedName : actualTableName;
          const safeActualName = schemaPart
            ? `${quoteSingleIdentifier(schemaPart)}.${quoteSingleIdentifier(resolvedTableName)}`
            : quoteSingleIdentifier(resolvedTableName);
          const sql = `DROP TABLE ${safeActualName}`;
          await adapter.executeWriteQuery(sql);

          // Clean up potential FTS5 sync triggers if they exist
          try {
            const baseTableName = resolvedTableName;

            const triggerNamesToSearch = [
              `${baseTableName}_ai`,
              `${baseTableName}_ad`,
              `${baseTableName}_au`,
              `${baseTableName}_bi`,
              `${baseTableName}_bd`,
              `${baseTableName}_bu`,
            ];

            const placeholders = triggerNamesToSearch
              .map(() => "name COLLATE NOCASE = ?")
              .join(" OR ");
            const triggersResult = await adapter.executeReadQuery(
              `SELECT name, sql FROM ${safeSchemaPrefix}sqlite_master WHERE type='trigger' AND (${placeholders})`,
              [...triggerNamesToSearch],
            );

            if (triggersResult.rows && triggersResult.rows.length > 0) {
              for (const row of triggersResult.rows) {
                const rawSql = row["sql"];
                const triggerSql = typeof rawSql === "string" ? rawSql : "";
                const triggerName = row["name"];
                if (
                  typeof triggerName !== "string" ||
                  triggerName.length > 255
                ) {
                  continue;
                }

                // Inspect only the trigger body (after BEGIN) so unrelated user triggers
                // that do not reference the dropped virtual table in their body are preserved
                const beginMatch = /\bBEGIN\b([\s\S]*)$/i.exec(triggerSql);
                const bodySql = beginMatch?.[1] ?? "";

                const singleQuoted = quoteSingleIdentifier(baseTableName);
                const backticked = `\`${baseTableName.replace(/`/g, "``")}\``;
                const bracketed = `[${baseTableName.replace(/]/g, "]]")}]`;
                const sqlLiteral = `'${baseTableName.replace(/'/g, "''")}'`;
                const bodyUpper = bodySql.toUpperCase();
                const escapedBase = baseTableName.replace(
                  /[.*+?^${}()|[\]\\]/g,
                  "\\$&",
                );
                const dmlTargetRegex = new RegExp(
                  `\\b(?:INTO|FROM|UPDATE)\\s+(?:(?:[a-zA-Z0-9_$]+|"[^"]*"|\`[^\`]*\`|\\[[^\\]]*\\])\\s*\\.\\s*)?${escapedBase}(?![a-zA-Z0-9_$])`,
                  "i",
                );

                if (
                  bodyUpper.includes(singleQuoted.toUpperCase()) ||
                  bodyUpper.includes(backticked.toUpperCase()) ||
                  bodyUpper.includes(bracketed.toUpperCase()) ||
                  bodyUpper.includes(sqlLiteral.toUpperCase()) ||
                  dmlTargetRegex.test(bodySql)
                ) {
                  try {
                    const safeTriggerName = schemaPart
                      ? `${quoteSingleIdentifier(schemaPart)}.${quoteSingleIdentifier(triggerName)}`
                      : quoteSingleIdentifier(triggerName);
                    await adapter.executeWriteQuery(
                      `DROP TRIGGER IF EXISTS ${safeTriggerName}`,
                    );
                  } catch {
                    // Non-fatal if single trigger cannot be dropped
                  }
                }
              }
            }
          } catch {
            // Non-fatal if trigger query or cleanup fails
          }

          return {
            success: true,
            message: `Dropped virtual table '${displayTable}'`,
          };
        } else {
          return {
            success: true,
            message: `Virtual table '${displayTable}' did not exist (no action taken)`,
          };
        }

      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
