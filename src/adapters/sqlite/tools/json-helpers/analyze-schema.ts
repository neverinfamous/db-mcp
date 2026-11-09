/**
 * Analyze JSON Schema Tool
 *
 * Analyze JSON data in a column to infer its schema (types, nullability, counts).
 */

import { isJsonbSupported } from "../../json-utils.js";
import { AnalyzeJsonSchemaSchema, AnalyzeJsonSchemaOutputSchema } from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import {
  preprocessTableParams,
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { quoteTableColumn } from "../core/convenience.js";
import { validateColumnExists } from "../column-validation.js";
import { Buffer } from "node:buffer";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  findInvalidJsonJsValue,
  resolveConditionsPolymorphism,
  resolveDottedTableColumnParam,
  unwrapSingleStringFields,
} from "../json-operations/helpers.js";
import { collectNestedObjects } from "./read-filters.js";

const ANALYZE_SCHEMA_ALIAS_MAP = {
  tableName: "table",
  name: "table",
  tbl: "table",
  collection: "table",
  collectionName: "table",
  columnName: "column",
  col: "column",
  field: "column",
  jsonColumn: "column",
  dataColumn: "column",
  limit: "sampleSize",
  sample: "sampleSize",
  maxRows: "sampleSize",
  maxResults: "sampleSize",
  topK: "sampleSize",
  sample_size: "sampleSize",
} as const;

export function inferStringFormat(str: string): string {
  const isoDateTimeMatch =
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/.exec(
      str,
    );
  if (isoDateTimeMatch) {
    const year = Number(isoDateTimeMatch[1]);
    const month = Number(isoDateTimeMatch[2]);
    const day = Number(isoDateTimeMatch[3]);
    const hour = Number(isoDateTimeMatch[4]);
    const min = Number(isoDateTimeMatch[5]);
    const sec = Number(isoDateTimeMatch[6]);
    const d = new Date(Date.UTC(year, month - 1, day, hour, min, sec));
    if (
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= 31 &&
      hour >= 0 &&
      hour <= 23 &&
      min >= 0 &&
      min <= 59 &&
      sec >= 0 &&
      sec <= 59 &&
      d.getUTCFullYear() === year &&
      d.getUTCMonth() === month - 1 &&
      d.getUTCDate() === day
    ) {
      return "datetime";
    }
    return "string";
  }
  const isoDateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if (isoDateMatch) {
    const year = Number(isoDateMatch[1]);
    const month = Number(isoDateMatch[2]);
    const day = Number(isoDateMatch[3]);
    const d = new Date(Date.UTC(year, month - 1, day));
    if (
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= 31 &&
      d.getUTCFullYear() === year &&
      d.getUTCMonth() === month - 1 &&
      d.getUTCDate() === day
    ) {
      return "date";
    }
    return "string";
  }
  return "string";
}

function classifyElementValueType(item: unknown): string {
  if (item === null) return "null";
  if (Array.isArray(item)) return "array";
  if (typeof item === "string") return inferStringFormat(item);
  return typeof item;
}

function inferArrayElementType(arr: unknown[], existingItemType?: string): string | undefined {
  if (arr.length === 0) return existingItemType;
  let currentItemType = "null";
  const len = Math.min(arr.length, 100);
  for (let j = 0; j < len; j++) {
    const nextItemType = classifyElementValueType(arr[j]);
    if (currentItemType === "null") {
      currentItemType = nextItemType;
    } else if (nextItemType !== "null" && nextItemType !== currentItemType) {
      currentItemType = "mixed";
      break;
    }
  }
  if (existingItemType === undefined || existingItemType === "null") {
    return currentItemType;
  }
  if (existingItemType !== currentItemType && currentItemType !== "null") {
    return "mixed";
  }
  return existingItemType;
}

function formatSchemaTableQualified(schema: string, table: string): string {
  const isSimple =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schema) &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table);
  return isSimple
    ? `${schema}.${table}`
    : `"${schema.replace(/"/g, '""')}"."${table.replace(/"/g, '""')}"`;
}

/**
 * Analyze JSON schema from column data
 */
export function createAnalyzeJsonSchemaTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_analyze_schema",
    description:
      "Analyze JSON data in a column to infer its schema (types, nullability, counts).",
    group: "json",
    inputSchema: AnalyzeJsonSchemaSchema,
    outputSchema: AnalyzeJsonSchemaOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Analyze JSON Schema"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        let initialParams = params;
        if (isRecord(initialParams) && Object.keys(initialParams).length === 1) {
          const tblVal = initialParams["table"];
          if (
            tblVal instanceof Map ||
            Object.prototype.toString.call(tblVal) === "[object Map]"
          ) {
            initialParams = Object.fromEntries(
              tblVal as Iterable<[unknown, unknown]>,
            );
          } else if (Array.isArray(tblVal) && tblVal.length >= 3) {
            const tupleItems: unknown[] = tblVal;
            initialParams = {
              table: tupleItems[0],
              column: tupleItems[1],
              sampleSize: tupleItems[2],
            };
          }
        }
        let aliasedParams: unknown = unwrapSingleStringFields(
          preprocessTableParams(
            resolveConditionsPolymorphism(
              resolveAliases(initialParams, ANALYZE_SCHEMA_ALIAS_MAP),
            ),
          ),
          ["table", "column"],
        );
        if (
          isRecord(aliasedParams) &&
          typeof aliasedParams["table"] === "string" &&
          typeof aliasedParams["column"] === "string" &&
          typeof aliasedParams["sampleSize"] === "string"
        ) {
          const sampleTrimmed = aliasedParams["sampleSize"].trim();
          const tblRef = aliasedParams["table"].trim();
          const colRef = aliasedParams["column"].trim();
          if (sampleTrimmed !== "" && isNaN(Number(sampleTrimmed))) {
            const candidateSchema = unquoteIdentifier(tblRef).trim();
            const candidateSecondSchema = unquoteIdentifier(colRef).trim();
            const knownSchemas = new Set<string>(["main", "temp"]);
            try {
              const dbList = await adapter.executeReadQuery("PRAGMA database_list", []);
              for (const r of dbList.rows ?? []) {
                if (typeof r["name"] === "string") {
                  knownSchemas.add(r["name"].toLowerCase());
                }
              }
            } catch {
              // Ignore pragma error
            }
            const parsedTbl = parseTableReference(tblRef);
            const hasKnownTblSchema =
              parsedTbl.schema !== undefined &&
              parsedTbl.schema !== "" &&
              knownSchemas.has(parsedTbl.schema.toLowerCase());
            if (!hasKnownTblSchema) {
              if (knownSchemas.has(candidateSchema.toLowerCase())) {
                aliasedParams = {
                  ...aliasedParams,
                  table: formatSchemaTableQualified(candidateSchema, candidateSecondSchema),
                  column: sampleTrimmed,
                  sampleSize: undefined,
                };
              } else if (knownSchemas.has(candidateSecondSchema.toLowerCase())) {
                aliasedParams = {
                  ...aliasedParams,
                  table: formatSchemaTableQualified(candidateSecondSchema, candidateSchema),
                  column: sampleTrimmed,
                  sampleSize: undefined,
                };
              }
            }
          }
        }
        aliasedParams = await resolveDottedTableColumnParam(
          adapter,
          aliasedParams,
          "sampleSize",
        );
        aliasedParams = unwrapSingleStringFields(aliasedParams, ["table", "column"]);
        input = AnalyzeJsonSchemaSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const tableError = await validateConvenienceTableExists(adapter, input.table);
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(adapter, input.table);
        const safeTable = resolvedTarget.safeTable;
        quoteTableColumn(input.column, resolvedTarget.table, resolvedTarget.schema);
        const resolvedMainCol = await validateColumnExists(
          adapter,
          input.table,
          input.column,
        );
        const safeColumn = quoteSingleIdentifier(resolvedMainCol);

        const isValidExpr = isJsonbSupported()
          ? `json_valid(${safeColumn}, 9) = 1`
          : `json_valid(${safeColumn}) = 1`;

        const sql = `SELECT CASE WHEN ${isValidExpr} THEN json(${safeColumn}) ELSE NULL END as json_data, ${isValidExpr} as is_valid FROM ${safeTable} LIMIT ${input.sampleSize}`;
        const result = await adapter.executeReadQuery(sql, queryParams);

        interface PropertyType {
          type: string;
          nullable: boolean;
          count: number;
          itemType?: string;
          properties?: Record<string, PropertyType>;
        }
        const properties: Record<string, PropertyType> = {};
        const objectCounts = new WeakMap<Record<string, PropertyType>, number>();
        objectCounts.set(properties, 0);
        let nullCount = 0;
        let errorCount = 0;
        let rootType = "unknown";
        let rootItemType: string | undefined;

        const rows = result.rows ?? [];
        for (let i = 0; i < rows.length; i++) {
          if (i > 0 && i % 500 === 0) {
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
          const row = rows[i];
          if (!row) continue;
          const jsonData = row["json_data"];
          const isValid = row["is_valid"];

          if (isValid === 0) {
            errorCount++;
            continue;
          }
          if (jsonData === null || jsonData === undefined) {
            nullCount++;
            continue;
          }

          try {
            const jsonStr = Buffer.isBuffer(jsonData)
              ? jsonData.toString("utf8")
              : jsonData instanceof Uint8Array
                ? Buffer.from(jsonData).toString("utf8")
                : jsonData;
            const parsed: unknown =
              typeof jsonStr === "string" ? JSON.parse(jsonStr) : jsonStr;

            if (parsed === null) {
              nullCount++;
              continue;
            }
            if (findInvalidJsonJsValue(parsed) !== null) {
              errorCount++;
              continue;
            }

            const currentRootType = classifyElementValueType(parsed);
            if (Array.isArray(parsed)) {
              rootItemType = inferArrayElementType(parsed, rootItemType);
            }
            if (rootType === "unknown" || rootType === "null") {
              rootType = currentRootType;
            } else if (rootType !== currentRootType && currentRootType !== "null") {
              rootType = "mixed";
            }

            const MAX_DEPTH = 10;
            const analyzeObject = (
              obj: Record<string, unknown>,
              targetProps: Record<string, PropertyType>,
              depth: number,
            ): void => {
              objectCounts.set(targetProps, (objectCounts.get(targetProps) ?? 0) + 1);
              if (depth > MAX_DEPTH) return;
              let propCount = Object.keys(targetProps).length;
              for (const key in obj) {
                if (key === "__proto__" || key === "constructor" || key === "prototype") {
                  continue;
                }
                if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;

                if (!Object.prototype.hasOwnProperty.call(targetProps, key)) {
                  if (propCount >= 100) continue;
                  propCount++;
                  Object.defineProperty(targetProps, key, {
                    value: { type: "unknown", nullable: false, count: 0 },
                    writable: true,
                    enumerable: true,
                    configurable: true,
                  });
                }

                const propInfo = targetProps[key];
                if (!propInfo) continue;
                const value = obj[key];
                propInfo.count++;

                const valueType = classifyElementValueType(value);
                if (value === null) {
                  propInfo.nullable = true;
                } else if (Array.isArray(value)) {
                  const inferredElem = inferArrayElementType(value, propInfo.itemType);
                  if (inferredElem !== undefined) {
                    propInfo.itemType = inferredElem;
                  }
                }

                if (propInfo.type === "unknown" || propInfo.type === "null") {
                  propInfo.type = valueType;
                } else if (propInfo.type !== valueType && valueType !== "null") {
                  propInfo.type = "mixed";
                }

                if (isRecord(value)) {
                  propInfo.properties ??= {};
                  analyzeObject(value, propInfo.properties, depth + 1);
                } else if (Array.isArray(value)) {
                  const objectsInArray = collectNestedObjects(value, 10);
                  for (const item of objectsInArray) {
                    propInfo.properties ??= {};
                    analyzeObject(item, propInfo.properties, depth + 1);
                  }
                }
              }
            };

            if (isRecord(parsed)) {
              analyzeObject(parsed, properties, 1);
            } else if (Array.isArray(parsed)) {
              const objectsInArray = collectNestedObjects(parsed, MAX_DEPTH);
              for (const item of objectsInArray) {
                analyzeObject(item, properties, 1);
              }
            }
          } catch {
            errorCount++;
          }
        }

        const sampleSize = result.rows?.length ?? 0;
        const validJsonCount = sampleSize - nullCount - errorCount;

        if (sampleSize > 0 && validJsonCount === 0 && errorCount > 0) {
          throw new ValidationError(
            `Column '${input.column}' does not contain any valid JSON in the sampled rows`,
            "MALFORMED_JSON",
            { suggestion: "Verify that the column contains valid JSON data." },
          );
        }

        const markNullable = (
          props: Record<string, PropertyType>,
          parentCount: number,
        ): void => {
          for (const prop of Object.values(props)) {
            if (prop.count < parentCount) {
              prop.nullable = true;
            }
            if (prop.properties) {
              markNullable(
                prop.properties,
                objectCounts.get(prop.properties) ?? prop.count,
              );
            }
          }
        };

        markNullable(
          properties,
          objectCounts.get(properties) ?? sampleSize - nullCount - errorCount,
        );

        return {
          success: true,
          schema: {
            type: rootType === "unknown" ? "object" : rootType,
            itemType: rootItemType,
            properties,
            sampleSize,
            nullCount,
            errorCount,
          },
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
