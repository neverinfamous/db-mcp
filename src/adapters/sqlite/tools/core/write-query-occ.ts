import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
} from "../../../../utils/errors/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";

export function writeErrorResponse(error: unknown): Record<string, unknown> {
  return {
    ...formatHandlerError(error),
    rowsAffected: 0,
  };
}

// Strip string literals and identifiers in queryForStructure to match only top-level SQL keywords,
// and strip only single-quoted string literals in queryWithoutStringLiterals so quoted identifiers
// like "_version" or [_version] remain visible in the WHERE clause.
export function stripSqlLiteralsForOcc(safeQuery: string): {
  queryForStructure: string;
  queryWithoutStringLiterals: string;
} {
  let queryForStructure = "";
  let queryWithoutStringLiterals = "";
  let inString = false;
  let stringChar = "";

  for (let i = 0; i < safeQuery.length; i++) {
    const c = safeQuery[i] ?? " ";
    if (!inString) {
      if (c === "'" || c === '"' || c === "`") {
        inString = true;
        stringChar = c;
        queryForStructure += " ";
        queryWithoutStringLiterals += c === "'" ? " " : c;
      } else if (c === "[") {
        inString = true;
        stringChar = "]";
        queryForStructure += " ";
        queryWithoutStringLiterals += c;
      } else {
        queryForStructure += c;
        queryWithoutStringLiterals += c;
      }
      continue;
    }

    if (c !== stringChar) {
      queryForStructure += " ";
      queryWithoutStringLiterals += stringChar === "'" ? " " : c;
      continue;
    }

    const isDoubledQuote =
      (stringChar === "'" || stringChar === '"' || stringChar === "`") &&
      safeQuery[i + 1] === stringChar;
    if (isDoubledQuote) {
      i++;
      queryForStructure += "  ";
      queryWithoutStringLiterals += stringChar === "'" ? "  " : `${c}${c}`;
    } else {
      inString = false;
      queryForStructure += " ";
      queryWithoutStringLiterals += stringChar === "'" ? " " : c;
    }
  }

  return { queryForStructure, queryWithoutStringLiterals };
}

interface TargetTableRef {
  schema: string | undefined;
  table: string;
}

function extractTargetTables(
  queryWithoutStringLiterals: string,
  queryForStructure: string,
): TargetTableRef[] {
  const targetTables: TargetTableRef[] = [];
  // Match table name, allowing for optional schema prefix and quoting.
  // Group 1 matches the optional schema name; Group 2 matches the table name.
  const identPattern = `(?:[a-zA-Z_][a-zA-Z0-9_]*|"(?:[^"]|"")+"|\`(?:[^\`]|\`\`)+\\\`|\\[[^\\]]+\\])`;
  const tableRegex = new RegExp(
    `(?<!\\bDO\\s+)\\b(?:UPDATE(?:\\s+OR\\s+(?:ROLLBACK|ABORT|REPLACE|FAIL|IGNORE))?|DELETE\\s+FROM|REPLACE\\s+INTO)\\s+(?:(${identPattern})\\s*\\.\\s*)?(${identPattern})`,
    "gi",
  );
  let match: RegExpExecArray | null;
  while ((match = tableRegex.exec(queryWithoutStringLiterals)) !== null) {
    if (match[2]) {
      targetTables.push({
        schema: match[1] ? unquoteIdentifier(match[1]) : undefined,
        table: unquoteIdentifier(match[2]),
      });
    }
  }

  if (/\bON\s+CONFLICT\b/i.test(queryForStructure) && /\bDO\s+UPDATE\b/i.test(queryForStructure)) {
    const insertRegex = new RegExp(
      `\\bINSERT\\s+(?:OR\\s+(?:ROLLBACK|ABORT|REPLACE|FAIL|IGNORE)\\s+)?INTO\\s+(?:(${identPattern})\\s*\\.\\s*)?(${identPattern})`,
      "i",
    );
    const insertMatch = insertRegex.exec(queryWithoutStringLiterals);
    if (insertMatch?.[2]) {
      targetTables.push({
        schema: insertMatch[1] ? unquoteIdentifier(insertMatch[1]) : undefined,
        table: unquoteIdentifier(insertMatch[2]),
      });
    }
  }
  return targetTables;
}

async function checkTableVersioned(
  adapter: SqliteAdapter,
  ref: TargetTableRef,
): Promise<string | null> {
  const lowerTable = ref.table.toLowerCase();
  const sql =
    ref.schema !== undefined
      ? `SELECT m.name as tableName
         FROM pragma_table_list m
         JOIN pragma_table_info(m.name, m.schema) p
         WHERE m.type = 'table' AND lower(m.schema) = ? AND lower(m.name) = ? AND lower(p.name) = '_version'
         LIMIT 1`
      : `SELECT resolved.name as tableName
         FROM (
           SELECT m.schema, m.name
           FROM pragma_table_list m
           WHERE m.type = 'table' AND lower(m.name) = ?
           ORDER BY CASE WHEN lower(m.schema) = 'temp' THEN 0 WHEN lower(m.schema) = 'main' THEN 1 ELSE 2 END
           LIMIT 1
         ) resolved
         JOIN pragma_table_info(resolved.name, resolved.schema) p
         WHERE lower(p.name) = '_version'
         LIMIT 1`;
  const bindArgs =
    ref.schema !== undefined ? [ref.schema.toLowerCase(), lowerTable] : [lowerTable];
  const versionCheck = await adapter.executeReadQuery(sql, bindArgs);
  const firstRow = versionCheck.rows?.[0];
  return firstRow !== undefined ? rowString(firstRow, "tableName") : null;
}

export async function validateMissingExpectedVersion(
  adapter: SqliteAdapter,
  queryWithoutStringLiterals: string,
  queryForStructure: string,
): Promise<Record<string, unknown> | null> {
  const targetTables = extractTargetTables(queryWithoutStringLiterals, queryForStructure);
  if (targetTables.length === 0) return null;

  try {
    const versionedTable = await targetTables.reduce<Promise<string | null>>(
      async (chain, ref) => {
        const found = await chain;
        if (found !== null) return found;
        return checkTableVersioned(adapter, ref);
      },
      Promise.resolve(null),
    );
    if (versionedTable !== null) {
      return writeErrorResponse(
        new ConflictError(
          `expectedVersion is required when updating versioned table '${versionedTable}'`,
          "CONFLICT_ERROR",
          {
            conflictType: "missing_expected_version",
            suggestion:
              "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
          },
        ),
      );
    }
  } catch {
    // Ignore table lookup errors here, they will fail naturally during execution
  }
  return null;
}

function hasKeywordAt(text: string, index: number, keyword: string): boolean {
  if (!text.startsWith(keyword, index)) return false;
  const beforeOk = index === 0 || /\s/.test(text[index - 1] ?? "");
  if (!beforeOk) return false;
  if (keyword === "DO") {
    return /^DO\s+UPDATE\b/.test(text.slice(index));
  }
  return (
    index + keyword.length === text.length ||
    /[\s(]/.test(text[index + keyword.length] ?? "")
  );
}

function findTopLevelWhereIndices(queryUpper: string): {
  whereIndex: number;
  doUpdateIndex: number;
  returningIndex: number;
} {
  let depth = 0;
  let whereIndex = -1;
  let doUpdateIndex = -1;
  let returningIndex = -1;

  for (let i = 0; i < queryUpper.length; i++) {
    if (queryUpper[i] === "(") {
      depth++;
      continue;
    }
    if (queryUpper[i] === ")") {
      depth--;
      continue;
    }
    if (depth !== 0) continue;

    if (hasKeywordAt(queryUpper, i, "WHERE")) whereIndex = i;
    else if (hasKeywordAt(queryUpper, i, "DO")) doUpdateIndex = i;
    else if (hasKeywordAt(queryUpper, i, "RETURNING")) returningIndex = i;
  }

  return { whereIndex, doUpdateIndex, returningIndex };
}

function stripSubqueriesFromWhere(
  whereStructureSlice: string,
  whereIdentifiersSlice: string,
): string {
  // Strip any parenthesized subqueries (SELECT / WITH / VALUES) inside the WHERE clause
  // so that _version inside a subquery does not falsely satisfy top-level OCC validation.
  let topLevelWhere = "";
  let idx = 0;
  while (idx < whereStructureSlice.length) {
    const isSubqueryStart =
      whereStructureSlice[idx] === "(" &&
      /^\s*(?:SELECT|WITH|VALUES)\b/i.test(whereStructureSlice.slice(idx + 1));
    if (!isSubqueryStart) {
      topLevelWhere += whereIdentifiersSlice[idx] ?? " ";
      idx++;
      continue;
    }
    let subDepth = 0;
    while (idx < whereStructureSlice.length) {
      if (whereStructureSlice[idx] === "(") subDepth++;
      else if (whereStructureSlice[idx] === ")") {
        subDepth--;
        if (subDepth === 0) {
          idx++;
          break;
        }
      }
      idx++;
    }
    topLevelWhere += " ";
  }
  return topLevelWhere;
}

export function validatePresentExpectedVersion(
  leadingKeyword: string,
  queryForStructure: string,
  queryWithoutStringLiterals: string,
): Record<string, unknown> | null {
  const { whereIndex, doUpdateIndex, returningIndex } = findTopLevelWhereIndices(
    queryForStructure.toUpperCase(),
  );
  const isReplaceOrPlainInsert =
    leadingKeyword === "REPLACE" ||
    /\bINSERT\s+OR\s+REPLACE\b/i.test(queryForStructure) ||
    (leadingKeyword === "INSERT" && doUpdateIndex === -1);

  let validWhere = false;
  if (
    !isReplaceOrPlainInsert &&
    whereIndex !== -1 &&
    (doUpdateIndex === -1 || whereIndex > doUpdateIndex)
  ) {
    const endIdx =
      returningIndex > whereIndex ? returningIndex : queryWithoutStringLiterals.length;
    const topLevelWhere = stripSubqueriesFromWhere(
      queryForStructure.slice(whereIndex, endIdx),
      queryWithoutStringLiterals.slice(whereIndex, endIdx),
    );
    validWhere = /\b_VERSION\b/i.test(topLevelWhere);
  }

  if (validWhere) return null;
  return writeErrorResponse(
    new ValidationError(
      "When providing expectedVersion, you must include '_version = ?' (or expectedVersion) in your query's WHERE clause to enforce optimistic concurrency.",
      "VALIDATION_ERROR",
      {
        suggestion:
          "Add 'AND _version = ?' to your query's WHERE clause and pass the expected version in your params.",
        details: {},
      },
    ),
  );
}
