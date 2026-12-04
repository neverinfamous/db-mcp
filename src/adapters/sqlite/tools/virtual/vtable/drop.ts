import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { destructive } from "../../../../../utils/annotations.js";
import { logger } from "../../../../../utils/logger/index.js";
import { redactString } from "../../../../../utils/redaction.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
  type ErrorResponse,
} from "../../../../../utils/errors/index.js";
import { stripSqlComments } from "../../../../sqlite-helpers.js";
import {
  DropVirtualTableCodeModeValidationSchema,
  DropVirtualTableOutputSchema,
  DropVirtualTableSchema,
  DropVirtualTableValidationSchema,
} from "../../../schemas/virtual.js";
import { lookupVirtualTable } from "../helpers.js";

function doesTriggerReferenceTable(
  triggerSql: string,
  baseTableName: string,
): boolean {
  // Inspect only the trigger body (after BEGIN) so unrelated user triggers
  // that do not reference the dropped virtual table in their body are preserved
  const beginMatch = /\bBEGIN\b([\s\S]*)$/i.exec(triggerSql);
  const bodySql = beginMatch?.[1] ?? "";
  const bodyUpper = bodySql.toUpperCase();

  const singleQuoted = quoteSingleIdentifier(baseTableName);
  const backticked = `\`${baseTableName.replace(/`/g, "``")}\``;
  const bracketed = `[${baseTableName.replace(/]/g, "]]")}]`;
  const sqlLiteral = `'${baseTableName.replace(/'/g, "''")}'`;
  const escapedBase = baseTableName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const dmlTargetRegex = new RegExp(
    `\\b(?:INTO|FROM|UPDATE)\\s+(?:(?:[a-zA-Z0-9_$]+|"[^"]*"|\`[^\`]*\`|\\[[^\\]]*\\])\\s*\\.\\s*)?${escapedBase}(?![a-zA-Z0-9_$])`,
    "i",
  );

  return (
    bodyUpper.includes(singleQuoted.toUpperCase()) ||
    bodyUpper.includes(backticked.toUpperCase()) ||
    bodyUpper.includes(bracketed.toUpperCase()) ||
    bodyUpper.includes(sqlLiteral.toUpperCase()) ||
    dmlTargetRegex.test(bodySql)
  );
}

async function cleanupFtsSyncTriggers(
  adapter: SqliteAdapter,
  schemaPart: string,
  safeSchemaPrefix: string,
  baseTableName: string,
): Promise<void> {
  try {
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

    const triggersToDrop: string[] = [];
    for (const row of triggersResult.rows ?? []) {
      const triggerName = row["name"];
      if (typeof triggerName !== "string" || triggerName.length > 255) {
        continue;
      }
      const rawSql = row["sql"];
      const triggerSql = typeof rawSql === "string" ? rawSql : "";
      if (doesTriggerReferenceTable(triggerSql, baseTableName)) {
        triggersToDrop.push(
          schemaPart
            ? `${quoteSingleIdentifier(schemaPart)}.${quoteSingleIdentifier(triggerName)}`
            : quoteSingleIdentifier(triggerName),
        );
      }
    }

    await triggersToDrop.reduce<Promise<void>>(async (prev, safeTriggerName) => {
      await prev;
      try {
        await adapter.executeWriteQuery(
          `DROP TRIGGER IF EXISTS ${safeTriggerName}`,
        );
      } catch (dropErr: unknown) {
        logger.warning(
          `Non-fatal trigger cleanup error for ${safeTriggerName}: ${redactString(dropErr instanceof Error ? dropErr.message : String(dropErr))}`,
          { module: "SQLITE", operation: "dropVirtualTable" },
        );
      }
    }, Promise.resolve());
  } catch (queryErr: unknown) {
    logger.warning(
      `Non-fatal trigger lookup error during virtual table drop: ${redactString(queryErr instanceof Error ? queryErr.message : String(queryErr))}`,
      { module: "SQLITE", operation: "dropVirtualTable" },
    );
  }
}

function assertMatchedVirtualTable(
  matchedRow: Record<string, unknown>,
  displayTable: string,
): void {
  const sqlValue = matchedRow["sql"];
  const tableType = matchedRow["type"];
  if (tableType === "view") {
    throw new ValidationError(
      `'${displayTable}' is a view, not a virtual table. Use sqlite_drop_view instead.`,
      "VALIDATION_ERROR",
      { suggestion: "Use sqlite_drop_view for views" },
    );
  }
  const isVirtualTable =
    tableType === "table" &&
    typeof sqlValue === "string" &&
    /^CREATE\s+VIRTUAL\s+TABLE/i.test(stripSqlComments(sqlValue).trim());
  if (!isVirtualTable) {
    throw new ValidationError(
      `'${displayTable}' is a regular table, not a virtual table. Use sqlite_drop_table instead.`,
      "VALIDATION_ERROR",
      { suggestion: "Use sqlite_drop_table for regular tables" },
    );
  }
}

async function handleDropVirtualTable(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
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

    if (schemaNotFound || matchedRow === undefined) {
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

    assertMatchedVirtualTable(matchedRow, displayTable);

    const matchedName = matchedRow["name"];
    const resolvedTableName =
      typeof matchedName === "string" ? matchedName : actualTableName;
    const safeActualName = schemaPart
      ? `${quoteSingleIdentifier(schemaPart)}.${quoteSingleIdentifier(resolvedTableName)}`
      : quoteSingleIdentifier(resolvedTableName);
    await adapter.executeWriteQuery(`DROP TABLE ${safeActualName}`);
    await cleanupFtsSyncTriggers(
      adapter,
      schemaPart,
      safeSchemaPrefix,
      resolvedTableName,
    );

    return {
      success: true,
      message: `Dropped virtual table '${displayTable}'`,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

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
    handler: (params: unknown, context: RequestContext) =>
      handleDropVirtualTable(adapter, params, context),
  };
}
