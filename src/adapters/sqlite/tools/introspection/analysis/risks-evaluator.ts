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
  SQL_TABLE_REF_PART,
  extractTableRefFromGroups,
  hasTopLevelWhere,
} from "./risks-sql-parser.js";
import {
  type RiskLevel,
  type Risk,
  type RiskBatchState,
  type AddRiskFn,
  resolveDottedTableRef,
  evaluateAlterTableRisks,
} from "./risks-evaluator-helpers.js";

export type { RiskLevel, Risk, RiskBatchState, AddRiskFn };

const VALID_KEYWORDS = [
  "CREATE", "ALTER", "DROP", "VACUUM", "BEGIN", "COMMIT", "ROLLBACK", "END",
  "PRAGMA", "INSERT", "UPDATE", "DELETE", "REPLACE", "SELECT", "WITH",
  "VALUES", "ATTACH", "DETACH", "REINDEX", "ANALYZE", "SAVEPOINT", "RELEASE", "EXPLAIN",
];
const VALID_KEYWORD_REGEX = new RegExp(`^(?:${VALID_KEYWORDS.join("|")})\\b`, "i");
const CREATE_TABLE_RISK_REGEX = new RegExp(
  `CREATE\\s+(?:(TEMP|TEMPORARY)\\s+|VIRTUAL\\s+)?TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?(?:\\s+|(?=["'\`\\[]))${SQL_TABLE_REF_PART}`,
  "i",
);
const DROP_TABLE_RISK_REGEX = new RegExp(
  `DROP\\s+TABLE(?:\\s+IF\\s+EXISTS)?(?:\\s+|(?=["'\`\\[]))${SQL_TABLE_REF_PART}`,
  "i",
);

function evaluateCreateTableRisks(
  analyzedPart: string,
  noCommentsPart: string,
  state: RiskBatchState,
  addRisk: AddRiskFn,
): void {
  if (!/^CREATE\s+(?:(?:TEMP|TEMPORARY|VIRTUAL)\s+)?TABLE\b/i.test(analyzedPart)) return;
  const match = CREATE_TABLE_RISK_REGEX.exec(noCommentsPart);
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

function evaluateDropTableRisks(
  analyzedPart: string,
  noCommentsPart: string,
  state: RiskBatchState,
  addRisk: AddRiskFn,
): void {
  if (!/^DROP\s+TABLE\b/i.test(analyzedPart)) return;

  const tableMatch = DROP_TABLE_RISK_REGEX.exec(noCommentsPart);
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
