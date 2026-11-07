import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { resolveAliases } from "../../types.js";
import { getDatabaseSchemas } from "../schema/system-filters.js";
import {
  preprocessTableParams,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import { quoteTableColumn } from "./convenience-columns.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";

export async function preprocessDateMathParams(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<unknown> {
  if (typeof params === "object" && params !== null && !Array.isArray(params)) {
    const rec = {
      ...(resolveAliases(params, {
        tableName: "table",
        table_name: "table",
        name: "table",
        tbl: "table",
        database: "schema",
        db: "schema",
        alias: "schema",
      }) as Record<string, unknown>),
    };
    const unpackedTbl =
      rec["table"] instanceof Set ||
      Object.prototype.toString.call(rec["table"]) === "[object Set]"
        ? Array.from(rec["table"] as Iterable<unknown>)
        : rec["table"];
    if (
      rec["schema"] === undefined &&
      Array.isArray(unpackedTbl) &&
      unpackedTbl.length === 2 &&
      typeof unpackedTbl[0] === "string" &&
      typeof unpackedTbl[1] === "string"
    ) {
      rec["schema"] = unpackedTbl[0];
      rec["table"] = unpackedTbl[1];
    }
    for (const k of ["schema", "table"] as const) {
      const val =
        rec[k] instanceof Set ||
        Object.prototype.toString.call(rec[k]) === "[object Set]"
          ? Array.from(rec[k] as Iterable<unknown>)
          : rec[k];
      if (Array.isArray(val) && val.length === 1 && typeof val[0] === "string") {
        rec[k] = val[0];
      }
    }
    if (
      rec["schema"] === undefined &&
      Array.isArray(rec["conditions"]) &&
      rec["conditions"].length === 1
    ) {
      const cond0: unknown = rec["conditions"][0];
      if (
        typeof cond0 === "object" &&
        cond0 !== null &&
        (cond0 as Record<string, unknown>)["column"] === "schema" &&
        ((cond0 as Record<string, unknown>)["operator"] === "=" ||
          (cond0 as Record<string, unknown>)["operator"] === undefined) &&
        typeof (cond0 as Record<string, unknown>)["value"] === "string"
      ) {
        const candSchema = unquoteIdentifier(
          ((cond0 as Record<string, unknown>)["value"] as string).trim(),
        ).trim();
        const schemas = await getDatabaseSchemas(adapter).catch(() => [
          "main",
          "temp",
        ]);
        const matchedSchema = schemas.find(
          (s) => s.toLowerCase() === candSchema.toLowerCase(),
        );
        if (matchedSchema !== undefined && typeof rec["table"] === "string") {
          const rawTbl = unquoteIdentifier(rec["table"].trim()).trim();
          const colCheck = await adapter
            .executeReadQuery(
              `SELECT 1 FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = 'schema' LIMIT 1`,
              [rawTbl, matchedSchema],
            )
            .catch(() => ({ rows: [] }));
          if ((colCheck.rows?.length ?? 0) === 0) {
            const nextRec: Record<string, unknown> = {
              ...rec,
              schema: matchedSchema,
            };
            Reflect.deleteProperty(nextRec, "conditions");
            return preprocessTableParams(nextRec);
          }
        }
      }
    }
    if (typeof rec["table"] === "string" && typeof rec["schema"] === "string") {
      const rawSchema = unquoteIdentifier(rec["schema"].trim()).trim();
      const rawTable = unquoteIdentifier(rec["table"].trim()).trim();
      if (
        rawSchema !== "" &&
        rawTable !== "" &&
        parseTableReference(rec["table"].trim()).schema === undefined
      ) {
        const schemas = await getDatabaseSchemas(adapter).catch(() => [
          "main",
          "temp",
        ]);
        const isSchemaValid = schemas.some(
          (s) => s.toLowerCase() === rawSchema.toLowerCase(),
        );
        const tableAsSchema = !isSchemaValid
          ? schemas.find((s) => s.toLowerCase() === rawTable.toLowerCase())
          : undefined;
        if (tableAsSchema !== undefined) {
          return preprocessTableParams({
            ...rec,
            table: rec["schema"],
            schema: tableAsSchema,
          });
        }
      }
    }
    if (rec["schema"] === undefined && typeof rec["table"] === "string") {
      const rawTable = unquoteIdentifier(rec["table"].trim()).trim();
      const col1Key =
        typeof rec["column"] === "string"
          ? "column"
          : typeof rec["col"] === "string"
            ? "col"
            : typeof rec["columnName"] === "string"
              ? "columnName"
              : typeof rec["column_name"] === "string"
                ? "column_name"
                : typeof rec["field"] === "string"
                  ? "field"
                  : typeof rec["column1"] === "string"
                    ? "column1"
                    : typeof rec["col1"] === "string"
                      ? "col1"
                      : typeof rec["columnName1"] === "string"
                        ? "columnName1"
                        : typeof rec["endColumn"] === "string"
                          ? "endColumn"
                          : undefined;
      const col2Key =
        typeof rec["column2"] === "string"
          ? "column2"
          : typeof rec["col2"] === "string"
            ? "col2"
            : typeof rec["columnName2"] === "string"
              ? "columnName2"
              : typeof rec["startColumn"] === "string"
                ? "startColumn"
                : undefined;
      const rawColCandidate =
        col1Key !== undefined && typeof rec[col1Key] === "string"
          ? rec[col1Key]
          : undefined;
      const rawCol2Candidate =
        col2Key !== undefined && typeof rec[col2Key] === "string"
          ? rec[col2Key]
          : undefined;
      const rawTupleCols =
        Array.isArray(rec["columns"]) ||
        rec["columns"] instanceof Set ||
        Object.prototype.toString.call(rec["columns"]) === "[object Set]"
          ? Array.from(rec["columns"] as Iterable<unknown>).filter(
              (item): item is string => typeof item === "string",
            )
          : typeof rec["columns"] === "string"
            ? (() => {
                const trimmedCols = rec["columns"].trim();
                if (
                  trimmedCols.startsWith("[") &&
                  trimmedCols.endsWith("]")
                ) {
                  try {
                    const parsedCols: unknown = JSON.parse(trimmedCols);
                    if (Array.isArray(parsedCols)) {
                      return parsedCols.filter(
                        (item): item is string => typeof item === "string",
                      );
                    }
                  } catch {
                    // fall through
                  }
                }
                if (trimmedCols.includes(",")) {
                  return trimmedCols
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean);
                }
                return trimmedCols !== "" ? [trimmedCols] : [];
              })()
            : [];
      const allOperandCandidates = [
        ...(rawColCandidate !== undefined ? [rawColCandidate] : []),
        ...(rawCol2Candidate !== undefined ? [rawCol2Candidate] : []),
        ...(col1Key === undefined &&
        (rawTupleCols.length === 1 || rawTupleCols.length === 2)
          ? rawTupleCols
          : []),
      ].filter((c) => c.trim() !== "");
      if (rawTable !== "" && allOperandCandidates.length > 0) {
        const schemas = await getDatabaseSchemas(adapter).catch(() => [
          "main",
          "temp",
        ]);
        const tableMatchesSchema =
          parseTableReference(rec["table"].trim()).schema === undefined
            ? schemas.find((s) => s.toLowerCase() === rawTable.toLowerCase())
            : undefined;
        if (
          tableMatchesSchema !== undefined &&
          allOperandCandidates.some(
            (cand) => cand.includes(".") && !isDateLiteral(cand),
          )
        ) {
          const tblExists = await adapter
            .executeReadQuery(
              `SELECT 1 FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) LIMIT 1`,
              [rawTable],
            )
            .catch(() => ({ rows: [] }));
          if ((tblExists.rows?.length ?? 0) === 0) {
            const nextRec: Record<string, unknown> = {
              ...rec,
              schema: tableMatchesSchema,
            };
            Reflect.deleteProperty(nextRec, "table");
            return nextRec;
          }
        }
        if (
          rawColCandidate !== undefined &&
          rawColCandidate.trim() !== "" &&
          col1Key !== undefined
        ) {
          const rawColUnquoted = unquoteIdentifier(
            rawColCandidate.trim(),
          ).trim();
          const colMatchesSchema =
            parseTableReference(rawColCandidate.trim()).schema === undefined
              ? schemas.find(
                  (s) => s.toLowerCase() === rawColUnquoted.toLowerCase(),
                )
              : undefined;
          if (
            colMatchesSchema !== undefined &&
            rec["table"].includes(".") &&
            !isDateLiteral(rec["table"])
          ) {
            const directCheck = await validateConvenienceTableExists(
              adapter,
              rec["table"],
            );
            if (directCheck !== null) {
              const isDiffOperand =
                col1Key === "column1" ||
                col1Key === "col1" ||
                col1Key === "columnName1" ||
                col1Key === "endColumn" ||
                col2Key !== undefined;
              const targetColKey = isDiffOperand ? "column1" : "column";
              const nextRec: Record<string, unknown> = {
                ...rec,
                schema: colMatchesSchema,
                [targetColKey]: rec["table"],
              };
              if (col1Key !== targetColKey) {
                Reflect.deleteProperty(nextRec, col1Key);
              }
              Reflect.deleteProperty(nextRec, "table");
              return nextRec;
            }
          }
        }
      }
    }
  }
  return params;
}

export const ISO_DATE_LITERAL_REGEX =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

export function isDateLiteral(val: string): boolean {
  if (!val || val.trim() === "") return false;
  const trimmed = val.trim();
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    const inner = trimmed.slice(1, -1);
    if (inner.includes("\x00")) return false;
    const withoutPairs = inner.replace(/''/g, "");
    if (!withoutPairs.includes("'")) return true;
  }
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return true;
  if (ISO_DATE_LITERAL_REGEX.test(trimmed)) return true;
  const upper = trimmed.toUpperCase();
  if (
    upper === "CURRENT_TIMESTAMP" ||
    upper === "CURRENT_DATE" ||
    upper === "CURRENT_TIME"
  ) {
    return true;
  }
  return false;
}

export function formatDateOperand(
  val: string,
  resolvedTableName: string,
  resolvedColMap?: ReadonlyMap<string, string>,
  resolvedSchema?: string | null,
): string {
  const trimmed = val.trim();
  if (isDateLiteral(val)) {
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return trimmed;
    }
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return trimmed;
    if (ISO_DATE_LITERAL_REGEX.test(trimmed)) return `'${trimmed}'`;
    const upper = trimmed.toUpperCase();
    if (
      upper === "CURRENT_TIMESTAMP" ||
      upper === "CURRENT_DATE" ||
      upper === "CURRENT_TIME"
    ) {
      return upper;
    }
  }
  const resolved = resolvedColMap?.get(val);
  if (resolved !== undefined) {
    return quoteSingleIdentifier(resolved);
  }
  return quoteTableColumn(val, resolvedTableName, resolvedSchema);
}
