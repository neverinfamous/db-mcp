/**
 * Operation Normalizers & Alias Maps for `sqlite_alter_table`
 */

export const VALID_ALTER_OPS = new Set([
  "add_column",
  "add",
  "add_col",
  "addcolumn",
  "rename_column",
  "rename_col",
  "renamecolumn",
  "drop_column",
  "drop",
  "drop_col",
  "dropcolumn",
  "rename_table",
  "rename",
  "rename_tbl",
  "renametable",
]);

export const ALTER_TABLE_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  target: "table",
  op: "operation",
  action: "operation",
  columnName: "column",
  column_name: "column",
  col: "column",
  new_name: "newName",
  newColumn: "newName",
  new_column: "newName",
  newColumnName: "newName",
  new_column_name: "newName",
  newTable: "newName",
  new_table: "newName",
  newTableName: "newName",
  new_table_name: "newName",
  to: "newName",
  dataType: "type",
  data_type: "type",
  columnType: "type",
  column_type: "type",
  default: "defaultValue",
  default_value: "defaultValue",
  database: "schema",
  db: "schema",
  alias: "schema",
};

export const cleanOpStr = (val: unknown): string =>
  typeof val === "string"
    ? val
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_")
    : "";

export const normalizeOperation = (val: unknown): unknown => {
  if (typeof val === "symbol") {
    return NaN;
  }
  if (typeof val === "string") {
    const lower = cleanOpStr(val);
    if (lower === "add" || lower === "add_col" || lower === "addcolumn") {
      return "add_column";
    }
    if (lower === "rename_col" || lower === "renamecolumn") {
      return "rename_column";
    }
    if (lower === "drop" || lower === "drop_col" || lower === "dropcolumn") {
      return "drop_column";
    }
    if (
      lower === "rename" ||
      lower === "rename_tbl" ||
      lower === "renametable"
    ) {
      return "rename_table";
    }
    return lower;
  }
  return val;
};

export const normalizeNullAlterOperation = (val: unknown): unknown =>
  val === null ? undefined : normalizeOperation(val);
