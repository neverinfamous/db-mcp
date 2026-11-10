import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";

export const RANK_TYPE_MAP: Record<string, string> = {
  rank: "rank", dense_rank: "dense_rank", denserank: "dense_rank",
  "dense-rank": "dense_rank", dense: "dense_rank",
  percent_rank: "percent_rank", percentrank: "percent_rank",
  "percent-rank": "percent_rank", percent: "percent_rank",
  pct_rank: "percent_rank", pctrank: "percent_rank",
  "pct-rank": "percent_rank", pct: "percent_rank",
  cume_dist: "cume_dist", cumedist: "cume_dist",
  "cume-dist": "cume_dist", cume: "cume_dist",
  cumulative: "cume_dist", cumulative_dist: "cume_dist",
  "cumulative-dist": "cume_dist", cumulativedist: "cume_dist",
  cumulative_distribution: "cume_dist",
  "cumulative-distribution": "cume_dist",
  cumulativedistribution: "cume_dist",
};

export const coerceRankType = (val: unknown): unknown => {
  if (typeof val === "string") {
    const normalized = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase();
    return RANK_TYPE_MAP[normalized] ?? val;
  }
  return val;
};

export const parseSelectColumnsString = (raw: string): unknown => {
  const trimmed = raw.trim();
  if (trimmed === "") return [];
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* fall through */
    }
  }
  const parts: string[] = [];
  let current = "";
  let quoteChar: string | null = null;
  let bracketDepth = 0;
  let hasUnquotedComma = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      current += ch;
      if (ch === quoteChar) {
        if (trimmed[i + 1] === quoteChar) {
          current += trimmed[i + 1] ?? "";
          i++;
        } else {
          quoteChar = null;
        }
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quoteChar = ch;
      current += ch;
    } else if (ch === "[") {
      bracketDepth++;
      current += ch;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth--;
      current += ch;
    } else if (ch === "," && bracketDepth === 0) {
      hasUnquotedComma = true;
      const item = current.trim();
      if (item !== "") parts.push(item);
      current = "";
    } else {
      current += ch;
    }
  }

  if (hasUnquotedComma) {
    const last = current.trim();
    if (last !== "") parts.push(last);
    return parts;
  }
  return [trimmed];
};

export const splitLastUnquotedDot = (
  raw: string,
): { table: string; column: string } | null => {
  const trimmed = raw.trim();
  let quoteChar: string | null = null;
  let lastDotIdx = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      if (
        (quoteChar === "[" && ch === "]") ||
        (quoteChar !== "[" && ch === quoteChar)
      ) {
        if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
          i++;
        } else {
          quoteChar = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
    } else if (ch === ".") {
      lastDotIdx = i;
    }
  }
  if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
  const tablePart = trimmed.slice(0, lastDotIdx).trim();
  const columnPart = trimmed.slice(lastDotIdx + 1).trim();
  if (
    tablePart === "" ||
    columnPart === "" ||
    /^(?:""|''|``|\[\])$/.test(tablePart) ||
    /^(?:""|''|``|\[\])$/.test(columnPart)
  ) {
    return null;
  }
  return { table: tablePart, column: columnPart };
};

export const unwrapSingleStringTarget = (val: unknown): unknown => {
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    const arr = Array.from(val as Iterable<unknown>);
    if (arr.length === 1 && typeof arr[0] === "string") return arr[0];
  }
  if (Array.isArray(val) && val.length === 1 && typeof val[0] === "string") {
    return val[0];
  }
  return val;
};

export const normalizeWindowClauseList = (val: unknown): unknown => {
  let target = val;
  if (
    target instanceof Set ||
    Object.prototype.toString.call(target) === "[object Set]"
  ) {
    target = Array.from(target as Iterable<unknown>);
  } else if (typeof target === "string") {
    const trimmed = target.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) &&
          parsed.every((v) => typeof v === "string")
        ) {
          target = parsed;
        }
      } catch {
        /* keep string */
      }
    }
  }
  if (Array.isArray(target) && target.every((v) => typeof v === "string")) {
    return target.join(", ");
  }
  return target;
};

export const unwrapTableAndSchemaTargets = (
  obj: Record<string, unknown>,
): void => {
  const unpackedTbl =
    obj["table"] instanceof Set ||
    Object.prototype.toString.call(obj["table"]) === "[object Set]"
      ? Array.from(obj["table"] as Iterable<unknown>)
      : obj["table"];
  if (
    obj["schema"] === undefined &&
    obj["database"] === undefined &&
    obj["db"] === undefined &&
    obj["alias"] === undefined &&
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    const t0 = unpackedTbl[0].trim();
    const t1 = unpackedTbl[1].trim();
    const u0 = unquoteIdentifier(t0).trim().toLowerCase();
    const u1 = unquoteIdentifier(t1).trim().toLowerCase();
    if (["main", "temp"].includes(u1) && !["main", "temp"].includes(u0)) {
      obj["schema"] = t1;
      obj["table"] = t0;
    } else {
      obj["schema"] = t0;
      obj["table"] = t1;
    }
  }
  for (const k of ["table", "column", "schema", "database", "db", "alias"]) {
    if (obj[k] !== undefined) obj[k] = unwrapSingleStringTarget(obj[k]);
  }
};

export const applySchemaQualification = (obj: Record<string, unknown>): void => {
  unwrapTableAndSchemaTargets(obj);
  const schemaCandidate = unwrapSingleStringTarget(
    obj["schema"] ?? obj["database"] ?? obj["db"] ?? obj["alias"],
  );
  if (
    typeof schemaCandidate === "string" &&
    schemaCandidate.trim() !== "" &&
    typeof obj["table"] === "string" &&
    obj["table"].trim() !== ""
  ) {
    const parsedTbl = parseTableReference(obj["table"]);
    const cleanSchema = unquoteIdentifier(schemaCandidate.trim());
    const schemaPart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchema)
      ? cleanSchema
      : quoteSingleIdentifier(cleanSchema);
    const rawTbl = obj["table"].trim();
    if (parsedTbl.schema === undefined || parsedTbl.schema === "") {
      const tblPart = rawTbl.startsWith(".")
        ? quoteSingleIdentifier(unquoteIdentifier(rawTbl))
        : rawTbl;
      obj["table"] = `${schemaPart}.${tblPart}`;
    } else if (parsedTbl.schema.toLowerCase() !== cleanSchema.toLowerCase()) {
      obj["table"] = `${schemaPart}.${quoteSingleIdentifier(unquoteIdentifier(rawTbl))}`;
    }
  }
};

export const appendOrderDirection = (orderBy: unknown, dir: unknown): unknown => {
  if (typeof orderBy !== "string" || typeof dir !== "string") {
    return orderBy;
  }
  const cleanDir = dir
    .trim()
    .replace(/^["'`]|["'`]$/g, "")
    .trim();
  if (
    !/^(?:(?:asc|desc)(?:\s+nulls\s+(?:first|last))?|nulls\s+(?:first|last))$/i.test(
      cleanDir,
    )
  ) {
    return orderBy;
  }
  const trimmedOrder = orderBy.trim();
  if (trimmedOrder === "") return orderBy;
  const maskedOrder = trimmedOrder.replace(
    /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
    "col",
  );
  if (
    maskedOrder.includes(",") ||
    /\S+\s+(?:asc|desc)\s+nulls\s+(?:first|last)\s*$/i.test(maskedOrder)
  ) {
    return orderBy;
  }
  const upperDir = cleanDir.replace(/\s+/g, " ").toUpperCase();
  if (/\S+\s+(?:asc|desc)\s*$/i.test(maskedOrder)) {
    if (/^NULLS\s+(?:FIRST|LAST)$/i.test(upperDir)) {
      return `${trimmedOrder} ${upperDir}`;
    }
    return orderBy;
  }
  if (/\S+\s+nulls\s+(?:first|last)\s*$/i.test(maskedOrder)) {
    if (/^(?:asc|desc)$/i.test(upperDir)) {
      return trimmedOrder.replace(
        /\s+(nulls\s+(?:first|last))\s*$/i,
        ` ${upperDir} $1`,
      );
    }
    return orderBy;
  }
  return `${trimmedOrder} ${upperDir}`;
};

export const deriveTableFromOrderBy = (obj: Record<string, unknown>): void => {
  const isMissingTable =
    obj["table"] === undefined ||
    (typeof obj["table"] === "string" && obj["table"].trim() === "");
  const isSchemaOnlyTable =
    typeof obj["table"] === "string" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(obj["table"].trim()));
  if ((isMissingTable || isSchemaOnlyTable) && typeof obj["orderBy"] === "string") {
    const rawOrder = obj["orderBy"].trim();
    const maskedOrder = rawOrder.replace(
      /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
      (m) => "x".repeat(m.length),
    );
    const commaIdx = maskedOrder.indexOf(",");
    if (commaIdx === -1) {
      const splitOrder =
        splitLastUnquotedDot(rawOrder) ??
        splitLastUnquotedDot(unquoteIdentifier(rawOrder));
      if (
        splitOrder !== null &&
        (!isSchemaOnlyTable ||
          !/^(?:main|temp)$/i.test(unquoteIdentifier(splitOrder.table.trim())))
      ) {
        if (isSchemaOnlyTable && obj["schema"] === undefined) {
          obj["schema"] = obj["table"];
        }
        obj["table"] = splitOrder.table;
        obj["orderBy"] = splitOrder.column;
      }
    } else {
      const firstClause = rawOrder.slice(0, commaIdx).trim();
      const firstColOnly = firstClause.replace(
        /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
        "",
      );
      const unquotedFirstClause = unquoteIdentifier(firstClause);
      const unquotedFirstColOnly = unquotedFirstClause.replace(
        /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
        "",
      );
      const splitFirst =
        splitLastUnquotedDot(firstColOnly) ??
        splitLastUnquotedDot(unquotedFirstColOnly);
      if (
        splitFirst !== null &&
        (!isSchemaOnlyTable ||
          !/^(?:main|temp)$/i.test(unquoteIdentifier(splitFirst.table.trim())))
      ) {
        if (isSchemaOnlyTable && obj["schema"] === undefined) {
          obj["schema"] = obj["table"];
        }
        obj["table"] = splitFirst.table;
        if (splitLastUnquotedDot(firstColOnly) === null) {
          const modMatch =
            /(\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i.exec(
              unquotedFirstClause,
            );
          const rebuiltFirst = `${splitFirst.column}${modMatch?.[1] ?? ""}`;
          obj["orderBy"] = `${rebuiltFirst},${rawOrder.slice(commaIdx + 1)}`;
        }
      }
    }
  }
};

export const deriveTableFromColumnOrOrderBy = (obj: Record<string, unknown>): void => {
  const isMissingTable =
    obj["table"] === undefined ||
    (typeof obj["table"] === "string" && obj["table"].trim() === "");
  const isSchemaOnlyTable =
    typeof obj["table"] === "string" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(obj["table"].trim()));
  if ((isMissingTable || isSchemaOnlyTable) && typeof obj["column"] === "string") {
    const splitCol =
      splitLastUnquotedDot(obj["column"]) ??
      splitLastUnquotedDot(unquoteIdentifier(obj["column"]));
    if (
      splitCol !== null &&
      (!isSchemaOnlyTable ||
        !/^(?:main|temp)$/i.test(unquoteIdentifier(splitCol.table.trim())))
    ) {
      if (isSchemaOnlyTable && obj["schema"] === undefined) {
        obj["schema"] = obj["table"];
      }
      obj["table"] = splitCol.table;
      obj["column"] = splitCol.column;
    }
  }
  deriveTableFromOrderBy(obj);
};

export const normalizeSelectColumnsInput = (val: unknown): unknown => {
  let target = val;
  if (target instanceof Set || Object.prototype.toString.call(target) === "[object Set]") {
    target = Array.from(target as Iterable<unknown>);
  }
  if (typeof target === "string") return parseSelectColumnsString(target);
  if (Array.isArray(target) && target.every((v) => typeof v === "string")) {
    return target.flatMap((item) => {
      const parsed = parseSelectColumnsString(item);
      return Array.isArray(parsed) && parsed.length > 1 ? (parsed as string[]) : [item];
    });
  }
  return target;
};

export const toWindowAliasRecord = (raw: unknown): Record<string, unknown> | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  if (raw instanceof Set || Object.prototype.toString.call(raw) === "[object Set]") return null;
  if (raw instanceof Map || Object.prototype.toString.call(raw) === "[object Map]") {
    return Object.fromEntries((raw as Map<unknown, unknown>).entries()) as Record<string, unknown>;
  }
  return { ...(raw as Record<string, unknown>) };
};

export const resolveRowNumberAliases = (raw: unknown): unknown => {
  const obj = toWindowAliasRecord(raw);
  if (obj === null) return raw;
  if (obj["tableName"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tableName"];
  if (obj["name"] !== undefined && obj["table"] === undefined) obj["table"] = obj["name"];
  if (obj["tbl"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tbl"];
  if (obj["order"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["order"];
  if (obj["sort"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sort"];
  if (obj["sortBy"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sortBy"];
  if (obj["orderColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["orderColumn"];
  if (obj["sortColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sortColumn"];
  if (obj["column"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["column"];
  if (obj["col"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["col"];
  if (obj["columnName"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["columnName"];
  if (obj["field"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["field"];
  if (obj["partition"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["partition"];
  if (obj["partitionColumn"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["partitionColumn"];
  if (obj["groupBy"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["groupBy"];
  if (obj["groupByColumn"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["groupByColumn"];
  if (obj["groupColumn"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["groupColumn"];
  if (obj["columns"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["columns"];
  if (obj["select"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["select"];
  if (obj["returnColumns"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["returnColumns"];
  if (obj["cols"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["cols"];
  if (obj["fields"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["fields"];
  if (obj["columnNames"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["columnNames"];
  if (obj["selectColumn"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["selectColumn"];
  if (obj["n"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["n"];
  if (obj["top"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["top"];
  if (obj["max"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["max"];
  if (obj["count"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["count"];
  if (obj["maxResults"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["maxResults"];
  if (obj["maxRows"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["maxRows"];
  if (obj["pageOffset"] !== undefined && obj["offset"] === undefined) obj["offset"] = obj["pageOffset"];
  if (obj["skip"] !== undefined && obj["offset"] === undefined) obj["offset"] = obj["skip"];
  if (obj["condition"] !== undefined && obj["conditions"] === undefined) obj["conditions"] = obj["condition"];
  if (obj["filter"] !== undefined && obj["conditions"] === undefined) obj["conditions"] = obj["filter"];
  if (obj["where"] !== undefined) {
    if (typeof obj["where"] === "string" && obj["whereClause"] === undefined) {
      obj["whereClause"] = obj["where"];
    } else if (obj["conditions"] === undefined) {
      obj["conditions"] = obj["where"];
    }
  }
  if (typeof obj["whereClause"] === "object" && obj["whereClause"] !== null) {
    if (obj["conditions"] === undefined) obj["conditions"] = obj["whereClause"];
    Reflect.deleteProperty(obj, "whereClause");
  }
  if (typeof obj["conditions"] === "string" && obj["whereClause"] === undefined) {
    try {
      const parsed = JSON.parse(obj["conditions"]) as unknown;
      if (typeof parsed !== "object" || parsed === null) {
        obj["whereClause"] = obj["conditions"];
        Reflect.deleteProperty(obj, "conditions");
      }
    } catch {
      obj["whereClause"] = obj["conditions"];
      Reflect.deleteProperty(obj, "conditions");
    }
  }
  unwrapTableAndSchemaTargets(obj);
  obj["orderBy"] = normalizeWindowClauseList(obj["orderBy"]);
  const dir = obj["direction"] ?? obj["orderDirection"] ?? obj["sortOrder"] ?? obj["dir"];
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], dir);
  deriveTableFromOrderBy(obj);
  obj["partitionBy"] = normalizeWindowClauseList(obj["partitionBy"]);
  obj["selectColumns"] = normalizeSelectColumnsInput(obj["selectColumns"]);
  for (const k of ["partitionBy", "selectColumns", "whereClause", "conditions", "limit", "offset"]) {
    if (obj[k] === null) obj[k] = undefined;
  }
  deriveTableFromColumnOrOrderBy(obj);
  applySchemaQualification(obj);
  return obj;
};

export const resolveRankAliases = (raw: unknown): unknown => {
  const base = resolveRowNumberAliases(raw);
  const obj = toWindowAliasRecord(base);
  if (obj === null) return base;
  if (obj["valueColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["valueColumn"];
  if (obj["targetColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["targetColumn"];
  if (obj["rankColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["rankColumn"];
  const dir = obj["direction"] ?? obj["orderDirection"] ?? obj["sortOrder"] ?? obj["dir"];
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], dir);
  deriveTableFromOrderBy(obj);
  applySchemaQualification(obj);
  if (obj["type"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["type"];
  if (obj["method"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["method"];
  if (obj["function"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["function"];
  if (obj["rankFunction"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["rankFunction"];
  if (obj["func"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["func"];
  if (obj["mode"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["mode"];
  if (obj["rank"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["rank"];
  if (obj["rankType"] === null) Reflect.deleteProperty(obj, "rankType");
  return obj;
};
