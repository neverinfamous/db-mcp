import { resolveAliasesMoved } from "../../types.js";
import {
  coerceBoolean,
  isNonPlainObject,
  isSetLike,
  stripBlankTableAliases,
  stripNullFields,
} from "./tables-preprocess.js";
import {
  unwrapListByTableParams,
  unwrapManageTableFields,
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

const LIST_TRIGGERS_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  excludeSystem: "excludeSystemTriggers",
  exclude_system: "excludeSystemTriggers",
  exclude_system_triggers: "excludeSystemTriggers",
  include_system_triggers: "includeSystemTriggers",
  include_system: "includeSystem",
  database: "schema",
  db: "schema",
  alias: "schema",
};

export const preprocessListTriggersInput = (val: unknown): unknown => {
  if (val === undefined || val === null) return {};
  if (isNonPlainObject(val)) {
    return Symbol.for("db-mcp.invalid-list-triggers-input");
  }
  const unwrapped = unwrapListByTableParams(val, "excludeSystemTriggers");
  if (isNonPlainObject(unwrapped)) {
    return Symbol.for("db-mcp.invalid-list-triggers-input");
  }
  const resolved = resolveAliasesMoved(unwrapped, LIST_TRIGGERS_ALIAS_MAP);
  if (
    typeof resolved === "object" &&
    resolved !== null &&
    !Array.isArray(resolved)
  ) {
    const rec: Record<string, unknown> = { ...resolved };
    stripNullFields(rec, [
      "table",
      "schema",
      "excludeSystemTriggers",
      "includeSystemTriggers",
      "includeSystem",
      ...Object.keys(LIST_TRIGGERS_ALIAS_MAP),
    ]);
    for (const snakeAlias of [
      "table_name",
      "exclude_system",
      "exclude_system_triggers",
      "include_system_triggers",
      "include_system",
    ]) {
      if (snakeAlias in rec) {
        Reflect.deleteProperty(rec, snakeAlias);
      }
    }
    unwrapManageTableFields(rec, [
      "table",
      "tableName",
      "name",
      "tbl",
      "schema",
      "database",
      "db",
      "alias",
      "excludeSystemTriggers",
      "excludeSystem",
    ]);
    stripBlankTableAliases(rec);
    stripBlankAliases(rec, "schema", ["database", "db", "alias"]);
    if (rec["excludeSystemTriggers"] === undefined) {
      const inc = rec["includeSystemTriggers"] ?? rec["includeSystem"];
      if (inc !== undefined) {
        const coerced = coerceBoolean(inc);
        rec["excludeSystemTriggers"] =
          typeof coerced === "boolean" ? !coerced : coerced;
      }
    }
    return rec;
  }
  return resolved;
};

export const splitTopLevelCommaColumns = (str: string): string[] => {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inBracket = false;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (inSingle) {
      current += ch;
      if (ch === "'" && str[i + 1] === "'") {
        current += "'";
        i++;
      } else if (ch === "'") {
        inSingle = false;
      }
    } else if (inDouble) {
      current += ch;
      if (ch === '"' && str[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inDouble = false;
      }
    } else if (inBacktick) {
      current += ch;
      if (ch === "`" && str[i + 1] === "`") {
        current += "`";
        i++;
      } else if (ch === "`") {
        inBacktick = false;
      }
    } else if (inBracket) {
      current += ch;
      if (ch === "]") {
        inBracket = false;
      }
    } else if (ch === "'") {
      inSingle = true;
      current += ch;
    } else if (ch === '"') {
      inDouble = true;
      current += ch;
    } else if (ch === "`") {
      inBacktick = true;
      current += ch;
    } else if (ch === "[") {
      inBracket = true;
      current += ch;
    } else if (ch === "(") {
      depth++;
      current += ch;
    } else if (ch === ")") {
      if (depth > 0) depth--;
      current += ch;
    } else if (ch === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
};

export const coerceTriggerColumns = (val: unknown): unknown => {
  if (isSetLike(val)) {
    return Array.from(val);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") {
      return [];
    }
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed;
        }
      } catch {
        // Fall through for SQLite bracket-quoted identifiers like [col]
      }
    }
    if (trimmed.includes(",")) {
      const split = splitTopLevelCommaColumns(trimmed);
      if (split.length > 1) {
        return split;
      }
    }
    return [val];
  }
  return val;
};
