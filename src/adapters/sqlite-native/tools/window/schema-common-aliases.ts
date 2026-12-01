import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  maskSqlQuotedSegments,
  splitTrailingOrderByModifier,
  stripTrailingOrderByModifier,
} from "../../../../utils/sql-comments.js";
import {
  coerceRankType,
  normalizeSelectColumnsInput as normalizeSelectColumnsInputHelper,
  normalizeWindowClauseList,
  parseSelectColumnsString,
  RANK_TYPE_MAP,
  splitLastUnquotedDot,
  toWindowAliasRecord as toWindowAliasRecordHelper,
  unwrapSingleStringTarget,
} from "./schema-alias-helpers.js";

export {
  coerceRankType,
  normalizeWindowClauseList,
  parseSelectColumnsString,
  RANK_TYPE_MAP,
  splitLastUnquotedDot,
  unwrapSingleStringTarget,
};

function isSetObj(val: unknown): val is Set<unknown> {
  return (
    val instanceof Set || Object.prototype.toString.call(val) === "[object Set]"
  );
}

export const unwrapTableAndSchemaTargets = (
  obj: Record<string, unknown>,
): void => {
  const unpackedTbl = isSetObj(obj["table"])
    ? Array.from(obj["table"])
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
  const maskedOrder = maskSqlQuotedSegments(trimmedOrder, "col");
  const { base: maskedBase, modifier: maskedMod } =
    splitTrailingOrderByModifier(maskedOrder);
  const modUpper = maskedMod.trim().replace(/\s+/g, " ").toUpperCase();
  const hasModBase = maskedBase.trim() !== "";
  if (
    maskedOrder.includes(",") ||
    (hasModBase && /^(?:ASC|DESC) NULLS (?:FIRST|LAST)$/.test(modUpper))
  ) {
    return orderBy;
  }
  const upperDir = cleanDir.replace(/\s+/g, " ").toUpperCase();
  if (hasModBase && (modUpper === "ASC" || modUpper === "DESC")) {
    if (/^NULLS (?:FIRST|LAST)$/.test(upperDir)) {
      return `${trimmedOrder} ${upperDir}`;
    }
    return orderBy;
  }
  if (hasModBase && /^NULLS (?:FIRST|LAST)$/.test(modUpper)) {
    if (upperDir === "ASC" || upperDir === "DESC") {
      const { base, modifier } = splitTrailingOrderByModifier(trimmedOrder);
      return `${base} ${upperDir} ${modifier.trimStart()}`;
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
    const maskedOrder = maskSqlQuotedSegments(rawOrder, (m) => "x".repeat(m.length));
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
      const firstColOnly = stripTrailingOrderByModifier(firstClause);
      const unquotedFirstClause = unquoteIdentifier(firstClause);
      const unquotedFirstColOnly = stripTrailingOrderByModifier(
        unquotedFirstClause,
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
          const { modifier } = splitTrailingOrderByModifier(unquotedFirstClause);
          const rebuiltFirst = `${splitFirst.column}${modifier}`;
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

export const normalizeSelectColumnsInput = normalizeSelectColumnsInputHelper;

export const toWindowAliasRecord = toWindowAliasRecordHelper;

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
