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
async function objectExistsInAnySchema(
  adapter: SqliteAdapter,
  dbNames: string[],
  actualTarget: string,
): Promise<boolean> {
  const searchOrder = buildAdminSchemaSearchOrder(dbNames);
  return searchOrder.reduce<Promise<boolean>>(async (foundPromise, schemaName) => {
    if (await foundPromise) {
      return true;
    }
    return checkAdminObjectExistsInDb(adapter, schemaName, actualTarget);
  }, Promise.resolve(false));
}

async function resolveIntegrityCheckSql(
  adapter: SqliteAdapter,
  initialTable: string | undefined,
  schema: string | undefined,
  maxErrors: number,
  isCodeMode: boolean,
): Promise<{
  sql: string;
  targetTable: string | undefined;
  resolvedTargetInput: string | undefined;
}> {
  if (initialTable) {
    const {
      targetSchema,
      actualTarget,
      resolvedTargetInput,
      dbNames,
    } = await resolveAdminTarget(adapter, initialTable, schema, isCodeMode);

    if (targetSchema) {
      const quotedSchema = quoteSingleIdentifier(targetSchema);
      return {
        sql: `PRAGMA ${quotedSchema}.integrity_check('${actualTarget.replace(/'/g, "''")}')`,
        targetTable: initialTable,
        resolvedTargetInput,
      };
    }

    const matchedAttachedDb =
      isCodeMode && schema === undefined
        ? dbNames.find(
            (n) =>
              n.toLowerCase() === actualTarget.toLowerCase() &&
              n.toLowerCase() !== "main" &&
              n.toLowerCase() !== "temp",
          )
        : undefined;

    const isAttachedSchemaOnly =
      matchedAttachedDb !== undefined &&
      !(await objectExistsInAnySchema(adapter, dbNames, actualTarget));

    if (isAttachedSchemaOnly && matchedAttachedDb !== undefined) {
      return {
        sql: `PRAGMA ${quoteSingleIdentifier(matchedAttachedDb)}.integrity_check(${maxErrors})`,
        targetTable: undefined,
        resolvedTargetInput,
      };
    }
    return {
      sql: `PRAGMA integrity_check('${actualTarget.replace(/'/g, "''")}')`,
      targetTable: initialTable,
      resolvedTargetInput,
    };
  }

  if (schema !== undefined) {
    const requestedSchema = validateAdminSchemaIdentifier(schema);
    return {
      sql: `PRAGMA ${quoteSingleIdentifier(requestedSchema)}.integrity_check(${maxErrors})`,
      targetTable: undefined,
      resolvedTargetInput: undefined,
    };
  }

  return {
    sql: `PRAGMA integrity_check(${maxErrors})`,
    targetTable: undefined,
    resolvedTargetInput: undefined,
  };
}

async function handleIntegrityCheck(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let resolvedTargetInput: string | undefined;
  try {
    // [INVARIANT] Gate Code Mode container/swapping/snake_case/coercion heuristics
    // behind context.isCodeMode === true so direct MCP calls validate literally.
    const input = isCodeMode
      ? IntegrityCheckCodeModeValidationSchema.parse(params)
      : IntegrityCheckValidationSchema.parse(params);

    const resolved = await resolveIntegrityCheckSql(
      adapter,
      input.tableName ?? input.table,
      input.schema,
      input.maxErrors,
      isCodeMode,
    );
    resolvedTargetInput = resolved.resolvedTargetInput;

    const messages: string[] = [];
    const result = await adapter.executeQuery(resolved.sql);
    for (const r of result.rows ?? []) {
      if (r !== null && r !== undefined) {
        messages.push(String(r["integrity_check"]));
      }
    }

    const isOk = messages.length === 1 && messages[0] === "ok";
    const trueErrorCount = isOk ? 0 : messages.length;

    if (!isOk && resolved.targetTable && messages.length > input.maxErrors) {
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
}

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
    handler: (params: unknown, context: RequestContext): Promise<unknown> =>
      handleIntegrityCheck(adapter, params, context),
  };
}
