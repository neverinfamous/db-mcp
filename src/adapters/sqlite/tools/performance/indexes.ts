import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { validateTableExists } from "../column-validation.js";
import {
  isSpatialiteSystemIndex,
  isSpatialiteSystemTable,
} from "../core/index.js";
import {
  getAttachedDatabaseNames,
  validateAdminSchemaIdentifier,
} from "../admin/helpers.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  PerformanceIndexHitRateOutputSchema,
  IndexHitRateSchema,
  IndexHitRateDirectValidationSchema,
  IndexHitRateValidationSchema,
} from "../../schemas/performance.js";

export function validateTableIdentifierSyntax(tableName: string): void {
  const trimmed = tableName.trim();
  const rawUnquoted = unquoteIdentifier(trimmed);
  if (rawUnquoted.trim() === "") {
    quoteSingleIdentifier("");
  }
  quoteSingleIdentifier(rawUnquoted);
  const parsed = parseTableReference(trimmed);
  if (parsed.schema !== undefined) {
    if (parsed.table.trim() === "") {
      quoteSingleIdentifier("");
    }
    quoteSingleIdentifier(parsed.table);
    if (parsed.schema !== "" || /^(""|''|``|\[\])\./.test(trimmed)) {
      if (parsed.schema.trim() === "") {
        quoteSingleIdentifier("");
      }
      quoteSingleIdentifier(parsed.schema);
    }
  }
}

export async function checkTableExistsInSchema(
  adapter: SqliteAdapter,
  schemaName: string,
  tableName: string,
): Promise<string | undefined> {
  const lowerTable = tableName.toLowerCase();
  const effectiveTable =
    lowerTable === "sqlite_master"
      ? "sqlite_schema"
      : lowerTable === "sqlite_temp_master"
        ? "sqlite_temp_schema"
        : tableName;
  const res = await adapter.executeReadQuery(
    `SELECT name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(schema) = LOWER(?) AND LOWER(name) = LOWER(?) LIMIT 1`,
    [schemaName, effectiveTable],
  );
  const matched = res.rows?.[0]?.["name"];
  return typeof matched === "string" ? matched : undefined;
}

export async function resolveValidatedSchemaAndTable(
  adapter: SqliteAdapter,
  inputSchema: string,
  inputTable?: string,
  isCodeMode = false,
): Promise<{
  validatedSchema: string;
  matchedTable: string | undefined;
  effectiveTable: string | undefined;
}> {
  let targetSchema = inputSchema;
  let targetTable = inputTable;
  const dbNames = await getAttachedDatabaseNames(adapter);
  const prelimRawSchema = unquoteIdentifier(targetSchema).trim();
  let matchedDb = dbNames.find(
    (name) => name.toLowerCase() === prelimRawSchema.toLowerCase(),
  );
  if (
    isCodeMode &&
    matchedDb === undefined &&
    prelimRawSchema !== "" &&
    targetTable !== undefined
  ) {
    const rawTargetTable = unquoteIdentifier(targetTable).trim();
    const targetAsDb = !targetTable.trim().includes(".")
      ? dbNames.find(
          (name) => name.toLowerCase() === rawTargetTable.toLowerCase(),
        )
      : undefined;
    if (targetAsDb !== undefined) {
      const prevSchema = targetSchema;
      targetSchema = targetAsDb;
      targetTable = prevSchema;
      matchedDb = targetAsDb;
    } else if (rawTargetTable !== "") {
      const schemaExistsAsTable =
        (await checkTableExistsInSchema(adapter, "main", prelimRawSchema)) ??
        (await checkTableExistsInSchema(adapter, "temp", prelimRawSchema));
      const tableExistsAsTable =
        (await checkTableExistsInSchema(adapter, "main", rawTargetTable)) ??
        (await checkTableExistsInSchema(adapter, "temp", rawTargetTable));
      if (
        schemaExistsAsTable !== undefined &&
        tableExistsAsTable === undefined
      ) {
        const prevSchema = targetSchema;
        targetSchema = targetTable;
        targetTable = prevSchema;
      }
    }
  }

  const trimmedSchema = targetSchema.trim();
  const isQuotedSchema =
    (trimmedSchema.startsWith('"') && trimmedSchema.endsWith('"')) ||
    (trimmedSchema.startsWith("'") && trimmedSchema.endsWith("'")) ||
    (trimmedSchema.startsWith("`") && trimmedSchema.endsWith("`")) ||
    (trimmedSchema.startsWith("[") && trimmedSchema.endsWith("]"));
  if (!isQuotedSchema && trimmedSchema.includes(".")) {
    throw new ValidationError(
      `Invalid schema identifier '${targetSchema}': unquoted dot-qualified schema names are not allowed.`,
      "INVALID_IDENTIFIER",
    );
  }
  const rawSchema = validateAdminSchemaIdentifier(targetSchema);
  matchedDb ??= dbNames.find(
    (name) => name.toLowerCase() === rawSchema.toLowerCase(),
  );
  if (matchedDb === undefined) {
    throw new ResourceNotFoundError(
      `Database '${rawSchema}' not found`,
      "DATABASE_NOT_FOUND",
      {
        suggestion:
          "Run sqlite_pragma_database_list to see attached databases.",
        resourceType: "database",
        resourceName: rawSchema,
      },
    );
  }
  const validatedSchema = matchedDb;
  if (targetTable === undefined) {
    return {
      validatedSchema,
      matchedTable: undefined,
      effectiveTable: undefined,
    };
  }

  validateTableIdentifierSyntax(targetTable);
  const trimmedTarget = targetTable.trim();
  const rawUnquoted = unquoteIdentifier(trimmedTarget);
  const parsedInput = parseTableReference(trimmedTarget);
  let matchedTable: string | undefined;
  if (
    parsedInput.schema !== undefined &&
    parsedInput.schema !== "" &&
    parsedInput.schema.toLowerCase() === validatedSchema.toLowerCase()
  ) {
    matchedTable =
      (await checkTableExistsInSchema(
        adapter,
        validatedSchema,
        parsedInput.table,
      )) ??
      (await checkTableExistsInSchema(adapter, validatedSchema, rawUnquoted));
  } else {
    matchedTable = await checkTableExistsInSchema(
      adapter,
      validatedSchema,
      rawUnquoted,
    );
    if (
      matchedTable === undefined &&
      rawUnquoted !== targetTable.trim() &&
      rawUnquoted.includes(".") &&
      !rawUnquoted.startsWith(".")
    ) {
      const innerParsed = parseTableReference(rawUnquoted);
      if (
        innerParsed.schema !== undefined &&
        innerParsed.schema !== "" &&
        innerParsed.schema.toLowerCase() === validatedSchema.toLowerCase()
      ) {
        matchedTable = await checkTableExistsInSchema(
          adapter,
          validatedSchema,
          innerParsed.table,
        );
      }
    }
  }
  if (matchedTable === undefined) {
    throw new ResourceNotFoundError(
      `Table '${rawUnquoted}' does not exist in schema '${validatedSchema}'`,
      "TABLE_NOT_FOUND",
      {
        suggestion:
          "Table not found. Run sqlite_list_tables to see available tables.",
        resourceType: "table",
        resourceName: rawUnquoted,
      },
    );
  }
  return { validatedSchema, matchedTable, effectiveTable: targetTable };
}

export function createIndexHitRateTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_index_hit_rate",
    description: "Retrieves index usage statistics (hit rates). Note: Requires SQLITE_ENABLE_STMT_SCANSTATUS or sqlite_stat1 table. If unsupported, returns a message.",
    group: "performance",
    inputSchema: IndexHitRateSchema,
    outputSchema: PerformanceIndexHitRateOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Index Hit Rate"),
    handler: async (params: unknown, context: RequestContext) => {
      try {
        const isCodeMode = context.isCodeMode === true;
        const input = isCodeMode
          ? IndexHitRateValidationSchema.parse(params)
          : IndexHitRateDirectValidationSchema.parse(params);

        const pickStrWithAlias = (
          primary: string | undefined,
          ...aliases: (string | undefined)[]
        ): string | undefined => {
          if (isCodeMode) {
            if (primary !== undefined && unquoteIdentifier(primary).trim() !== "")
              return primary;
            const nonEmptyAlias = aliases.find(
              (a) => a !== undefined && unquoteIdentifier(a).trim() !== "",
            );
            if (nonEmptyAlias !== undefined) return nonEmptyAlias;
            return primary ?? aliases.find((a) => a !== undefined);
          }
          // [INVARIANT] In Direct MCP, preserve explicit blank canonical strings
          // instead of falling back to aliases.
          return primary ?? aliases.find((a) => a !== undefined);
        };

        let targetTable = pickStrWithAlias(
          input.table,
          input.tableName,
          input.tbl,
          input.name,
        );
        const targetSchema = pickStrWithAlias(
          input.schema,
          input.database,
          input.db,
          input.alias,
        );
        const rawIncludeSys = input.includeSystemIndexes ?? input.includeSystem;
        const excludeSystem =
          input.excludeSystemIndexes ??
          input.excludeSystem ??
          (rawIncludeSys !== undefined ? !rawIncludeSys : false);

        let statSchema = "main";
        let extraWhere = "";
        const queryParams: unknown[] = [];
        let statTable = `${quoteSingleIdentifier("main")}.sqlite_stat1`;

        if (targetSchema !== undefined) {
          const resolved = await resolveValidatedSchemaAndTable(
            adapter,
            targetSchema,
            targetTable,
            isCodeMode,
          );
          statSchema = resolved.validatedSchema;
          targetTable = resolved.effectiveTable;
          statTable = `${quoteSingleIdentifier(statSchema)}.sqlite_stat1`;
          if (resolved.matchedTable !== undefined) {
            extraWhere = ` WHERE tbl COLLATE NOCASE = ?`;
            queryParams.push(resolved.matchedTable);
          }
        } else if (targetTable !== undefined) {
          validateTableIdentifierSyntax(targetTable);
          try {
            const resolved = await validateTableExists(
              adapter,
              targetTable,
              isCodeMode,
            );
            statSchema = resolved.schema !== "" ? resolved.schema : "main";
            statTable = `${quoteSingleIdentifier(statSchema)}.sqlite_stat1`;
            extraWhere = ` WHERE tbl COLLATE NOCASE = ?`;
            queryParams.push(resolved.table);
          } catch (err: unknown) {
            const rawCand = unquoteIdentifier(targetTable.trim()).trim();
            const dbNames = isCodeMode
              ? await getAttachedDatabaseNames(adapter)
              : [];
            const matchedDb = isCodeMode
              ? dbNames.find(
                  (name) => name.toLowerCase() === rawCand.toLowerCase(),
                )
              : undefined;
            if (
              isCodeMode &&
              matchedDb !== undefined &&
              !targetTable.trim().includes(".")
            ) {
              statSchema = matchedDb;
              statTable = `${quoteSingleIdentifier(matchedDb)}.sqlite_stat1`;
              targetTable = undefined;
            } else if (
              rawCand !== targetTable.trim() &&
              rawCand.includes(".") &&
              !rawCand.startsWith(".")
            ) {
              const resolved = await validateTableExists(
                adapter,
                rawCand,
                isCodeMode,
              );
              statSchema = resolved.schema !== "" ? resolved.schema : "main";
              statTable = `${quoteSingleIdentifier(statSchema)}.sqlite_stat1`;
              extraWhere = ` WHERE tbl COLLATE NOCASE = ?`;
              queryParams.push(resolved.table);
            } else {
              throw err;
            }
          }
        }
        
        let hitRates: Record<string, unknown>[] = [];
        let message = "";
        
        try {
          // Attempt to read from sqlite_stat1 if ANALYZE has been run
          const result = await adapter.executeReadQuery(`SELECT tbl as table_name, idx as index_name, stat FROM ${statTable}${extraWhere}`, queryParams);
          const rawRows = result.rows ?? [];
          // [INVARIANT] FTS5 and R-Tree WITHOUT ROWID backing tables appear in sqlite_stat1
          // with idx = tbl rather than sqlite_autoindex_*; exclude pragma_table_list type='shadow'.
          const shadowTables = new Set<string>();
          if (excludeSystem && rawRows.length > 0) {
            try {
              const shadowRes = await adapter.executeReadQuery(
                `SELECT name FROM pragma_table_list WHERE LOWER(schema) = LOWER(?) AND type = 'shadow'`,
                [statSchema],
              );
              for (const sr of shadowRes.rows ?? []) {
                if (typeof sr["name"] === "string") {
                  shadowTables.add(sr["name"].toLowerCase());
                }
              }
            } catch {
              // Ignore if pragma_table_list is unavailable
            }
          }
          const filteredRows = excludeSystem
            ? rawRows.filter((r: Record<string, unknown>) => {
                const tblName =
                  typeof r["table_name"] === "string" ? r["table_name"] : "";
                const idxName =
                  typeof r["index_name"] === "string" ? r["index_name"] : null;
                if (idxName === null) return false;
                if (
                  idxName.toLowerCase().startsWith("sqlite_autoindex_") ||
                  isSpatialiteSystemIndex(idxName) ||
                  isSpatialiteSystemTable(tblName) ||
                  shadowTables.has(tblName.toLowerCase())
                ) {
                  return false;
                }
                if (
                  targetTable === undefined &&
                  tblName.toLowerCase().startsWith("_mcp_")
                ) {
                  return false;
                }
                return true;
              })
            : rawRows;
          if (filteredRows.length > 0) {
            hitRates = filteredRows.map((r: Record<string, unknown>) => ({
              table: r["table_name"],
              index: r["index_name"],
              stat: r["stat"],
            }));
            message = "Index statistics retrieved from sqlite_stat1.";
          } else {
            if (targetTable !== undefined) {
              message = `No statistics found for table '${targetTable}'. Try running ANALYZE.`;
            } else {
              message = "No data in sqlite_stat1. Try running ANALYZE.";
            }
          }
        } catch (err: unknown) {
          const errMsg = (err instanceof Error ? err.message : String(err)).toLowerCase();
          if (!errMsg.includes("no such table") && !errMsg.includes("not found") && !errMsg.includes("does not exist")) {
            throw err;
          }
          // If sqlite_stat1 doesn't exist
          message = "sqlite_stat1 table not found. Analytics not available.";
        }
        
        return {
          success: true,
          hitRates,
          message,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
