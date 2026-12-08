/**
 * Migration Risks Statement Evaluator Helpers
 *
 * Shared risk types, dotted table resolution, and ALTER TABLE risk checks
 * extracted from `risks-evaluator.ts` to keep modules modular and under 500 lines.
 */

import {
  SQL_IDENT_CAPTURE,
  SQL_TABLE_REF_PART,
  unescapeMatchedIdent,
  extractTableRefFromGroups,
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

export function resolveDottedTableRef(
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

function evaluateAlterColumnAndDropRisks(
  topLevelAlterAction: string,
  addRisk: AddRiskFn,
): void {
  if (
    /^(?:MODIFY|CHANGE|ALTER)(?:\s+(?:COLUMN(?:\s+|(?=["'`[]))|[A-Za-z0-9_$\u0080-\uFFFF]+|["'`[])|(?=["'`[]))/i.test(
      topLevelAlterAction,
    )
  ) {
    addRisk(
      "critical",
      "alter_limitation",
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
      "critical",
      "alter_limitation",
      "SQLite does not support dropping constraints (DROP CONSTRAINT, DROP PRIMARY KEY, DROP FOREIGN KEY) via ALTER TABLE.",
      "Create a new table without the constraint, copy data, drop old, and rename.",
    );
  } else if (
    /^DROP(?:\s+(?:COLUMN(?:\s+|(?=["'`[]))|[A-Za-z0-9_$\u0080-\uFFFF]+|["'`[])|(?=["'`[]))/i.test(
      topLevelAlterAction,
    )
  ) {
    addRisk(
      "high",
      "alter_limitation",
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
      "medium",
      "alter_limitation",
      "ALTER TABLE RENAME COLUMN requires SQLite 3.25.0+. Older versions will fail.",
      "Verify SQLite version >= 3.25.0.",
    );
  }
}

function evaluateAlterAddColumnRisks(
  topLevelAlterAction: string,
  addRisk: AddRiskFn,
): void {
  const isTableConstraintAdd =
    /^ADD\s+(?:CONSTRAINT\b|FOREIGN\s+KEY\b|CHECK\s*\()/i.test(
      topLevelAlterAction,
    );
  if (isTableConstraintAdd) {
    addRisk(
      "critical",
      "alter_limitation",
      "SQLite does not support ADD CONSTRAINT, ADD FOREIGN KEY, or ADD CHECK via ALTER TABLE.",
      "Create a new table with the constraint, copy data, drop old, and rename.",
    );
    return;
  }

  const isAddColumn =
    /^ADD(?:\s+|(?=["'`[]))(?:COLUMN(?:\s+|(?=["'`[])))?/i.test(
      topLevelAlterAction,
    );
  if (!isAddColumn) return;

  const addColConstraints = topLevelAlterAction
    .replace(
      /^ADD(?:\s+|(?=["'`[]))(?:COLUMN(?:\s+|(?=["'`[])))?(?!(?:PRIMARY\s+KEY|UNIQUE)\b)(?:(?:"_"|''|`_`|\[_\]|[A-Za-z0-9_$\u0080-\uFFFF]+)\s*)?/i,
      "",
    )
    .trim();

  if (/\b(?:GENERATED\s+ALWAYS\s+)?AS\s*\(\)\s*STORED\b/i.test(addColConstraints)) {
    addRisk(
      "critical",
      "alter_limitation",
      "SQLite does not support adding a STORED generated column via ALTER TABLE (only VIRTUAL generated columns can be added).",
      "Use a VIRTUAL generated column or recreate the table via the copy-table strategy.",
    );
  }
  if (
    /\bDEFAULT(?:\s+CURRENT_(?:TIME|DATE|TIMESTAMP)\b|\s*\(\))/i.test(
      addColConstraints,
    )
  ) {
    addRisk(
      "high",
      "alter_limitation",
      "Adding a column with a non-constant DEFAULT (CURRENT_TIME, CURRENT_DATE, CURRENT_TIMESTAMP, or parenthesized expression) will fail if the table has existing rows.",
      "Use a constant DEFAULT or add the column as nullable and backfill.",
    );
  }
  if (
    /\bNOT\s+NULL\b/i.test(addColConstraints) &&
    (!/\bDEFAULT\b/i.test(addColConstraints) ||
      /\bDEFAULT\s+NULL\b/i.test(addColConstraints)) &&
    !/\b(?:GENERATED\s+ALWAYS\s+)?AS\s*\(\)/i.test(addColConstraints)
  ) {
    addRisk(
      "high",
      "alter_limitation",
      "Adding a NOT NULL column without DEFAULT will fail if the table has existing rows.",
      "Add a DEFAULT value or make the column nullable.",
    );
  }
  if (/\bPRIMARY\s+KEY\b/i.test(addColConstraints)) {
    addRisk(
      "critical",
      "alter_limitation",
      "SQLite does not support adding a PRIMARY KEY column via ALTER TABLE.",
      "Use the copy-table strategy: create new table, copy data, drop old, rename.",
    );
  }
  if (/\bUNIQUE\b/i.test(addColConstraints)) {
    addRisk(
      "high",
      "alter_limitation",
      "Adding a UNIQUE column that may conflict with existing data will fail.",
      "Verify no duplicate values exist, or add the column as nullable first.",
    );
  }
}

const RENAME_TABLE_RISK_REGEX = new RegExp(
  `ALTER\\s+TABLE(?:\\s+|(?=["'\`\\[]))${SQL_TABLE_REF_PART}(?:\\s+|(?<=["'\`\\]]))RENAME\\s+TO(?:\\s+|(?=["'\`\\[]))${SQL_IDENT_CAPTURE}`,
  "i",
);

function evaluateAlterRenameTableRisks(
  noCommentsPart: string,
  state: RiskBatchState,
  addRisk: AddRiskFn,
): void {
  const renameTableMatch = RENAME_TABLE_RISK_REGEX.exec(noCommentsPart);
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
    (renameSchema?.toLowerCase() !== "main" &&
      state.tempCreatedInBatch.has(oldLower));

  if (isTempRename) {
    if (state.tempCreatedInBatch.has(newLower)) {
      addRisk(
        "high",
        "syntax",
        `Target table '${newTableName}' already exists. RENAME TO will fail.`,
        "Ensure target table name is unique or drop it first.",
      );
      return;
    }
    if (state.tempCreatedInBatch.has(oldLower)) {
      state.tempCreatedInBatch.delete(oldLower);
      state.tempCreatedInBatch.add(newLower);
    }
    return;
  }

  if (state.existingTables.has(newLower) || state.createdInBatch.has(newLower)) {
    addRisk(
      "high",
      "syntax",
      `Target table '${newTableName}' already exists. RENAME TO will fail.`,
      "Ensure target table name is unique or drop it first.",
    );
    return;
  }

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

export function evaluateAlterTableRisks(
  analyzedPart: string,
  noCommentsPart: string,
  state: RiskBatchState,
  addRisk: AddRiskFn,
): void {
  if (/^ALTER\b/i.test(analyzedPart) && !/^ALTER\s+TABLE\b/i.test(analyzedPart)) {
    addRisk(
      "critical",
      "alter_limitation",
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

  evaluateAlterColumnAndDropRisks(topLevelAlterAction, addRisk);
  evaluateAlterAddColumnRisks(topLevelAlterAction, addRisk);
  evaluateAlterRenameTableRisks(noCommentsPart, state, addRisk);
}
