/**
 * Admin Resource Error Enrichment
 *
 * Extracted from `helpers.ts` to keep modules concise and <= 450 lines.
 */

import type { ErrorResponse } from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";

const TARGET_PARAM_KEYS = [
  "tableName",
  "table_name",
  "table",
  "tbl",
  "target",
  "index",
  "indexName",
  "index_name",
  "name",
  "collation",
  "pragma",
  "setting",
];
const SCHEMA_PARAM_KEYS = ["schema", "database", "db", "alias"];
const DB_ERROR_CODES = new Set([
  "DATABASE_NOT_FOUND",
  "DATABASE_ALREADY_ATTACHED",
  "TOO_MANY_ATTACHED_DATABASES",
  "DATABASE_OPEN_FAILED",
  "DB_LOCKED",
]);

function pickNonEmptyStr(obj: object, keys: string[]): string | undefined {
  for (const key of keys) {
    if (key in obj) {
      const v: unknown = Reflect.get(obj, key);
      if (typeof v === "string" && v.trim() !== "") return v;
    }
  }
  return undefined;
}

function enrichDatabaseResourceError(
  response: ErrorResponse,
  schemaParam: string | undefined,
  target: string | undefined,
): void {
  const errDbMatch =
    response.code === "DATABASE_NOT_FOUND" &&
    typeof response.error === "string"
      ? /unknown database\s+(['"]?)(.+?)\1$/i.exec(response.error)
      : null;
  const rawErrDb = errDbMatch?.[2]?.trim();
  const unescapedErrDb =
    rawErrDb !== undefined && rawErrDb !== ""
      ? errDbMatch?.[1] === '"'
        ? rawErrDb.replace(/""/g, '"')
        : errDbMatch?.[1] === "'"
          ? rawErrDb.replace(/''/g, "'")
          : rawErrDb
      : undefined;
  const dbResource =
    unescapedErrDb !== undefined && unescapedErrDb !== ""
      ? unescapedErrDb
      : schemaParam !== undefined
        ? unquoteIdentifier(schemaParam.trim()).trim()
        : target !== undefined
          ? parseTableReference(target.trim()).schema?.trim() ||
            unquoteIdentifier(target.trim()).trim()
          : undefined;
  if (
    dbResource !== undefined &&
    dbResource !== "" &&
    (response.code === "DATABASE_NOT_FOUND" ||
      response.details?.["resourceName"] === undefined ||
      response.details?.["resourceName"] === "unknown")
  ) {
    response.details = {
      ...response.details,
      resourceType: "database",
      resourceName: dbResource,
    };
  }
}

/**
 * Enrich resource error details with the appropriate database or table resourceName.
 */
export function enrichAdminResourceError(
  response: ErrorResponse,
  params: unknown,
  resolvedTargetInput?: string,
): void {
  if (
    response.category !== "resource" &&
    response.code !== "DATABASE_ALREADY_ATTACHED"
  ) {
    return;
  }

  const target =
    resolvedTargetInput ??
    (typeof params === "object" && params !== null
      ? pickNonEmptyStr(params, TARGET_PARAM_KEYS)
      : undefined);

  const schemaParam =
    typeof params === "object" && params !== null
      ? pickNonEmptyStr(params, SCHEMA_PARAM_KEYS)
      : undefined;

  if (response.code !== undefined && DB_ERROR_CODES.has(response.code)) {
    enrichDatabaseResourceError(response, schemaParam, target);
    return;
  }

  if (
    target !== undefined &&
    response.code !== "FILE_NOT_FOUND" &&
    response.details?.["resourceType"] !== "file"
  ) {
    const existingResource =
      typeof response.details?.["resourceName"] === "string"
        ? response.details["resourceName"]
        : undefined;
    const unquotedSchema =
      schemaParam !== undefined
        ? unquoteIdentifier(schemaParam.trim()).trim()
        : undefined;
    const isSwappedSchemaTarget =
      resolvedTargetInput === undefined &&
      existingResource !== undefined &&
      schemaParam !== undefined &&
      unquotedSchema !== undefined &&
      (existingResource === schemaParam.trim() ||
        existingResource === unquotedSchema ||
        existingResource
          .toLowerCase()
          .endsWith(`.${unquotedSchema.toLowerCase()}`));
    response.details = {
      ...response.details,
      resourceName: isSwappedSchemaTarget ? schemaParam.trim() : target,
    };
  }
}
