import { VacuumOutputSchema, VacuumSchema, type VacuumInput } from "../../schemas/admin.js";
/**
 * Database Analysis Tools
 *
 * Database statistics and maintenance: dbstat, vacuum.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly, admin } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
  parseTableReference,
} from "../../../../utils/index.js";
import { formatHandlerError, ResourceNotFoundError, ValidationError } from "../../../../utils/errors/index.js";
import { DbstatOutputSchema } from "../../schemas/virtual.js";
import {
  buildProgressContext,
  sendProgress,
} from "../../../../utils/progress-utils.js";
import {
  isSpatialiteSystemTable,
  isSpatialiteSystemIndex,
} from "../core/index.js";
import { DbStatSchema, type DbStatInput } from "../../schemas/virtual.js";
import { rowString, rowNumber, rowStringOrNull } from "../../../../utils/row-accessors.js";
import {
  buildAdminSchemaSearchOrder,
  checkAdminObjectExistsInDb,
  getAttachedDatabaseNames,
  validateAdminSchemaIdentifier,
} from "../admin/helpers.js";

export function createDbStatTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_dbstat",
    description: "Get database storage statistics using dbstat virtual table.",
    group: "admin",
    inputSchema: DbStatSchema,
    outputSchema: DbstatOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Database Stats"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input: DbStatInput;
      let normalizedSchema: string | undefined;

      try {
        input = DbStatSchema.parse(params);
        if (input.table !== undefined) {
          const trimmedTarget = input.table.trim();
          const isTargetQuoted =
            (trimmedTarget.startsWith('"') && trimmedTarget.endsWith('"')) ||
            (trimmedTarget.startsWith("'") && trimmedTarget.endsWith("'")) ||
            (trimmedTarget.startsWith("`") && trimmedTarget.endsWith("`")) ||
            (trimmedTarget.startsWith("[") && trimmedTarget.endsWith("]"));
          if (
            (!isTargetQuoted && /^\.+$/.test(trimmedTarget)) ||
            unquoteIdentifier(trimmedTarget).trim() === "" ||
            /^(""|''|``|\[\]|\s*["'`[][\s]*["'`\]])\./.test(trimmedTarget)
          ) {
            quoteSingleIdentifier("");
          }
          const rawUnquoted = unquoteIdentifier(input.table);
          quoteSingleIdentifier(rawUnquoted);
          const parsed = parseTableReference(input.table);
          if (parsed.schema !== undefined) {
            if (
              (!isTargetQuoted && /^\.+$/.test(parsed.table.trim())) ||
              parsed.table.trim() === "" ||
              (parsed.schema !== undefined &&
                parsed.schema !== "" &&
                parsed.schema.trim() === "")
            ) {
              quoteSingleIdentifier("");
            }
            quoteSingleIdentifier(parsed.table);
            if (
              parsed.schema !== "" ||
              /^(""|''|``|\[\])\./.test(input.table.trim())
            ) {
              quoteSingleIdentifier(parsed.schema);
            }
          }
        }
        if (input.schema !== undefined) {
          normalizedSchema =
            "table" in input && typeof input.table === "string"
              ? unquoteIdentifier(input.schema).trim()
              : validateAdminSchemaIdentifier(input.schema);
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      const runCatalogQuery = async (
        sql: string,
      ): Promise<{ rows?: Record<string, unknown>[] } | undefined> =>
        (await adapter.executeQuery(sql)) ??
        (await adapter.executeReadQuery(sql));

      const normalizeDbName = (name: string): string => {
        const lower = name.toLowerCase();
        if (lower === "main") return "main";
        if (lower === "temp") return "temp";
        return name;
      };

      let dbName =
        normalizedSchema !== undefined
          ? normalizeDbName(normalizedSchema)
          : "main";
      let tableName = input.table;
      let effectiveTableInput = input.table;

      if (typeof input.table === "string") {
        let trimmedTarget = input.table.trim();
        let isTargetQuoted =
          (trimmedTarget.startsWith('"') && trimmedTarget.endsWith('"')) ||
          (trimmedTarget.startsWith("'") && trimmedTarget.endsWith("'")) ||
          (trimmedTarget.startsWith("`") && trimmedTarget.endsWith("`")) ||
          (trimmedTarget.startsWith("[") && trimmedTarget.endsWith("]"));
        let unquotedRaw = unquoteIdentifier(input.table);
        let parsed = parseTableReference(input.table);
        let resolvedFromExactCheck = false;

        if (normalizedSchema !== undefined) {
          const schemaLower = normalizedSchema.toLowerCase();
          const attachedDbs = await getAttachedDatabaseNames(adapter);
          const matchedSchemaDb = attachedDbs.find(
            (d) => d.toLowerCase() === schemaLower,
          );
          if (matchedSchemaDb !== undefined) {
            dbName = normalizeDbName(matchedSchemaDb);
          } else {
            const targetLower = unquotedRaw.trim().toLowerCase();
            let targetAsDb = attachedDbs.find(
              (d) =>
                d.toLowerCase() === unquotedRaw.trim().toLowerCase() &&
                d.toLowerCase() !== "main" &&
                d.toLowerCase() !== "temp",
            );
            if (
              targetAsDb === undefined &&
              (targetLower === "main" || targetLower === "temp") &&
              normalizedSchema !== "" &&
              (await checkAdminObjectExistsInDb(
                adapter,
                targetLower,
                normalizedSchema,
              ))
            ) {
              targetAsDb = targetLower;
            }
            if (targetAsDb !== undefined) {
              const swappedTable = input.schema ?? normalizedSchema;
              effectiveTableInput = swappedTable;
              normalizedSchema = targetAsDb;
              dbName = normalizeDbName(targetAsDb);
              unquotedRaw = unquoteIdentifier(swappedTable);
              trimmedTarget = swappedTable.trim();
              isTargetQuoted =
                (trimmedTarget.startsWith('"') && trimmedTarget.endsWith('"')) ||
                (trimmedTarget.startsWith("'") && trimmedTarget.endsWith("'")) ||
                (trimmedTarget.startsWith("`") && trimmedTarget.endsWith("`")) ||
                (trimmedTarget.startsWith("[") && trimmedTarget.endsWith("]"));
              parsed = parseTableReference(swappedTable);
              try {
                if (
                  (!isTargetQuoted && /^\.+$/.test(trimmedTarget)) ||
                  unquotedRaw.trim() === ""
                ) {
                  quoteSingleIdentifier("");
                }
                quoteSingleIdentifier(unquotedRaw.trim());
                if (parsed.schema !== undefined) {
                  if (
                    (!isTargetQuoted && /^\.+$/.test(parsed.table.trim())) ||
                    parsed.table.trim() === ""
                  ) {
                    quoteSingleIdentifier("");
                  }
                  quoteSingleIdentifier(parsed.table.trim());
                  if (
                    parsed.schema !== "" ||
                    /^(""|''|``|\[\]|\s*["'`[][\s]*["'`\]])\./.test(
                      trimmedTarget,
                    )
                  ) {
                    quoteSingleIdentifier(parsed.schema.trim());
                  }
                }
              } catch (error: unknown) {
                return formatHandlerError(error);
              }
            } else {
              const searchOrder = buildAdminSchemaSearchOrder(attachedDbs);
              let schemaParamExistsAsTable = false;
              let targetExistsAsTable = false;
              if (normalizedSchema !== "") {
                for (const sName of searchOrder) {
                  if (
                    !schemaParamExistsAsTable &&
                    (await checkAdminObjectExistsInDb(
                      adapter,
                      sName,
                      normalizedSchema,
                    ))
                  ) {
                    schemaParamExistsAsTable = true;
                  }
                  if (
                    !targetExistsAsTable &&
                    unquotedRaw.trim() !== "" &&
                    (await checkAdminObjectExistsInDb(
                      adapter,
                      sName,
                      unquotedRaw.trim(),
                    ))
                  ) {
                    targetExistsAsTable = true;
                  }
                }
              }
              if (schemaParamExistsAsTable && !targetExistsAsTable) {
                try {
                  const validatedSwappedSchema = validateAdminSchemaIdentifier(
                    input.table,
                  );
                  const swappedTable = input.schema ?? normalizedSchema;
                  effectiveTableInput = swappedTable;
                  normalizedSchema = validatedSwappedSchema;
                  dbName = normalizeDbName(validatedSwappedSchema);
                  unquotedRaw = unquoteIdentifier(swappedTable);
                  trimmedTarget = swappedTable.trim();
                  isTargetQuoted =
                    (trimmedTarget.startsWith('"') &&
                      trimmedTarget.endsWith('"')) ||
                    (trimmedTarget.startsWith("'") &&
                      trimmedTarget.endsWith("'")) ||
                    (trimmedTarget.startsWith("`") &&
                      trimmedTarget.endsWith("`")) ||
                    (trimmedTarget.startsWith("[") &&
                      trimmedTarget.endsWith("]"));
                  parsed = parseTableReference(swappedTable);
                } catch (error: unknown) {
                  return formatHandlerError(error);
                }
              } else {
                try {
                  normalizedSchema = validateAdminSchemaIdentifier(
                    input.schema ?? normalizedSchema,
                  );
                } catch (error: unknown) {
                  return formatHandlerError(error);
                }
              }
            }
          }

          if (
            parsed.schema !== undefined &&
            parsed.schema !== "" &&
            parsed.schema.toLowerCase() === dbName.toLowerCase()
          ) {
            const schemaPrefix =
              dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
            try {
              const literalCheck = await runCatalogQuery(
                `SELECT name FROM ${schemaPrefix}sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${unquotedRaw.replace(/'/g, "''")}' COLLATE NOCASE`,
              );
              if (literalCheck?.rows && literalCheck.rows.length > 0) {
                tableName = rowString(literalCheck.rows[0], "name", unquotedRaw);
                resolvedFromExactCheck = true;
              } else {
                tableName = parsed.table;
              }
            } catch {
              tableName = parsed.table;
            }
          } else {
            tableName = unquotedRaw;
          }
        } else {
          let foundInTemp = false;
          try {
            const exactTempCheck = await runCatalogQuery(
              `SELECT name FROM sqlite_temp_master WHERE type IN ('table', 'index', 'view') AND name='${unquotedRaw.replace(/'/g, "''")}' COLLATE NOCASE`
            );
            if (exactTempCheck?.rows && exactTempCheck.rows.length > 0) {
              dbName = "temp";
              tableName = rowString(
                exactTempCheck.rows[0],
                "name",
                unquotedRaw,
              );
              foundInTemp = true;
              resolvedFromExactCheck = true;
            }
          } catch {
            // Ignore
          }
          if (!foundInTemp) {
            const exactCheck = await runCatalogQuery(
              `SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${unquotedRaw.replace(/'/g, "''")}' COLLATE NOCASE`
            );
            if (exactCheck?.rows && exactCheck.rows.length > 0) {
              tableName = rowString(exactCheck.rows[0], "name", unquotedRaw);
              resolvedFromExactCheck = true;
            } else {
              const attachedDbs = await getAttachedDatabaseNames(adapter);
              const matchedSchemaDb =
                parsed.schema !== undefined && parsed.schema !== ""
                  ? attachedDbs.find(
                      (d) => d.toLowerCase() === parsed.schema?.toLowerCase(),
                    )
                  : undefined;

              if (matchedSchemaDb !== undefined) {
                dbName = normalizeDbName(matchedSchemaDb);
                tableName = parsed.table;
              } else {
                let foundInAttached = false;
                for (const candDb of attachedDbs) {
                  if (
                    candDb.toLowerCase() === "main" ||
                    candDb.toLowerCase() === "temp"
                  ) {
                    continue;
                  }
                  try {
                    const extCheck = await runCatalogQuery(
                      `SELECT name FROM ${quoteSingleIdentifier(candDb)}.sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${unquotedRaw.replace(/'/g, "''")}' COLLATE NOCASE`,
                    );
                    if (extCheck?.rows && extCheck.rows.length > 0) {
                      dbName = candDb;
                      tableName = rowString(
                        extCheck.rows[0],
                        "name",
                        unquotedRaw,
                      );
                      foundInAttached = true;
                      resolvedFromExactCheck = true;
                      break;
                    }
                  } catch {
                    // Ignore
                  }
                }
                if (!foundInAttached) {
                  if (parsed.schema !== undefined && parsed.schema !== "") {
                    dbName = normalizeDbName(parsed.schema);
                    tableName = parsed.table;
                  } else {
                    const matchedAttachedDb = attachedDbs.find(
                      (d) =>
                        d.toLowerCase() === unquotedRaw.trim().toLowerCase() &&
                        d.toLowerCase() !== "main" &&
                        d.toLowerCase() !== "temp",
                    );
                    if (matchedAttachedDb !== undefined) {
                      dbName = matchedAttachedDb;
                      tableName = undefined;
                      effectiveTableInput = undefined;
                    } else {
                      tableName = unquotedRaw;
                    }
                  }
                }
              }
            }
          }
        }

        if (tableName !== undefined) {
          if (
            !resolvedFromExactCheck &&
            isTargetQuoted &&
            parsed.schema === undefined
          ) {
            const parsedUnquoted = parseTableReference(unquotedRaw);
            if (
              parsedUnquoted.schema !== undefined &&
              parsedUnquoted.schema !== "" &&
              parsedUnquoted.table.trim() !== "" &&
              !/^\.+$/.test(parsedUnquoted.table.trim())
            ) {
              if (normalizedSchema !== undefined) {
                if (
                  parsedUnquoted.schema.toLowerCase() ===
                    dbName.toLowerCase() &&
                  !(await checkAdminObjectExistsInDb(
                    adapter,
                    dbName,
                    unquotedRaw,
                  ))
                ) {
                  try {
                    quoteSingleIdentifier(parsedUnquoted.table.trim());
                  } catch (error: unknown) {
                    return formatHandlerError(error);
                  }
                  tableName = parsedUnquoted.table;
                  effectiveTableInput = parsedUnquoted.table;
                }
              } else {
                const attachedDbs = await getAttachedDatabaseNames(adapter);
                const matchedQuotedDb = attachedDbs.find(
                  (d) =>
                    d.toLowerCase() === parsedUnquoted.schema?.toLowerCase(),
                );
                if (matchedQuotedDb !== undefined) {
                  try {
                    quoteSingleIdentifier(parsedUnquoted.table.trim());
                  } catch (error: unknown) {
                    return formatHandlerError(error);
                  }
                  dbName = normalizeDbName(matchedQuotedDb);
                  tableName = parsedUnquoted.table;
                  effectiveTableInput = unquotedRaw;
                }
              }
            }
          }
          const lowerTable = tableName.toLowerCase();
          if (
            lowerTable === "sqlite_temp_master" ||
            lowerTable === "sqlite_temp_schema"
          ) {
            if (normalizedSchema === undefined && dbName === "main") {
              dbName = "temp";
            }
            tableName = lowerTable;
          } else if (
            lowerTable === "sqlite_master" ||
            lowerTable === "sqlite_schema"
          ) {
            tableName = lowerTable;
          } else if (!resolvedFromExactCheck) {
            const schemaPrefix =
              dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
            try {
              const schemaCheck = await runCatalogQuery(
                `SELECT name FROM ${schemaPrefix}sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${tableName.replace(/'/g, "''")}' COLLATE NOCASE`
              );
              if (schemaCheck?.rows && schemaCheck.rows.length > 0) {
                tableName = rowString(schemaCheck.rows[0], "name", tableName);
              }
            } catch {
              // Schema may not exist; handled below
            }
          }
        }
      }
      const dbNameEscaped = typeof dbName === "string" ? dbName.replace(/'/g, "''") : "main";
      const parsedInputTable =
        effectiveTableInput !== undefined
          ? parseTableReference(effectiveTableInput)
          : undefined;
      const displayTable =
        normalizedSchema !== undefined && effectiveTableInput !== undefined
          ? parsedInputTable?.schema?.toLowerCase() ===
            normalizedSchema.toLowerCase()
            ? effectiveTableInput
            : `${normalizedSchema}.${effectiveTableInput}`
          : (effectiveTableInput ?? "unknown");

      try {
        let allowedTablesSql = "";
        if (tableName === undefined && input.excludeSystemTables) {
          const masterSchemaPrefix =
            dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
          const masterResult = await adapter.executeQuery(
            `SELECT name, sql FROM ${masterSchemaPrefix}sqlite_master WHERE type IN ('table', 'index')`
          );
          const allNames = masterResult.rows?.map(r => rowString(r, "name")) ?? [];
          
          // Detect FTS and RTREE/GEOPOLY virtual tables to properly exclude their shadow tables
          const virtualTables = masterResult.rows?.filter(r => 
            typeof r["sql"] === "string" && 
            r["sql"].toUpperCase().includes("VIRTUAL TABLE")
          ) ?? [];

          const ftsVirtualTables = virtualTables.filter(r => 
            rowString(r, "sql").toUpperCase().includes("FTS")
          ).map(r => rowString(r, "name"));

          const rtreeVirtualTables = virtualTables.filter(r => 
            rowString(r, "sql").toUpperCase().includes("RTREE") || 
            rowString(r, "sql").toUpperCase().includes("GEOPOLY")
          ).map(r => rowString(r, "name"));

          const allowedTables = allNames.filter(name => {
            if (isSpatialiteSystemTable(name) || isSpatialiteSystemIndex(name) || name.startsWith("sqlite_")) {
              return false;
            }

            for (const vtable of ftsVirtualTables) {
              if (
                name === `${vtable}_content` ||
                name === `${vtable}_segments` ||
                name === `${vtable}_segdir` ||
                name === `${vtable}_docsize` ||
                name === `${vtable}_stat` ||
                name === `${vtable}_data` ||
                name === `${vtable}_idx` ||
                name === `${vtable}_config` ||
                name === `${vtable}_vocab`
              ) {
                return false;
              }
            }

            for (const vtable of rtreeVirtualTables) {
              if (
                name === `${vtable}_node` ||
                name === `${vtable}_rowid` ||
                name === `${vtable}_parent`
              ) {
                return false;
              }
            }

            return true;
          });
          
          if (allowedTables.length > 0) {
            const inClause = allowedTables.map(t => `'${t.replace(/'/g, "''")}'`).join(", ");
            allowedTablesSql = ` WHERE name IN (${inClause})`;
          } else {
            allowedTablesSql = ` WHERE 1=0`;
          }
        } else if (tableName === undefined && dbName !== "main" && dbName !== "temp") {
          await adapter.executeQuery(
            `SELECT 1 FROM ${quoteSingleIdentifier(dbName)}.sqlite_master LIMIT 1`,
          );
        }

        // Summarize mode: aggregate per-table stats
        if (input.summarize) {
          let sql = `SELECT
              name,
              COUNT(*) as page_count,
              SUM(payload) as total_payload,
              SUM(unused) as total_unused,
              SUM(ncell) as total_cells,
              MAX(mx_payload) as max_payload
            FROM dbstat('${dbNameEscaped}')`;

          if (tableName !== undefined) {
            let dbstatName = tableName;
            let outputName = tableName;
            if (tableName === "sqlite_master" || tableName === "sqlite_schema") {
              dbstatName = "sqlite_schema";
              outputName = "sqlite_schema";
            } else if (
              tableName === "sqlite_temp_master" ||
              tableName === "sqlite_temp_schema"
            ) {
              dbstatName = "sqlite_schema";
              outputName = "sqlite_temp_schema";
            }
            
            sql = `SELECT
              '${outputName.replace(/'/g, "''")}' as name,
              COUNT(*) as page_count,
              SUM(payload) as total_payload,
              SUM(unused) as total_unused,
              SUM(ncell) as total_cells,
              MAX(mx_payload) as max_payload
            FROM dbstat('${dbNameEscaped}')`;
            
            const schemaPrefix = dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
            let vtSql: string | null = null;
            try {
              const vtCheck = await runCatalogQuery(
                `SELECT sql FROM ${schemaPrefix}sqlite_master WHERE type='table' AND name='${dbstatName.replace(/'/g, "''")}' COLLATE NOCASE`
              );
              vtSql = rowStringOrNull(vtCheck?.rows?.[0], "sql");
            } catch {
              vtSql = null;
            }
            const isFts = vtSql?.toUpperCase().includes("FTS") ?? false;
            const isRtree = (vtSql?.toUpperCase().includes("RTREE") ?? false) || (vtSql?.toUpperCase().includes("GEOPOLY") ?? false);
            
            if (isFts) {
              const names = [dbstatName, `${dbstatName}_content`, `${dbstatName}_segments`, `${dbstatName}_segdir`, `${dbstatName}_docsize`, `${dbstatName}_stat`, `${dbstatName}_data`, `${dbstatName}_idx`, `${dbstatName}_config`, `${dbstatName}_vocab`];
              const inClause = names.map(n => `'${n.replace(/'/g, "''")}'`).join(", ");
              sql += ` WHERE name IN (${inClause}) GROUP BY 1`;
            } else if (isRtree) {
              const names = [dbstatName, `${dbstatName}_node`, `${dbstatName}_rowid`, `${dbstatName}_parent`];
              const inClause = names.map(n => `'${n.replace(/'/g, "''")}'`).join(", ");
              sql += ` WHERE name IN (${inClause}) GROUP BY 1`;
            } else {
              sql += ` WHERE name = '${dbstatName.replace(/'/g, "''")}' GROUP BY 1`;
            }
          } else if (input.excludeSystemTables) {
            sql += allowedTablesSql;
            sql += ` GROUP BY name ORDER BY name LIMIT ${input.limit}`;
          } else {
            sql += ` GROUP BY name ORDER BY name LIMIT ${input.limit}`;
          }

          const result = await adapter.executeQuery(sql);

          const rows = result.rows ?? [];
          const n = rows.length;
          const tables: { name: string; pageCount: number; totalPayload: number; totalUnused: number; totalCells: number; maxPayload: number }[] = [];
          for (let i = 0; i < n; i++) {
            const row = rows[i];
            if (row) {
              const name = rowString(row, "name");
              tables.push({
                name,
                pageCount: rowNumber(row, "page_count"),
                totalPayload: rowNumber(row, "total_payload"),
                totalUnused: rowNumber(row, "total_unused"),
                totalCells: rowNumber(row, "total_cells"),
                maxPayload: rowNumber(row, "max_payload"),
              });
            }
          }

          if (tableName !== undefined && tables.length === 0) {
            const isSys =
              ((tableName === "sqlite_master" || tableName === "sqlite_schema") &&
                dbName.toLowerCase() === "main") ||
              ((tableName === "sqlite_temp_master" ||
                tableName === "sqlite_temp_schema" ||
                tableName === "sqlite_master" ||
                tableName === "sqlite_schema") &&
                dbName.toLowerCase() === "temp");
            let exists = isSys;
            if (!exists) {
              const schemaPrefix = dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
              try {
                const tableCheck = await runCatalogQuery(
                  `SELECT name FROM ${schemaPrefix}sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${tableName.replace(/'/g, "''")}' COLLATE NOCASE`
                );
                exists = !!(tableCheck?.rows && tableCheck.rows.length > 0);
              } catch {
                exists = false;
              }
            }
            if (!exists) {
              throw new ResourceNotFoundError(
                `Table '${displayTable}' not found`,
                "TABLE_NOT_FOUND",
                {
                  suggestion: "Run sqlite_list_tables to see available tables",
                  resourceType: "table",
                  resourceName: displayTable,
                }
              );
            } else {
              tables.push({
                name: tableName,
                pageCount: 0,
                totalPayload: 0,
                totalUnused: 0,
                totalCells: 0,
                maxPayload: 0,
              });
            }
          }

          return {
            success: true,
            summarized: true,
            objectCount: tables.length,
            objects: tables,
          };
        }

        // Default mode: raw page-level stats
        let sql = `SELECT name, path, pageno, pagetype, ncell, payload, unused, mx_payload
                    FROM dbstat('${dbNameEscaped}')`;

        if (tableName !== undefined) {
          let dbstatName = tableName;
          if (
            tableName === "sqlite_master" ||
            tableName === "sqlite_schema" ||
            tableName === "sqlite_temp_master" ||
            tableName === "sqlite_temp_schema"
          ) {
            dbstatName = "sqlite_schema";
          }
          
          const schemaPrefix = dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
          let vtSql: string | null = null;
          try {
            const vtCheck = await runCatalogQuery(
              `SELECT sql FROM ${schemaPrefix}sqlite_master WHERE type='table' AND name='${dbstatName.replace(/'/g, "''")}' COLLATE NOCASE`
            );
            vtSql = rowStringOrNull(vtCheck?.rows?.[0], "sql");
          } catch {
            vtSql = null;
          }
          const isFts = vtSql?.toUpperCase().includes("FTS") ?? false;
          const isRtree = (vtSql?.toUpperCase().includes("RTREE") ?? false) || (vtSql?.toUpperCase().includes("GEOPOLY") ?? false);
          
          if (isFts) {
            const names = [dbstatName, `${dbstatName}_content`, `${dbstatName}_segments`, `${dbstatName}_segdir`, `${dbstatName}_docsize`, `${dbstatName}_stat`, `${dbstatName}_data`, `${dbstatName}_idx`, `${dbstatName}_config`, `${dbstatName}_vocab`];
            const inClause = names.map(n => `'${n.replace(/'/g, "''")}'`).join(", ");
            sql += ` WHERE name IN (${inClause})`;
          } else if (isRtree) {
            const names = [dbstatName, `${dbstatName}_node`, `${dbstatName}_rowid`, `${dbstatName}_parent`];
            const inClause = names.map(n => `'${n.replace(/'/g, "''")}'`).join(", ");
            sql += ` WHERE name IN (${inClause})`;
          } else {
            sql += ` WHERE name = '${dbstatName.replace(/'/g, "''")}'`;
          }
        } else if (input.excludeSystemTables) {
          sql += allowedTablesSql;
        }
        
        sql += ` LIMIT ${input.limit}`;

        const result = await adapter.executeQuery(sql);
        const stats = result.rows ?? [];

        if (tableName !== undefined && stats.length === 0) {
          const isSys =
            ((tableName === "sqlite_master" || tableName === "sqlite_schema") &&
              dbName.toLowerCase() === "main") ||
            ((tableName === "sqlite_temp_master" ||
              tableName === "sqlite_temp_schema" ||
              tableName === "sqlite_master" ||
              tableName === "sqlite_schema") &&
              dbName.toLowerCase() === "temp");
          let exists = isSys;
          if (!exists) {
            const schemaPrefix = dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
            try {
              const tableCheck = await runCatalogQuery(
                `SELECT name FROM ${schemaPrefix}sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${tableName.replace(/'/g, "''")}' COLLATE NOCASE`
              );
              exists = !!(tableCheck?.rows && tableCheck.rows.length > 0);
            } catch {
              exists = false;
            }
          }
          if (!exists) {
            throw new ResourceNotFoundError(
              `Table '${displayTable}' not found`,
              "TABLE_NOT_FOUND",
              {
                suggestion: "Run sqlite_list_tables to see available tables",
                resourceType: "table",
                resourceName: displayTable,
              }
            );
          }
        }

        return {
          success: true,
          rowCount: stats.length,
          stats,
        };
      } catch (err: unknown) {
        if (err instanceof ResourceNotFoundError) {
          // If the missing resource is dbstat itself, fall through to fallback
          if (err.details?.['resourceName'] !== "dbstat") {
            throw err;
          }
        }
        if (err instanceof Error && err.message.includes('sqlite_master')) {
          throw err;
        }
        
        // dbstat may not be available
        // Fallback to basic stats with optional table-specific estimates
        const pageCountResult =
          await adapter.executeReadQuery(dbName === "main" ? "PRAGMA page_count" : `PRAGMA ${quoteSingleIdentifier(dbName)}.page_count`);
        const totalPageCount =
          pageCountResult?.rows?.[0]?.["page_count"] ??
          pageCountResult?.rows?.[0]?.[0];
        const totalPages =
          typeof totalPageCount === "number"
            ? totalPageCount
            : Number(totalPageCount);

        // If a specific table is requested, provide table-specific estimate
        if (typeof tableName === "string") {
          const escapedTable = tableName.replace(/'/g, "''");
          const schemaPrefix = typeof dbName === "string" && dbName !== "main" ? `${quoteSingleIdentifier(dbName)}.` : "";

          // Check if table exists
          const isSys =
            ((escapedTable === "sqlite_master" || escapedTable === "sqlite_schema") &&
              dbName.toLowerCase() === "main") ||
            ((escapedTable === "sqlite_temp_master" ||
              escapedTable === "sqlite_temp_schema" ||
              escapedTable === "sqlite_master" ||
              escapedTable === "sqlite_schema") &&
              dbName.toLowerCase() === "temp");
          let exists = isSys;
          let tableCheck: { rows?: Record<string, unknown>[] } = {};
          if (!exists) {
            try {
              tableCheck = await adapter.executeReadQuery(
                `SELECT name, type FROM ${schemaPrefix}sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${escapedTable}' COLLATE NOCASE`,
              );
              exists = !!(tableCheck?.rows && tableCheck.rows.length > 0);
            } catch {
              exists = false;
            }
          } else {
            tableCheck = { rows: [{ type: 'table' }] };
          }
          if (!exists) {
            throw new ResourceNotFoundError(
              `Table '${displayTable}' not found`,
              "TABLE_NOT_FOUND",
              {
                suggestion: "Run sqlite_list_tables to see available tables",
                resourceType: "table",
                resourceName: displayTable,
              }
            );
          }

          const objType = rowString(tableCheck.rows?.[0], "type", "table");
          let rowCount = 0;
          if (objType === "table") {
            // Get row count for the specific table
            const countResult = await adapter.executeReadQuery(
              `SELECT COUNT(*) as count FROM ${schemaPrefix}${quoteSingleIdentifier(tableName)}`,
            );
            rowCount = Number(countResult?.rows?.[0]?.["count"] ?? 0);
          }

          // Estimate pages: ~100 rows per page for typical data
          const estimatedPages = Math.max(1, Math.ceil(rowCount / 100));

          return {
            success: true,
            table: effectiveTableInput ?? input.table,
            rowCount,
            estimatedPages,
            totalDatabasePages: totalPages,
            note: "dbstat virtual table not available; page count is estimated from row count (~100 rows/page)",
          };
        }

        // Get table count for additional context
        const countSchemaPrefix = dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
        const tableCountResult = await adapter.executeReadQuery(
          `SELECT COUNT(*) as cnt FROM ${countSchemaPrefix}sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`,
        );
        const tableCount = Number(tableCountResult?.rows?.[0]?.["cnt"] ?? 0);

        return {
          success: true,
          pageCount: totalPages,
          tableCount,
          note: "dbstat virtual table not available, showing basic stats",
        };
      }
    },
  };
}

/**
 * Vacuum database
 */
export function createVacuumTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vacuum",
    description:
      "Rebuild the database to reclaim space and optimize structure.",
    group: "admin",
    inputSchema: VacuumSchema,
    outputSchema: VacuumOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("Vacuum Database"),
    handler: async (params: unknown, context: RequestContext) => {
      let input: VacuumInput;
      let normalizedSchema: string | undefined;
      try {
        input = VacuumSchema.parse(params);
        if (input.schema !== undefined) {
          normalizedSchema =
            "table" in input && typeof input.table === "string"
              ? unquoteIdentifier(input.schema).trim()
              : validateAdminSchemaIdentifier(input.schema);
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
      const progress = buildProgressContext(context);

      if (normalizedSchema?.toLowerCase() === "temp") {
        return formatHandlerError(
          new ValidationError(
            "Cannot vacuum the temp database.",
            "VALIDATION_ERROR",
            {
              suggestion:
                "Vacuum the main database or an attached database instead.",
            },
          ),
        );
      }

      // Phase 1: Starting vacuum
      await sendProgress(progress, 1, 2, "Starting vacuum operation...");

      const targetSchema =
        normalizedSchema !== undefined
          ? quoteSingleIdentifier(normalizedSchema)
          : "";
      const sql = targetSchema ? `VACUUM ${targetSchema}` : "VACUUM";

      try {
        const start = Date.now();

        let before: number | undefined;
        let after: number | undefined;
        let saved: number | undefined;

        try {
          const pageCountQuery = targetSchema
            ? `PRAGMA ${targetSchema}.page_count`
            : "PRAGMA page_count";
          const pageSizeQuery = targetSchema
            ? `PRAGMA ${targetSchema}.page_size`
            : "PRAGMA page_size";
          const pageCountRes1 = await adapter.executeReadQuery(pageCountQuery);
          const pageSizeRes = await adapter.executeReadQuery(pageSizeQuery);
          const pc1 = Number(pageCountRes1?.rows?.[0]?.["page_count"]);
          const ps = Number(pageSizeRes?.rows?.[0]?.["page_size"]);
          if (!isNaN(pc1) && !isNaN(ps)) {
            before = pc1 * ps;
          }
        } catch {
          // Ignore
        }

        if (typeof adapter.executeWriteQuery === "function") {
          await adapter.executeWriteQuery(sql);
        } else {
          await adapter.executeQuery(sql);
        }

        if (input.analyze) {
          const targetForAnalyze = targetSchema || '"main"';
          const analyzeSql = `ANALYZE ${targetForAnalyze}`;
          if (typeof adapter.executeWriteQuery === "function") {
            await adapter.executeWriteQuery(analyzeSql);
          } else {
            await adapter.executeQuery(analyzeSql);
          }
        }

        const duration = Date.now() - start;

        try {
          if (before !== undefined) {
            const pageCountQuery2 = targetSchema
              ? `PRAGMA ${targetSchema}.page_count`
              : "PRAGMA page_count";
            const pageSizeQuery2 = targetSchema
              ? `PRAGMA ${targetSchema}.page_size`
              : "PRAGMA page_size";
            const pageCountRes2 =
              await adapter.executeReadQuery(pageCountQuery2);
            const pageSizeRes2 = await adapter.executeReadQuery(pageSizeQuery2);
            const pc2 = Number(pageCountRes2?.rows?.[0]?.["page_count"]);
            const ps2 = Number(pageSizeRes2?.rows?.[0]?.["page_size"]);
            if (!isNaN(pc2) && !isNaN(ps2)) {
              after = pc2 * ps2;
              saved = before - after;
            }
          }
        } catch {
          // Ignore
        }

        // Phase 2: Complete
        await sendProgress(progress, 2, 2, "Vacuum complete");

        return {
          success: true,
          message: input.analyze
            ? "Database vacuumed and analyzed"
            : "Database vacuumed",
          durationMs: duration,
          sizeChange:
            before !== undefined && after !== undefined && saved !== undefined
              ? {
                  before,
                  after,
                  saved,
                }
              : undefined,
        };
      } catch (error: unknown) {
        if (
          normalizedSchema !== undefined &&
          error instanceof Error &&
          /unknown database/i.test(error.message)
        ) {
          return formatHandlerError(
            new ResourceNotFoundError(error.message, "DATABASE_NOT_FOUND", {
              resourceType: "database",
              resourceName: normalizedSchema,
              suggestion:
                "Verify the attached database name exists using PRAGMA database_list.",
            }),
          );
        }
        return formatHandlerError(error);
      }
    },
  };
}

// =============================================================================
// New Virtual Table Tools
// =============================================================================

/**
 * Check if a module is available
 */
export async function isModuleAvailable(
  adapter: SqliteAdapter,
  moduleName: string,
): Promise<boolean> {
  try {
    const result = await adapter.executeQuery(
      `SELECT name FROM pragma_module_list WHERE name = '${moduleName}'`,
    );
    return (result.rows?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * Check if any CSV module is available (standard csv or sqlite-xsv variant)
 */
export async function isCsvModuleAvailable(
  adapter: SqliteAdapter,
): Promise<{ available: boolean; variant: "csv" | "xsv" | null }> {
  // Check for standard csv module
  if (await isModuleAvailable(adapter, "csv")) {
    return { available: true, variant: "csv" };
  }
  // Check for sqlite-xsv module (registers as xsv_reader)
  if (await isModuleAvailable(adapter, "xsv_reader")) {
    return { available: true, variant: "xsv" };
  }
  // Check for xsv (alternative name)
  if (await isModuleAvailable(adapter, "xsv")) {
    return { available: true, variant: "xsv" };
  }
  return { available: false, variant: null };
}
