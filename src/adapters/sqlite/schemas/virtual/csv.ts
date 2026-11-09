/**
 * CSV Virtual Table Input Schemas
 */

import { z } from "zod";
import { isRecord } from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  coerceBoolean,
  coerceNumber,
  stripNullOptionalFields,
  unwrapSingleCollectionItem,
} from "./outputs-and-helpers.js";
import {
  listVtableSchemaField,
  vtableNameField,
} from "./dbstat-and-vtable.js";

const unwrapPathQuotes = (rawVal: unknown): unknown => {
  const val = unwrapSingleCollectionItem(rawVal);
  if (typeof val !== "string") return val;
  const trimmed = val.trim();
  const hasBalancedQuotes =
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') &&
      trimmed.endsWith('"') &&
      !trimmed.slice(1, -1).includes('"')) ||
      (trimmed.startsWith("'") &&
        trimmed.endsWith("'") &&
        !trimmed.slice(1, -1).includes("'")) ||
      (trimmed.startsWith("`") &&
        trimmed.endsWith("`") &&
        !trimmed.slice(1, -1).includes("`")));
  return hasBalancedQuotes ? trimmed.slice(1, -1).trim() : trimmed;
};

const isLikelyCsvPath = (val: unknown): boolean => {
  const unwrapped = unwrapPathQuotes(val);
  if (typeof unwrapped !== "string") return false;
  return /[\\/]/.test(unwrapped) || /\.(csv|tsv|txt|dat)$/i.test(unwrapped);
};

const unwrapCsvCollectionInput = (
  val: unknown,
  mode: "create" | "analyze",
): unknown => {
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    return Object.fromEntries(val as Iterable<[unknown, unknown]>);
  }
  const listVal =
    val instanceof Set || Object.prototype.toString.call(val) === "[object Set]"
      ? Array.from(val as Iterable<unknown>)
      : Array.isArray(val)
        ? (val as unknown[])
        : undefined;
  if (listVal === undefined) return val;
  const filtered = listVal.some((a) => a !== undefined && a !== null)
    ? listVal.filter((a) => a !== undefined && a !== null)
    : listVal;
  if (filtered.length === 0) return {};
  if (filtered.length === 1) {
    if (isRecord(filtered[0])) return filtered[0];
    return mode === "analyze"
      ? { filePath: filtered[0] }
      : { tableName: filtered[0] };
  }
  if (mode === "analyze") {
    return {
      filePath: filtered[0],
      ...(filtered[1] !== undefined ? { header: filtered[1] } : {}),
      ...(filtered[2] !== undefined ? { sampleRows: filtered[2] } : {}),
      ...(filtered[3] !== undefined ? { delimiter: filtered[3] } : {}),
    };
  }
  if (isLikelyCsvPath(filtered[0]) && !isLikelyCsvPath(filtered[1])) {
    return {
      filePath: filtered[0],
      tableName: filtered[1],
      ...(filtered[2] !== undefined ? { header: filtered[2] } : {}),
      ...(filtered[3] !== undefined ? { delimiter: filtered[3] } : {}),
      ...(filtered[4] !== undefined ? { schema: filtered[4] } : {}),
    };
  }
  return {
    tableName: filtered[0],
    filePath: filtered[1],
    ...(filtered[2] !== undefined ? { header: filtered[2] } : {}),
    ...(filtered[3] !== undefined ? { delimiter: filtered[3] } : {}),
    ...(filtered[4] !== undefined ? { schema: filtered[4] } : {}),
  };
};

const stripBlankCsvAliases = (
  val: unknown,
  groups: readonly {
    canonical: string;
    aliases: readonly string[];
    stripWhenCanonicalUndefined?: boolean;
  }[],
): unknown => {
  if (!isRecord(val)) return val;
  const copy: Record<string, unknown> = { ...val };
  const isNonBlank = (v: unknown): boolean =>
    (typeof v === "string" && String(unwrapPathQuotes(v)).trim() !== "") ||
    typeof v === "boolean" ||
    typeof v === "number" ||
    typeof v === "bigint";
  const isBlankString = (v: unknown): boolean =>
    typeof v === "string" && String(unwrapPathQuotes(v)).trim() === "";

  for (const { canonical, aliases, stripWhenCanonicalUndefined } of groups) {
    const allKeys = [canonical, ...aliases];
    const hasValid = allKeys.some((k) => isNonBlank(copy[k]));
    if (hasValid) {
      if (isBlankString(copy[canonical])) {
        Reflect.deleteProperty(copy, canonical);
      }
      for (const alias of aliases) {
        if (isBlankString(copy[alias])) {
          Reflect.deleteProperty(copy, alias);
        }
      }
    } else if (
      stripWhenCanonicalUndefined === true &&
      (copy[canonical] === undefined || copy[canonical] === null)
    ) {
      for (const alias of aliases) {
        if (isBlankString(copy[alias])) {
          Reflect.deleteProperty(copy, alias);
        }
      }
    }
  }
  return copy;
};

const csvFilePathField = z.preprocess(
  unwrapPathQuotes,
  z.string().trim().min(1, "File path cannot be empty"),
);

const csvDelimiterBase = z
  .string()
  .length(1, "Delimiter must be exactly one character")
  .regex(
    /^[\t\x20\x21\x23-\x26\x28-\x7E]$/,
    "Delimiter must be a printable ASCII character or tab (excluding single and double quotes)",
  );

const coerceDelimiter = (rawVal: unknown): unknown => {
  const val = unwrapSingleCollectionItem(rawVal);
  if (typeof val === "string") {
    const unwrapped =
      val.length >= 3 &&
      ((val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'")) ||
        (val.startsWith("`") && val.endsWith("`")))
        ? val.slice(1, -1)
        : val;
    if (unwrapped === "\\t") return "\t";
    return unwrapped;
  }
  return val;
};

const createCsvOptionalKeys = [
  "table_name",
  "table",
  "tbl",
  "name",
  "vtable",
  "virtualTable",
  "virtual_table",
  "target",
  "schema",
  "database",
  "db",
  "alias",
  "file_path",
  "filepath",
  "path",
  "file",
  "header",
  "hasHeader",
  "has_header",
  "delimiter",
  "sep",
  "separator",
] as const;

export const CreateCsvTableSchema = z.preprocess(
  (rawVal) => {
    const val = unwrapCsvCollectionInput(rawVal, "create");
    return stripNullOptionalFields(
      resolveAliasesMoved(
        stripBlankCsvAliases(val, [
          {
            canonical: "tableName",
            aliases: [
              "table_name",
              "table",
              "tbl",
              "name",
              "vtable",
              "virtualTable",
              "virtual_table",
              "target",
            ],
          },
          {
            canonical: "schema",
            aliases: ["database", "db", "alias"],
            stripWhenCanonicalUndefined: true,
          },
          {
            canonical: "filePath",
            aliases: ["file_path", "filepath", "path", "file"],
          },
          {
            canonical: "header",
            aliases: ["hasHeader", "has_header"],
            stripWhenCanonicalUndefined: true,
          },
          {
            canonical: "delimiter",
            aliases: ["sep", "separator"],
            stripWhenCanonicalUndefined: true,
          },
        ]),
        {
          table_name: "tableName",
          table: "tableName",
          tbl: "tableName",
          name: "tableName",
          vtable: "tableName",
          virtualTable: "tableName",
          virtual_table: "tableName",
          target: "tableName",
          database: "schema",
          db: "schema",
          alias: "schema",
          file_path: "filePath",
          filepath: "filePath",
          path: "filePath",
          file: "filePath",
          has_header: "header",
          hasHeader: "header",
          sep: "delimiter",
          separator: "delimiter",
        },
      ),
      createCsvOptionalKeys,
    );
  },
  z
    .object({
      tableName: vtableNameField.describe("Name for the virtual table"),
      table: vtableNameField.optional().describe("Alias for tableName"),
      tbl: vtableNameField.optional().describe("Alias for tableName"),
      name: vtableNameField.optional().describe("Alias for tableName"),
      vtable: vtableNameField.optional().describe("Alias for tableName"),
      virtualTable: vtableNameField.optional().describe("Alias for tableName"),
      target: vtableNameField.optional().describe("Alias for tableName"),
      schema: listVtableSchemaField.describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
      database: listVtableSchemaField.describe("Alias for schema"),
      db: listVtableSchemaField.describe("Alias for schema"),
      alias: listVtableSchemaField.describe("Alias for schema"),
      filePath: csvFilePathField.describe("Path to the CSV file"),
      filepath: csvFilePathField.optional().describe("Alias for filePath"),
      path: csvFilePathField.optional().describe("Alias for filePath"),
      file: csvFilePathField.optional().describe("Alias for filePath"),
      header: z.preprocess(
        coerceBoolean,
        z.boolean().optional().default(true).describe("First row is header"),
      ),
      hasHeader: z.preprocess(
        coerceBoolean,
        z.boolean().optional().describe("Alias for header"),
      ),
      delimiter: z.preprocess(
        coerceDelimiter,
        csvDelimiterBase.optional().default(",").describe("Column delimiter"),
      ),
      sep: z.preprocess(
        coerceDelimiter,
        csvDelimiterBase.optional().describe("Alias for delimiter"),
      ),
      separator: z.preprocess(
        coerceDelimiter,
        csvDelimiterBase.optional().describe("Alias for delimiter"),
      ),
    })
    .strict(),
);

const csvSampleRowsBase = z
  .number()
  .int()
  .min(1, "sampleRows must be at least 1")
  .max(1000, "sampleRows cannot exceed 1000");

const analyzeCsvOptionalKeys = [
  "file_path",
  "filepath",
  "path",
  "file",
  "header",
  "hasHeader",
  "has_header",
  "sampleRows",
  "sample_rows",
  "sampleSize",
  "sample_size",
  "limit",
  "maxRows",
  "max_rows",
  "delimiter",
  "sep",
  "separator",
] as const;

export const AnalyzeCsvSchemaSchema = z.preprocess(
  (rawVal) => {
    const val = unwrapCsvCollectionInput(rawVal, "analyze");
    return stripNullOptionalFields(
      resolveAliasesMoved(
        stripBlankCsvAliases(val, [
          {
            canonical: "filePath",
            aliases: ["file_path", "filepath", "path", "file"],
          },
          {
            canonical: "header",
            aliases: ["hasHeader", "has_header"],
            stripWhenCanonicalUndefined: true,
          },
          {
            canonical: "sampleRows",
            aliases: [
              "sample_rows",
              "sampleSize",
              "sample_size",
              "limit",
              "maxRows",
              "max_rows",
            ],
            stripWhenCanonicalUndefined: true,
          },
          {
            canonical: "delimiter",
            aliases: ["sep", "separator"],
            stripWhenCanonicalUndefined: true,
          },
        ]),
        {
          file_path: "filePath",
          filepath: "filePath",
          path: "filePath",
          file: "filePath",
          has_header: "header",
          hasHeader: "header",
          sample_rows: "sampleRows",
          sampleSize: "sampleRows",
          sample_size: "sampleRows",
          limit: "sampleRows",
          maxRows: "sampleRows",
          max_rows: "sampleRows",
          sep: "delimiter",
          separator: "delimiter",
        },
      ),
      analyzeCsvOptionalKeys,
    );
  },
  z
    .object({
      filePath: csvFilePathField.describe("Path to the CSV file"),
      filepath: csvFilePathField.optional().describe("Alias for filePath"),
      path: csvFilePathField.optional().describe("Alias for filePath"),
      file: csvFilePathField.optional().describe("Alias for filePath"),
      header: z.preprocess(
        coerceBoolean,
        z.boolean().optional().default(true).describe("First row is header"),
      ),
      hasHeader: z.preprocess(
        coerceBoolean,
        z.boolean().optional().describe("Alias for header"),
      ),
      sampleRows: z.preprocess(
        coerceNumber,
        csvSampleRowsBase
          .optional()
          .default(100)
          .describe("Rows to sample (1-1000)"),
      ),
      sampleSize: z.preprocess(
        coerceNumber,
        csvSampleRowsBase.optional().describe("Alias for sampleRows"),
      ),
      limit: z.preprocess(
        coerceNumber,
        csvSampleRowsBase.optional().describe("Alias for sampleRows"),
      ),
      maxRows: z.preprocess(
        coerceNumber,
        csvSampleRowsBase.optional().describe("Alias for sampleRows"),
      ),
      delimiter: z.preprocess(
        coerceDelimiter,
        csvDelimiterBase.optional().default(",").describe("Column delimiter"),
      ),
      sep: z.preprocess(
        coerceDelimiter,
        csvDelimiterBase.optional().describe("Alias for delimiter"),
      ),
      separator: z.preprocess(
        coerceDelimiter,
        csvDelimiterBase.optional().describe("Alias for delimiter"),
      ),
    })
    .strict(),
);

export type CreateCsvTableInput = z.infer<typeof CreateCsvTableSchema>;
export type AnalyzeCsvSchemaInput = z.infer<typeof AnalyzeCsvSchemaSchema>;
