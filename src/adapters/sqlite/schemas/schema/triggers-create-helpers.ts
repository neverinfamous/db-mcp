import { stripNullFields } from "./tables-preprocess.js";
import {
  unwrapManageTableFields,
  unwrapManageTargetFields,
} from "./tables-manage-preprocess.js";

const stripBlankAliases = (
  rec: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
): void => {
  const canonVal = rec[canonicalKey];
  if (typeof canonVal === "string" && canonVal.trim() !== "") {
    for (const k of aliasKeys) {
      if (typeof rec[k] === "string" && rec[k].trim() === "") {
        Reflect.deleteProperty(rec, k);
      }
    }
  }
};

const TRIGGER_BLANK_ALIAS_GROUPS: readonly [string, readonly string[]][] = [
  ["table", ["tableName", "tbl"]],
  ["name", ["triggerName", "trigger"]],
  ["schema", ["database", "db", "alias"]],
  ["whenClause", ["when", "where", "whereClause", "condition"]],
  ["body", ["action", "sql", "statement", "statements"]],
];

const stripEmptyTriggerColAliases = (rec: Record<string, unknown>): void => {
  const rawCols = rec["columns"];
  const hasNonEmptyCols =
    (Array.isArray(rawCols) && rawCols.length > 0) ||
    (typeof rawCols === "string" && rawCols.trim() !== "");
  if (!hasNonEmptyCols) {
    return;
  }
  for (const k of ["updateColumns", "cols", "column", "col"]) {
    const aliasVal = rec[k];
    if (
      (Array.isArray(aliasVal) && aliasVal.length === 0) ||
      (typeof aliasVal === "string" && aliasVal.trim() === "")
    ) {
      Reflect.deleteProperty(rec, k);
    }
  }
};

export const normalizeCreateTriggerRecord = (
  rec: Record<string, unknown>,
  aliasKeys: readonly string[],
): Record<string, unknown> => {
  stripNullFields(rec, [
    "name",
    "table",
    "schema",
    "timing",
    "event",
    "body",
    "columns",
    "whenClause",
    "forEachRow",
    "ifNotExists",
    "temporary",
    ...aliasKeys,
  ]);
  for (const snakeAlias of [
    "trigger_name",
    "table_name",
    "update_columns",
    "when_clause",
    "where_clause",
    "for_each_row",
    "if_not_exists",
  ]) {
    if (snakeAlias in rec) {
      Reflect.deleteProperty(rec, snakeAlias);
    }
  }
  unwrapManageTargetFields(rec, "name", [
    "name",
    "triggerName",
    "trigger",
    "schema",
    "database",
    "db",
    "alias",
    "timing",
    "event",
    "body",
    "action",
    "sql",
    "statement",
    "statements",
    "whenClause",
    "when",
    "where",
    "whereClause",
    "condition",
    "forEachRow",
    "ifNotExists",
    "temporary",
    "temp",
  ]);
  unwrapManageTableFields(rec, ["table", "tableName", "tbl"]);
  for (const [canonical, aliases] of TRIGGER_BLANK_ALIAS_GROUPS) {
    stripBlankAliases(rec, canonical, aliases);
  }
  stripEmptyTriggerColAliases(rec);
  return rec;
};
