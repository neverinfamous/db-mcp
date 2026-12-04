/**
 * Direct MCP Validation Schemas for Vector Part 3
 * (`sqlite_vector_get` and `sqlite_vector_delete`)
 *
 * Cycle-free (zero imports from `codemode/` or `tools/`), strictly validates
 * literal Direct MCP payloads without Code Mode container/wrapper heuristics.
 */

import { z } from "zod";
import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  cleanupStrictVectorRecord,
  INVALID_VECTOR_INPUT,
} from "./helpers-strict.js";
import {
  applyDirectLiteralTableScope,
  coerceDirectScalarId,
  STRICT_DECIMAL_INT_RE,
  STRICT_NUMERIC_TOKEN_RE,
  validateDirectRootContainer,
} from "./direct-strict-guards.js";

export const VECTOR_DELETE_ALIASES: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  idCol: "idColumn",
  id_col: "idColumn",
  id_column: "idColumn",
  pk: "idColumn",
  primaryKey: "idColumn",
  primary_key: "idColumn",
  id: "ids",
  rowId: "ids",
  row_id: "ids",
  rowIds: "ids",
  row_ids: "ids",
  vectorId: "ids",
  vector_id: "ids",
  vectorIds: "ids",
  vector_ids: "ids",
  values: "ids",
};

export const VECTOR_GET_ALIASES: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  idCol: "idColumn",
  id_col: "idColumn",
  id_column: "idColumn",
  pk: "idColumn",
  primaryKey: "idColumn",
  primary_key: "idColumn",
  vectorCol: "vectorColumn",
  vector_column: "vectorColumn",
  vecCol: "vectorColumn",
  vec_col: "vectorColumn",
  embeddingColumn: "vectorColumn",
  embedding_column: "vectorColumn",
  embeddingCol: "vectorColumn",
  embedding_col: "vectorColumn",
  vecColumn: "vectorColumn",
  vec_column: "vectorColumn",
  column: "vectorColumn",
  col: "vectorColumn",
  ids: "id",
  rowId: "id",
  row_id: "id",
  rowIds: "id",
  row_ids: "id",
  vectorId: "id",
  vector_id: "id",
  vectorIds: "id",
  vector_ids: "id",
};

const GET_PLURAL_ID_ALIASES = [
  "ids",
  "rowIds",
  "row_ids",
  "vectorIds",
  "vector_ids",
] as const;

const DIRECT_NO_BINARY_KEYS = new Set<string>();

function isDirectScalarId(val: unknown): val is string | number {
  return (
    typeof val === "string" || (typeof val === "number" && Number.isFinite(val))
  );
}

function isQuotedToken(part: string): boolean {
  return (
    (part.startsWith('"') && part.endsWith('"') && part.length >= 2) ||
    (part.startsWith("'") && part.endsWith("'") && part.length >= 2)
  );
}

function preprocessDirectGetParams(val: unknown): unknown {
  const checked = validateDirectRootContainer(
    val,
    VECTOR_GET_ALIASES,
    ["table", "schema", "idColumn", "vectorColumn", "id"],
    DIRECT_NO_BINARY_KEYS,
  );
  if (checked.kind === "passthrough") return checked.value;

  const rawCopy = Object.fromEntries(Object.entries(checked.record));
  for (const pluralKey of GET_PLURAL_ID_ALIASES) {
    const pluralVal = rawCopy[pluralKey];
    if (Array.isArray(pluralVal)) {
      if (pluralVal.length === 1 && isDirectScalarId(pluralVal[0])) {
        rawCopy[pluralKey] = coerceDirectScalarId(pluralVal[0]);
      } else {
        return INVALID_VECTOR_INPUT;
      }
    }
  }

  const moved = resolveAliasesMoved(rawCopy, VECTOR_GET_ALIASES);
  if (!isPlainZeroArgObject(moved)) return moved;

  const scoped = applyDirectLiteralTableScope(moved, "table");
  const cleaned = cleanupStrictVectorRecord(scoped, VECTOR_GET_ALIASES);
  if (!isPlainZeroArgObject(cleaned)) return cleaned;

  const out = Object.fromEntries(Object.entries(cleaned));
  if (out["idColumn"] === null) Reflect.deleteProperty(out, "idColumn");
  if (out["vectorColumn"] === null) Reflect.deleteProperty(out, "vectorColumn");
  if (typeof out["id"] === "number" && !Number.isFinite(out["id"])) {
    return INVALID_VECTOR_INPUT;
  }
  return out;
}

export const VectorGetDirectPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    idColumn: z
      .string()
      .optional()
      .default("id")
      .describe("ID column name (default: 'id')"),
    vectorColumn: z
      .string()
      .optional()
      .default("vector")
      .describe("Vector column name (default: 'vector')"),
    id: z.preprocess(
      coerceDirectScalarId,
      z.union([z.string(), z.number()]).describe("Row identifier"),
    ),
  })
  .strict();

/** Strict Direct MCP validation schema for `sqlite_vector_get`. */
export const VectorGetDirectValidationSchema = buildValidatedPreprocessSchema(
  preprocessDirectGetParams,
  INVALID_VECTOR_INPUT,
  VectorGetDirectPostPreprocessSchema,
);

function isJsonNumPreDelim(ch: string | undefined): boolean {
  return (
    ch === "[" || ch === "," || ch === ":" ||
    ch === " " || ch === "\t" || ch === "\r" || ch === "\n"
  );
}

function isJsonNumPostDelim(ch: string | undefined): boolean {
  return (
    ch === "," || ch === "]" ||
    ch === " " || ch === "\t" || ch === "\r" || ch === "\n"
  );
}

function quoteUnsafeJsonIntsLinear(trimmed: string): string {
  const parts: string[] = [];
  let i = 0;
  let rawStart = 0;
  const len = trimmed.length;
  while (i < len) {
    const ch = trimmed[i];
    if (ch === '"') {
      let j = i + 1;
      let closed = false;
      while (j < len) {
        if (trimmed[j] === "\\") {
          j += 2;
        } else if (trimmed[j] === '"') {
          closed = true;
          break;
        } else {
          j++;
        }
      }
      if (!closed) return trimmed;
      i = j + 1;
      continue;
    }
    const isSign = ch === "+" || ch === "-";
    const digitStart = isSign ? i + 1 : i;
    const cc = trimmed.charCodeAt(digitStart);
    if (cc >= 48 && cc <= 57 && isJsonNumPreDelim(trimmed[i - 1])) {
      let end = digitStart + 1;
      while (end < len) {
        const dc = trimmed.charCodeAt(end);
        if (dc < 48 || dc > 57) break;
        end++;
      }
      if (end - digitStart >= 16 && isJsonNumPostDelim(trimmed[end])) {
        const tok = trimmed.slice(i, end);
        if (!Number.isSafeInteger(Number(tok))) {
          parts.push(trimmed.slice(rawStart, i), `"${tok}"`);
          rawStart = end;
        }
      }
      i = end;
      continue;
    }
    i++;
  }
  if (rawStart === 0) return trimmed;
  if (rawStart < len) parts.push(trimmed.slice(rawStart));
  return parts.join("");
}

function parseDirectJsonIdArray(trimmed: string): unknown {
  if (!(trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    return INVALID_VECTOR_INPUT;
  }
  const safeJson = quoteUnsafeJsonIntsLinear(trimmed);
  try {
    const parsed: unknown = JSON.parse(safeJson);
    if (!Array.isArray(parsed)) {
      return INVALID_VECTOR_INPUT;
    }
    const out: (string | number)[] = [];
    for (const el of parsed) {
      if (!isDirectScalarId(el)) {
        return INVALID_VECTOR_INPUT;
      }
      out.push(typeof el === "number" && Object.is(el, -0) ? 0 : el);
    }
    return out;
  } catch {
    return INVALID_VECTOR_INPUT;
  }
}

function parseNumericCsvDeleteIds(parts: readonly string[]): unknown {
  const out: (string | number)[] = [];
  for (const p of parts) {
    const n = Number(p);
    if (!Number.isFinite(n)) return INVALID_VECTOR_INPUT;
    if (STRICT_DECIMAL_INT_RE.test(p) && !Number.isSafeInteger(n)) {
      out.push(p);
    } else {
      out.push(Object.is(n, -0) ? 0 : n);
    }
  }
  return out;
}

function parseCsvDirectDeleteIds(trimmed: string, originalVal: string): unknown {
  const parts = trimmed.split(",").map((s) => s.trim());
  if (parts.some((p) => p.length === 0)) {
    const nonEmpty = parts.filter((p) => p.length > 0);
    if (
      nonEmpty.length > 0 &&
      nonEmpty.every((p) => STRICT_NUMERIC_TOKEN_RE.test(p) || isQuotedToken(p))
    ) {
      return INVALID_VECTOR_INPUT;
    }
    return [originalVal];
  }
  if (parts.every((p) => STRICT_NUMERIC_TOKEN_RE.test(p))) {
    return parseNumericCsvDeleteIds(parts);
  }
  if (parts.every((p) => isQuotedToken(p))) {
    return INVALID_VECTOR_INPUT;
  }
  return [originalVal];
}

/** Strict Direct MCP coercion for `sqlite_vector_delete` IDs (`string | number | (string | number)[]`). */
function coerceDirectDeleteIds(val: unknown): unknown {
  if (Array.isArray(val)) {
    const out: (string | number)[] = [];
    for (const el of val) {
      if (!isDirectScalarId(el)) {
        return INVALID_VECTOR_INPUT;
      }
      out.push(typeof el === "number" && Object.is(el, -0) ? 0 : el);
    }
    return out;
  }
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return INVALID_VECTOR_INPUT;
    return [Object.is(val, -0) ? 0 : val];
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return val;
    if (trimmed.startsWith("[") || trimmed.endsWith("]")) {
      return parseDirectJsonIdArray(trimmed);
    }
    if (trimmed.includes(",")) {
      return parseCsvDirectDeleteIds(trimmed, val);
    }
    return [val];
  }
  return val;
};

function preprocessDirectDeleteParams(val: unknown): unknown {
  const checked = validateDirectRootContainer(
    val,
    VECTOR_DELETE_ALIASES,
    ["table", "schema", "idColumn", "ids"],
    DIRECT_NO_BINARY_KEYS,
  );
  if (checked.kind === "passthrough") return checked.value;

  const moved = resolveAliasesMoved(checked.record, VECTOR_DELETE_ALIASES);
  if (!isPlainZeroArgObject(moved)) return moved;

  const scoped = applyDirectLiteralTableScope(moved, "table");
  const cleaned = cleanupStrictVectorRecord(scoped, VECTOR_DELETE_ALIASES);
  if (!isPlainZeroArgObject(cleaned)) return cleaned;

  const out = Object.fromEntries(Object.entries(cleaned));
  if (out["idColumn"] === null) Reflect.deleteProperty(out, "idColumn");
  if ("ids" in out) {
    const coercedIds = coerceDirectDeleteIds(out["ids"]);
    if (coercedIds === INVALID_VECTOR_INPUT) {
      return INVALID_VECTOR_INPUT;
    }
    out["ids"] = coercedIds;
  }
  return out;
}

export const VectorDeleteDirectPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    idColumn: z
      .string()
      .optional()
      .default("id")
      .describe("ID column name (default: 'id')"),
    ids: z
      .array(z.union([z.string(), z.number()]))
      .describe("IDs to delete"),
  })
  .strict();

/** Strict Direct MCP validation schema for `sqlite_vector_delete`. */
export const VectorDeleteDirectValidationSchema = buildValidatedPreprocessSchema(
  preprocessDirectDeleteParams,
  INVALID_VECTOR_INPUT,
  VectorDeleteDirectPostPreprocessSchema,
);
