import { resolveAliasesMoved } from "../../types.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  defineSafeProp,
  hasDeepDirtySchemaValue,
  stripBlankTableAliases,
  stripNullFields,
} from "./tables-direct-preprocess.js";

export const INVALID_DESCRIBE_TABLE_INPUT = Symbol.for(
  "db-mcp.invalid-describe-table-input",
);
export const INVALID_DROP_TABLE_INPUT = Symbol.for(
  "db-mcp.invalid-drop-table-input",
);

const DESCRIBE_TABLE_DIRECT_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const DESCRIBE_TABLE_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
] as const;

const DROP_TABLE_DIRECT_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  name: "table",
  tbl: "table",
  ignoreMissing: "ifExists",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const DROP_TABLE_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "name",
  "tbl",
  "ifExists",
  "ignoreMissing",
  "schema",
  "database",
  "db",
  "alias",
] as const;

/** Copy enumerable own properties excluding `__proto__` onto a clean object. */
export function copySafeOwnProps(
  source: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(source)) {
    if (k !== "__proto__") {
      defineSafeProp(out, k, v);
    }
  }
  return out;
}

function preprocessManageTableDirectParams(
  val: unknown,
  aliasMap: Record<string, string>,
  nullableFields: readonly string[],
  invalidSymbol: symbol,
): unknown {
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasDeepDirtySchemaValue(val, false)
  ) {
    return invalidSymbol;
  }
  const clean = copySafeOwnProps(val);
  stripNullFields(clean, nullableFields);
  stripBlankTableAliases(clean);
  const resolved = resolveAliasesMoved(clean, aliasMap);
  if (!isRecord(resolved)) {
    return invalidSymbol;
  }
  const rec = copySafeOwnProps(resolved);
  stripBlankTableAliases(rec);
  return rec;
}

/**
 * Direct MCP preprocessor for `sqlite_describe_table`:
 * Accepts clean plain objects only, rejects containers, non-plain prototypes,
 * Symbols, own `__proto__`, and undocumented snake_case aliases, and resolves
 * documented registration aliases literally.
 */
export function preprocessDescribeTableDirectParams(val: unknown): unknown {
  return preprocessManageTableDirectParams(
    val,
    DESCRIBE_TABLE_DIRECT_ALIAS_MAP,
    DESCRIBE_TABLE_DIRECT_NULLABLE_FIELDS,
    INVALID_DESCRIBE_TABLE_INPUT,
  );
}

/**
 * Direct MCP preprocessor for `sqlite_drop_table`:
 * Accepts clean plain objects only, rejects containers, non-plain prototypes,
 * Symbols, own `__proto__`, and undocumented snake_case aliases, and resolves
 * documented registration aliases literally without boolean coercion.
 */
export function preprocessDropTableDirectParams(val: unknown): unknown {
  return preprocessManageTableDirectParams(
    val,
    DROP_TABLE_DIRECT_ALIAS_MAP,
    DROP_TABLE_DIRECT_NULLABLE_FIELDS,
    INVALID_DROP_TABLE_INPUT,
  );
}
