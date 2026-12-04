import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { admin } from "../../../../utils/annotations.js";
import { assertWriteAllowedInContext } from "../../../../codemode/readonly-context.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  buildProgressContext,
  sendProgress,
} from "../../../../utils/progress-utils.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { OptimizeOutputSchema } from "../../schemas/admin.js";
import {
  OptimizeCodeModeValidationSchema,
  OptimizeSchema,
  OptimizeValidationSchema,
} from "../../schemas/admin.js";
import { rowString } from "../../../../utils/row-accessors.js";
import {
  buildAdminSchemaSearchOrder,
  checkAdminObjectExistsInDb,
  enrichAdminResourceError,
  getAttachedDatabaseNames,
  resolveAdminTarget,
  validateAdminSchemaIdentifier,
} from "./helpers.js";

interface ResolvedOptimizeTarget {
  targetTable: string | undefined;
  targetSql: string;
  displayTarget: string | undefined;
  resolvedSchemaOnly: string | undefined;
  resolvedTargetInput: string | undefined;
}

async function objectExistsAcrossSchemas(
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

function throwUnknownDb(schemaName: string): never {
  throw new ResourceNotFoundError(
    `Unknown database "${schemaName}"`,
    "DATABASE_NOT_FOUND",
    {
      resourceType: "database",
      resourceName: schemaName,
      suggestion:
        "Database alias not found. Check if the database was attached or if the alias is correct.",
    },
  );
}

function throwTableNotFound(displayTarget: string): never {
  throw new ResourceNotFoundError(
    `Table '${displayTarget}' not found`,
    "TABLE_NOT_FOUND",
    {
      resourceType: "table",
      resourceName: displayTarget,
      suggestion:
        "Table not found. Run sqlite_list_tables to see available tables.",
    },
  );
}

async function resolveOptimizeTableTarget(
  adapter: SqliteAdapter,
  initialTable: string,
  schemaInput: string | undefined,
  isCodeMode: boolean,
): Promise<ResolvedOptimizeTarget> {
  const {
    targetSchema,
    actualTarget,
    displayTarget,
    resolvedTargetInput,
    dbNames,
  } = await resolveAdminTarget(adapter, initialTable, schemaInput, isCodeMode);

  const targetSql = targetSchema
    ? ` ${quoteSingleIdentifier(targetSchema)}.${quoteSingleIdentifier(actualTarget)}`
    : ` ${quoteSingleIdentifier(actualTarget)}`;

  if (targetSchema !== undefined) {
    const matchedDb = dbNames.find(
      (n) => n.toLowerCase() === targetSchema.toLowerCase(),
    );
    if (matchedDb === undefined) throwUnknownDb(targetSchema);
    const exists = await checkAdminObjectExistsInDb(adapter, matchedDb, actualTarget);
    if (!exists) throwTableNotFound(displayTarget);
    return {
      targetTable: initialTable,
      targetSql,
      displayTarget,
      resolvedSchemaOnly: undefined,
      resolvedTargetInput,
    };
  }

  const exists = await objectExistsAcrossSchemas(adapter, dbNames, actualTarget);
  if (exists) {
    return {
      targetTable: initialTable,
      targetSql,
      displayTarget,
      resolvedSchemaOnly: undefined,
      resolvedTargetInput,
    };
  }

  const matchedAttachedDb =
    isCodeMode && schemaInput === undefined
      ? dbNames.find(
          (n) =>
            n.toLowerCase() === actualTarget.toLowerCase() &&
            n.toLowerCase() !== "main" &&
            n.toLowerCase() !== "temp",
        )
      : undefined;
  if (matchedAttachedDb === undefined) {
    throwTableNotFound(displayTarget);
  }
  return {
    targetTable: undefined,
    targetSql,
    displayTarget: actualTarget,
    resolvedSchemaOnly: matchedAttachedDb,
    resolvedTargetInput,
  };
}

async function resolveOptimizeTarget(
  adapter: SqliteAdapter,
  initialTable: string | undefined,
  schemaInput: string | undefined,
  isCodeMode: boolean,
): Promise<ResolvedOptimizeTarget> {
  if (initialTable) {
    return resolveOptimizeTableTarget(adapter, initialTable, schemaInput, isCodeMode);
  }

  if (schemaInput !== undefined) {
    const requestedSchema = validateAdminSchemaIdentifier(schemaInput);
    const dbNames = await getAttachedDatabaseNames(adapter);
    const matchedDb = dbNames.find(
      (n) => n.toLowerCase() === requestedSchema.toLowerCase(),
    );
    if (matchedDb === undefined) throwUnknownDb(requestedSchema);
    return {
      targetTable: undefined,
      targetSql: "",
      displayTarget: requestedSchema,
      resolvedSchemaOnly: matchedDb,
      resolvedTargetInput: undefined,
    };
  }

  return {
    targetTable: undefined,
    targetSql: "",
    displayTarget: undefined,
    resolvedSchemaOnly: undefined,
    resolvedTargetInput: undefined,
  };
}

async function runOptimizeReindex(
  adapter: SqliteAdapter,
  target: ResolvedOptimizeTarget,
): Promise<string> {
  if (target.targetTable && target.displayTarget) {
    await adapter.executeQuery(`REINDEX${target.targetSql}`);
    return `reindexed ${target.displayTarget}`;
  }
  if (target.resolvedSchemaOnly !== undefined && target.displayTarget) {
    const schemaLower = target.resolvedSchemaOnly.toLowerCase();
    const masterTable =
      schemaLower === "temp"
        ? "sqlite_temp_master"
        : schemaLower === "main"
          ? "sqlite_master"
          : `${quoteSingleIdentifier(target.resolvedSchemaOnly)}.sqlite_master`;
    const tblsRes = await adapter.executeQuery(
      `SELECT name FROM ${masterTable} WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'`,
    );
    const quotedSchema = quoteSingleIdentifier(target.resolvedSchemaOnly);
    const tblNames = (tblsRes.rows ?? [])
      .map((row) => rowString(row, "name"))
      .filter(Boolean);
    await tblNames.reduce<Promise<void>>(async (prev, tblName) => {
      await prev;
      await adapter.executeQuery(
        `REINDEX ${quotedSchema}.${quoteSingleIdentifier(tblName)}`,
      );
    }, Promise.resolve());
    return `reindexed ${target.displayTarget}`;
  }
  await adapter.executeQuery("REINDEX");
  return "reindexed all";
}

async function runOptimizeAnalyze(
  adapter: SqliteAdapter,
  target: ResolvedOptimizeTarget,
): Promise<string> {
  if (target.targetTable && target.displayTarget) {
    await adapter.executeQuery(`ANALYZE${target.targetSql}`);
    return `analyzed ${target.displayTarget}`;
  }
  if (target.resolvedSchemaOnly !== undefined && target.displayTarget) {
    await adapter.executeQuery(
      `ANALYZE ${quoteSingleIdentifier(target.resolvedSchemaOnly)}`,
    );
    return `analyzed ${target.displayTarget}`;
  }
  await adapter.executeQuery("ANALYZE");
  return "analyzed all";
}

async function handleOptimize(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  const operations: string[] = [];
  const start = Date.now();
  let resolvedTargetInput: string | undefined;

  try {
    // [INVARIANT] Gate Code Mode container/swapping/snake_case/coercion heuristics
    // behind context.isCodeMode === true so direct MCP calls validate literally.
    const input = isCodeMode
      ? OptimizeCodeModeValidationSchema.parse(params)
      : OptimizeValidationSchema.parse(params);
    assertWriteAllowedInContext("sqlite_optimize", context.readonly);
    const progress = buildProgressContext(context);
    const totalSteps = 1 + (input.reindex ? 1 : 0) + (input.analyze ? 1 : 0) + 1;
    let step = 0;

    await sendProgress(progress, ++step, totalSteps, "Starting optimization...");
    const target = await resolveOptimizeTarget(
      adapter,
      input.table ?? input.tableName,
      input.schema,
      isCodeMode,
    );
    resolvedTargetInput = target.resolvedTargetInput;

    if (input.reindex) {
      await sendProgress(progress, ++step, totalSteps, "Reindexing...");
      operations.push(await runOptimizeReindex(adapter, target));
    }
    if (input.analyze) {
      await sendProgress(progress, ++step, totalSteps, "Analyzing...");
      operations.push(await runOptimizeAnalyze(adapter, target));
    }

    const duration = Date.now() - start;
    await sendProgress(progress, totalSteps, totalSteps, "Optimization complete");
    return {
      success: true,
      message: `Optimization complete: ${operations.length > 0 ? operations.join(", ") : "no operations performed"}`,
      operations,
      durationMs: duration,
    };
  } catch (error: unknown) {
    const response = formatHandlerError(error);
    enrichAdminResourceError(response, params, resolvedTargetInput);
    return { ...response, operations, durationMs: Date.now() - start };
  }
}

/**
 * Optimize database
 */
export function createOptimizeTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_optimize",
    description: "Optimize database by reindexing and/or analyzing.",
    group: "admin",
    inputSchema: OptimizeSchema,
    outputSchema: OptimizeOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("Optimize Database"),
    handler: (params: unknown, context: RequestContext): Promise<unknown> =>
      handleOptimize(adapter, params, context),
  };
}
