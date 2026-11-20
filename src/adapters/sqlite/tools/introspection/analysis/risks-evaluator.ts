/**
 * Migration Risks Statement Evaluator
 *
 * Statement-level DDL/DML risk evaluation rules for `sqlite_migration_risks`:
 * CREATE TABLE, ALTER TABLE, DROP TABLE/INDEX, DELETE/UPDATE without WHERE,
 * VACUUM, FTS5, PRAGMA writable_schema, and sqlite_master mutations.
 */

import { stripSqlComments } from "../../../../sqlite-helpers.js";
import { extractMainStatementAfterWith } from "../../../../query-validation.js";
import {
  stripCommentsAndLiterals,
  SQL_IDENT_CAPTURE,
  SQL_TABLE_REF_PART,
  unescapeMatchedIdent,
  extractTableRefFromGroups,
  hasTopLevelWhere,
} from "./risks-sql-parser.js";

export type RiskLevel = "low" | "medium" | "high" | "critical";

export interface Risk {
  statement: string;
  statementIndex: number;
  riskLevel: RiskLevel;
  category: string;
  description: string;
  mitigation?: string | undefined;
}

export interface RiskBatchState {
  existingTables: Set<string>;
  createdInBatch: Set<string>;
  tempCreatedInBatch: Set<string>;
  dependentMap: Map<string, Set<string>>;
}

export type AddRiskFn = (
  riskLevel: RiskLevel,
  category: string,
  description: string,
  mitigation?: string,
) => void;

const VALID_KEYWORDS = [
  "CREATE", "ALTER", "DROP", "VACUUM", "BEGIN", "COMMIT", "ROLLBACK", "END",
  "PRAGMA", "INSERT", "UPDATE", "DELETE", "REPLACE", "SELECT", "WITH",
  "VALUES", "ATTACH", "DETACH", "REINDEX", "ANALYZE", "SAVEPOINT", "RELEASE", "EXPLAIN",
];
const VALID_KEYWORD_REGEX = new RegExp(`^(?:${VALID_KEYWORDS.join("|")})\\b`, "i");

function collapseParenthesizedGroups(sql: string): string {
  let out = "";
  let depth = 0;
  for (const ch of sql) {
    if (ch === "(") {
      if (depth === 0) out += "(";
      depth++;
    } else if (ch === ")") {
      if (depth > 0 && --depth === 0) out += ")";
      else if (depth === 0) out += ")";
    } else if (depth === 0) {
      out += ch;
    }
  }
  return out;
}

function resolveDottedTableRef(
  schema: string | undefined,
  table: string | undefined,
  state: RiskBatchState,
): { schema: string | undefined; table: string | undefined } {
  if (
    schema !== undefined &&
    table !== undefined &&
    !["main", "temp"].includes(schema.toLowerCase())
  ) {
    const dotted = `${schema}.${table}`;
    const dottedLower = dotted.toLowerCase();
    if (
      state.existingTables.has(dottedLower) ||
      state.createdInBatch.has(dottedLower) ||
      state.tempCreatedInBatch.has(dottedLower)
    ) {
      return { schema: undefined, table: dotted };
    }
  }
  return { schema, table };
}

function evaluateCreateTableRisks(
  analyzedPart: string,
  noCommentsPart: string,
  state: RiskBatchState,
  addRisk: AddRiskFn,
): void {
  if (!/^CREATE\s+(?:(?:TEMP|TEMPORARY|VIRTUAL)\s+)?TABLE\b/i.test(analyzedPart)) return;
  const createTableRegex = new RegExp(
    `CREATE\\s+(?:(TEMP|TEMPORARY)\\s+|VIRTUAL\\s+)?TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?(?:\\s+|(?=["'\`\\[]))${SQL_TABLE_REF_PART}`,
    "i",
  );
  const match = createTableRegex.exec(noCommentsPart);
  const isTempKeyword = match?.[1] !== undefined;
  const rawRef = match
    ? extractTableRefFromGroups(match.slice(2, 12))
    : { schema: undefined, table: undefined };
  const { schema: createSchema, table: tableName } = resolveDottedTableRef(
    rawRef.schema,
    rawRef.table,
    state,
  );
  if (!tableName) return;

  const lowerName = tableName.toLowerCase();
  const hasIfNotExists = /\bIF\s+NOT\s+EXISTS\b/i.test(analyzedPart);
  const isTempTable = isTempKeyword || createSchema?.toLowerCase() === "temp";

  if (isTempTable) {
    if (!hasIfNotExists && state.tempCreatedInBatch.has(lowerName)) {
      addRisk(
        "high", "syntax",
        `Table '${tableName}' already exists. CREATE TABLE will fail unless IF NOT EXISTS is used.`,
        "Add IF NOT EXISTS or verify the table name.",
      );
    }
    state.tempCreatedInBatch.add(lowerName);
  } else {
    if (!hasIfNotExists && (state.existingTables.has(lowerName) || state.createdInBatch.has(lowerName))) {
      addRisk(
        "high", "syntax",
        `Table '${tableName}' already exists. CREATE TABLE will fail unless IF NOT EXISTS is used.`,
        "Add IF NOT EXISTS or verify the table name.",
      );
    }
    if (!state.existingTables.has(lowerName)) state.createdInBatch.add(lowerName);
  }
}

function evaluateAlterTableRisks(
  analyzedPart: string,
  noCommentsPart: string,
  state: RiskBatchState,
  addRisk: AddRiskFn,
): void {
  if (/^ALTER\b/i.test(analyzedPart) && !/^ALTER\s+TABLE\b/i.test(analyzedPart)) {
    addRisk(
      "critical", "alter_limitation",
      "SQLite only supports ALTER TABLE; other objects (such as views, indexes, or triggers) cannot be altered directly.",
      "Drop and recreate the object instead of using ALTER.",
    );
  }
  if (!/^ALTER\s+TABLE\b/i.test(analyzedPart)) return;

  const alterPrefixMatch =
    /^ALTER\s+TABLE(?:\s+|(?=["'`[]))(?:(?:"_"|''|`_`|\[_\]|[A-Za-z0-9_$\u0080-\uFFFF]+)\s*\.\s*)?(?:"_"|''|`_`|\[_\]|[A-Za-z0-9_$\u0080-\uFFFF]+)\s*/i.exec(
      analyzedPart,
    );
  const alterAction = alterPrefixMatch
    ? analyzedPart.slice(alterPrefixMatch[0].length).trim()
    : analyzedPart;
  const topLevelAlterAction = collapseParenthesizedGroups(alterAction);

  if (
    /^(?:MODIFY|CHANGE|ALTER)(?:\s+(?:COLUMN(?:\s+|(?=["'`[]))|[A-Za-z0-9_$\u0080-\uFFFF]+|["'`[])|(?=["'`[]))/i.test(
      topLevelAlterAction,
    )
  ) {
    addRisk(
      "critical", "alter_limitation",
      "SQLite does not support ALTER COLUMN, MODIFY COLUMN, or CHANGE COLUMN.",
      "Use the copy-table strategy: create new table, copy data, drop old, rename.",
    );
  }
  if (
    /^DROP\s+(?:CONSTRAINT\b|PRIMARY\s+KEY\b|FOREIGN\s+KEY\b)/i.test(
      topLevelAlterAction,
    )
  ) {
    addRisk(
      "critical", "alter_limitation",
      "SQLite does not support dropping constraints (DROP CONSTRAINT, DROP PRIMARY KEY, DROP FOREIGN KEY) via ALTER TABLE.",
      "Create a new table without the constraint, copy data, drop old, and rename.",
    );
  } else if (
    /^DROP(?:\s+(?:COLUMN(?:\s+|(?=["'`[]))|[A-Za-z0-9_$\u0080-\uFFFF]+|["'`[])|(?=["'`[]))/i.test(
      topLevelAlterAction,
    )
  ) {
    addRisk(
      "high", "alter_limitation",
      "ALTER TABLE DROP COLUMN requires SQLite 3.35.0+. Older versions will fail.",
      "Verify SQLite version >= 3.35.0, or use the copy-table strategy.",
    );
  }

  if (
    /^RENAME\s+COLUMN\b/i.test(topLevelAlterAction) ||
    /^RENAME(?:\s+|(?=["'`[]))(?!TO\b)(?:"_"|''|`_`|\[_\]|[A-Za-z0-9_$\u0080-\uFFFF]+)(?:\s+|(?<=["'`\]]))TO\b/i.test(
      topLevelAlterAction,
    )
  ) {
    addRisk(
      "medium", "alter_limitation",
      "ALTER TABLE RENAME COLUMN requires SQLite 3.25.0+. Older versions will fail.",
      "Verify SQLite version >= 3.25.0.",
    );
  }

  const isTableConstraintAdd =
    /^ADD\s+(?:CONSTRAINT\b|FOREIGN\s+KEY\b|CHECK\s*\()/i.test(
      topLevelAlterAction,
    );
  const isAddColumn =
    !isTableConstraintAdd &&
    /^ADD(?:\s+|(?=["'`[]))(?:COLUMN(?:\s+|(?=["'`[])))?/i.test(
      topLevelAlterAction,
    );
  const addColConstraints = isAddColumn
    ? topLevelAlterAction
        .replace(
          /^ADD(?:\s+|(?=["'`[]))(?:COLUMN(?:\s+|(?=["'`[])))?(?!(?:PRIMARY\s+KEY|UNIQUE)\b)(?:(?:"_"|''|`_`|\[_\]|[A-Za-z0-9_$\u0080-\uFFFF]+)\s*)?/i,
          "",
        )
        .trim()
    : "";
  if (isTableConstraintAdd) {
    addRisk(
      "critical", "alter_limitation",
      "SQLite does not support ADD CONSTRAINT, ADD FOREIGN KEY, or ADD CHECK via ALTER TABLE.",
      "Create a new table with the constraint, copy data, drop old, and rename.",
    );
  }
  if (
    isAddColumn &&
    /\b(?:GENERATED\s+ALWAYS\s+)?AS\s*\(\)\s*STORED\b/i.test(addColConstraints)
  ) {
    addRisk(
      "critical", "alter_limitation",
      "SQLite does not support adding a STORED generated column via ALTER TABLE (only VIRTUAL generated columns can be added).",
      "Use a VIRTUAL generated column or recreate the table via the copy-table strategy.",
    );
  }
  if (
    isAddColumn &&
    /\bDEFAULT(?:\s+CURRENT_(?:TIME|DATE|TIMESTAMP)\b|\s*\(\))/i.test(
      addColConstraints,
    )
  ) {
    addRisk(
      "high", "alter_limitation",
      "Adding a column with a non-constant DEFAULT (CURRENT_TIME, CURRENT_DATE, CURRENT_TIMESTAMP, or parenthesized expression) will fail if the table has existing rows.",
      "Use a constant DEFAULT or add the column as nullable and backfill.",
    );
  }
  if (
    isAddColumn &&
    /\bNOT\s+NULL\b/i.test(addColConstraints) &&
    (!/\bDEFAULT\b/i.test(addColConstraints) ||
      /\bDEFAULT\s+NULL\b/i.test(addColConstraints)) &&
    !/\b(?:GENERATED\s+ALWAYS\s+)?AS\s*\(\)/i.test(addColConstraints)
  ) {
    addRisk(
      "high", "alter_limitation",
      "Adding a NOT NULL column without DEFAULT will fail if the table has existing rows.",
      "Add a DEFAULT value or make the column nullable.",
    );
  }
  if (isAddColumn && /\bPRIMARY\s+KEY\b/i.test(addColConstraints)) {
    addRisk(
      "critical", "alter_limitation",
      "SQLite does not support adding a PRIMARY KEY column via ALTER TABLE.",
      "Use the copy-table strategy: create new table, copy data, drop old, rename.",
    );
  }
  if (isAddColumn && /\bUNIQUE\b/i.test(addColConstraints)) {
    addRisk(
      "high", "alter_limitation",
      "Adding a UNIQUE column that may conflict with existing data will fail.",
      "Verify no duplicate values exist, or add the column as nullable first.",
    );
  }

  const renameTableRegex = new RegExp(
    `ALTER\\s+TABLE(?:\\s+|(?=["'\`\\[]))${SQL_TABLE_REF_PART}(?:\\s+|(?<=["'\`\\]]))RENAME\\s+TO(?:\\s+|(?=["'\`\\[]))${SQL_IDENT_CAPTURE}`,
    "i",
  );
  const renameTableMatch = renameTableRegex.exec(noCommentsPart);
  if (!renameTableMatch) return;

  const rawRenameRef = extractTableRefFromGroups(renameTableMatch.slice(1, 11));
  const { schema: renameSchema, table: oldTableName } = resolveDottedTableRef(
    rawRenameRef.schema,
    rawRenameRef.table,
    state,
  );
  const newTableName = unescapeMatchedIdent(renameTableMatch.slice(11, 16));
  if (!oldTableName || !newTableName) return;

  const oldLower = oldTableName.toLowerCase();
  const newLower = newTableName.toLowerCase();
  const isTempRename =
    renameSchema?.toLowerCase() === "temp" ||
    (renameSchema?.toLowerCase() !== "main" && state.tempCreatedInBatch.has(oldLower));

  if (isTempRename) {
    if (state.tempCreatedInBatch.has(newLower)) {
      addRisk(
        "high", "syntax",
        `Target table '${newTableName}' already exists. RENAME TO will fail.`,
        "Ensure target table name is unique or drop it first.",
      );
    } else if (state.tempCreatedInBatch.has(oldLower)) {
      state.tempCreatedInBatch.delete(oldLower);
      state.tempCreatedInBatch.add(newLower);
    }
  } else if (state.existingTables.has(newLower) || state.createdInBatch.has(newLower)) {
    addRisk(
      "high", "syntax",
      `Target table '${newTableName}' already exists. RENAME TO will fail.`,
      "Ensure target table name is unique or drop it first.",
    );
  } else {
    if (state.existingTables.has(oldLower)) {
      state.existingTables.add(newLower);
      state.existingTables.delete(oldLower);
    }
    if (state.createdInBatch.has(oldLower)) {
      state.createdInBatch.add(newLower);
      state.createdInBatch.delete(oldLower);
    }
    if (state.dependentMap.has(oldLower)) {
      const deps = state.dependentMap.get(oldLower);
      if (deps) state.dependentMap.set(newLower, deps);
      state.dependentMap.delete(oldLower);
    }
    for (const deps of state.dependentMap.values()) {
      for (const dep of Array.from(deps)) {
        if (dep.toLowerCase() === oldLower) {
          deps.delete(dep);
          deps.add(newTableName);
        }
      }
    }
  }
}

function evaluateDropTableRisks(
  analyzedPart: string,
  noCommentsPart: string,
  state: RiskBatchState,
  addRisk: AddRiskFn,
): void {
  if (!/^DROP\s+TABLE\b/i.test(analyzedPart)) return;

  const dropTableRegex = new RegExp(
    `DROP\\s+TABLE(?:\\s+IF\\s+EXISTS)?(?:\\s+|(?=["'\`\\[]))${SQL_TABLE_REF_PART}`,
    "i",
  );
  const tableMatch = dropTableRegex.exec(noCommentsPart);
  const rawDropRef = tableMatch
    ? extractTableRefFromGroups(tableMatch.slice(1, 11))
    : { schema: undefined, table: undefined };
  const { schema: dropSchema, table: tableName } = resolveDottedTableRef(
    rawDropRef.schema,
    rawDropRef.table,
    state,
  );
  const isTempDrop = dropSchema?.toLowerCase() === "temp";
  const isMainDrop = dropSchema?.toLowerCase() === "main";
  const lowerTableName = tableName?.toLowerCase();

  if (
    lowerTableName &&
    (isTempDrop
      ? state.tempCreatedInBatch.has(lowerTableName)
      : isMainDrop
        ? state.createdInBatch.has(lowerTableName)
        : state.createdInBatch.has(lowerTableName) || state.tempCreatedInBatch.has(lowerTableName))
  ) {
    addRisk("low", "destructive", `DROP TABLE '${tableName}' is dropping a table created in the same batch.`);
    if (isTempDrop || (!isMainDrop && state.tempCreatedInBatch.has(lowerTableName))) {
      state.tempCreatedInBatch.delete(lowerTableName);
    } else {
      state.createdInBatch.delete(lowerTableName);
    }
  } else if (!isTempDrop && tableName !== undefined && lowerTableName !== undefined && state.existingTables.has(lowerTableName)) {
    const dependents = Array.from(state.dependentMap.get(lowerTableName) ?? []);
    const dependentInfo = dependents.length > 0 ? ` Tables with FK references to '${tableName}': ${dependents.join(", ")}.` : "";
    addRisk(
      "critical", "destructive",
      `DROP TABLE will permanently delete '${tableName}' and all its data.${dependentInfo}`,
      `Back up data first with sqlite_backup or export the table.${dependentInfo ? " Handle or drop dependent tables first." : ""}`,
    );
    state.existingTables.delete(lowerTableName);
    state.createdInBatch.delete(lowerTableName);
    state.dependentMap.delete(lowerTableName);
    for (const deps of state.dependentMap.values()) {
      for (const dep of Array.from(deps)) {
        if (dep.toLowerCase() === lowerTableName) deps.delete(dep);
      }
    }
  } else if (tableName !== undefined && lowerTableName !== undefined) {
    if (/\bIF\s+EXISTS\b/i.test(analyzedPart)) {
      addRisk("low", "destructive", `Table '${tableName}' does not currently exist. IF EXISTS prevents an error.`);
    } else {
      addRisk(
        "medium", "syntax",
        `Table '${tableName}' does not currently exist. This will cause an error unless IF EXISTS is used.`,
        "Add IF EXISTS or verify the table name.",
      );
    }
  } else {
    addRisk("high", "destructive", "DROP TABLE will permanently delete the table and all its data.", "Back up data first.");
  }
}

export function evaluateStatementPartRisks(
  cleanedPart: string,
  state: RiskBatchState,
  addRisk: AddRiskFn,
): void {
  const noCommentsPart = stripSqlComments(cleanedPart).trim();
  const analyzedPart = stripCommentsAndLiterals(cleanedPart).trim();
  const isWithStmt = /^WITH\b/i.test(analyzedPart);
  const extractedAfterWith = isWithStmt
    ? extractMainStatementAfterWith(analyzedPart)
    : undefined;
  const effectiveAnalyzedPart = isWithStmt
    ? (extractedAfterWith ?? "")
    : analyzedPart;
  const effectiveNoCommentsPart = /^WITH\b/i.test(noCommentsPart)
    ? (extractMainStatementAfterWith(noCommentsPart) ?? "")
    : noCommentsPart;

  evaluateCreateTableRisks(analyzedPart, noCommentsPart, state, addRisk);

  if (
    !VALID_KEYWORD_REGEX.test(analyzedPart) ||
    (isWithStmt &&
      !/^(?:SELECT|INSERT|REPLACE|UPDATE|DELETE|VALUES)\b/i.test(
        effectiveAnalyzedPart.trim(),
      ))
  ) {
    addRisk(
      "high", "syntax",
      "Statement does not appear to begin with a recognized SQLite command.",
      "Verify SQL syntax. Commands should start with valid SQLite keywords like CREATE, ALTER, etc.",
    );
    return;
  }

  evaluateAlterTableRisks(analyzedPart, noCommentsPart, state, addRisk);
  evaluateDropTableRisks(analyzedPart, noCommentsPart, state, addRisk);

  if (/^DROP\s+INDEX/i.test(analyzedPart)) {
    addRisk(
      "medium", "index_removal",
      "Dropping an index may degrade query performance for queries that relied on it.",
      "Verify no critical queries depend on this index before dropping. Use sqlite_query_plan to check.",
    );
  }
  if (/^DELETE\b/i.test(effectiveAnalyzedPart) && !hasTopLevelWhere(effectiveAnalyzedPart)) {
    addRisk("critical", "data_loss", "DELETE without WHERE clause will remove all rows from the table.", "Add a WHERE clause to target specific rows.");
  }
  if (/^UPDATE\b/i.test(effectiveAnalyzedPart) && !hasTopLevelWhere(effectiveAnalyzedPart)) {
    addRisk("critical", "data_loss", "UPDATE without WHERE clause will modify all rows in the table.", "Add a WHERE clause to target specific rows.");
  }
  if (/^VACUUM\b/i.test(analyzedPart)) {
    addRisk(
      "medium", "performance",
      "VACUUM requires double the database size in free disk space and locks the database exclusively.",
      "Schedule during low-traffic periods. Ensure sufficient disk space.",
    );
  }
  if (/^CREATE\s+VIRTUAL\s+TABLE\b/i.test(analyzedPart) && /\bFTS5\b/i.test(analyzedPart)) {
    addRisk(
      "low", "fts5",
      "FTS5 virtual tables require rebuild after bulk data changes for accurate search results.",
      "After populating data, run: INSERT INTO table(table) VALUES('rebuild')",
    );
  }
  if (/^(?:BEGIN|COMMIT|ROLLBACK|END)\b/i.test(analyzedPart)) {
    addRisk("low", "transaction", "DDL in SQLite is automatically transactional. Explicit transactions are supported but not required for single statements.");
  }
  if (/^PRAGMA(?:\s+|(?=['"`[]))(?:['"`[]?\w+['"`\]]?\s*\.\s*)?['"`[]?writable_schema['"`\]]?(?:\s*=\s*|\s*\(\s*)['"`]?(?:1|ON|TRUE|YES)['"`]?(?:\s*\)|(?:\s|$|;))/i.test(noCommentsPart)) {
    addRisk(
      "critical", "corruption",
      "Enabling PRAGMA writable_schema allows direct modification of sqlite_master, which can permanently corrupt the database.",
      "Do not use writable_schema unless recovering a corrupted database.",
    );
  }
  if (/^(?:UPDATE(?:\s+OR\s+\w+)?(?:\s+|(?=['"`[]))|(?:INSERT|REPLACE)(?:\s+OR\s+\w+)?(?:\s+INTO)?(?:\s+|(?=['"`[]))|DELETE(?:\s+FROM)?(?:\s+|(?=['"`[])))(?:['"`[]?\w+['"`\]]?\s*\.\s*)?['"`[]?(?:sqlite_master|sqlite_schema|sqlite_temp_master|sqlite_temp_schema)['"`\]]?(?:\s|\(|$|(?<=["'`\]]))/i.test(effectiveNoCommentsPart)) {
    addRisk(
      "critical", "corruption",
      "Directly modifying sqlite_master can permanently corrupt the database schema.",
      "Use standard DDL statements (CREATE, ALTER, DROP) instead.",
    );
  }
}
