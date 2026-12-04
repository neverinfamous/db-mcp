import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/classes.js";
import { validateColumnExists } from "../column-validation.js";
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { CountCodeModeValidationSchema } from "../../schemas/core.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";

const ROWID_ALIASES = new Set(["rowid", "_rowid_", "oid"]);

function quoteFromInnerParsed(
  colTable: string,
  prefix: string,
  resolvedTableName: string,
): string | null {
  const innerUnquoted = unquoteIdentifier(colTable);
  if (
    innerUnquoted.toLowerCase().startsWith(prefix) &&
    innerUnquoted.length > prefix.length
  ) {
    return quoteSingleIdentifier(
      unquoteIdentifier(innerUnquoted.slice(prefix.length)),
    );
  }
  const innerParsed = parseTableReference(colTable);
  if (
    innerParsed.schema !== undefined &&
    innerParsed.schema !== "" &&
    innerParsed.schema.toLowerCase() === resolvedTableName.toLowerCase()
  ) {
    if (innerParsed.table === "") {
      quoteSingleIdentifier("");
    }
    return quoteSingleIdentifier(innerParsed.table);
  }
  return null;
}

/**
 * Quote a column reference against a resolved table name, preserving literal dotted
 * columns (e.g. "my.col") while resolving table-qualified columns (e.g. "users.id").
 */
export function quoteTableColumn(
  colRef: string,
  resolvedTableName: string,
  resolvedSchema?: string | null,
): string {
  const trimmedRef = colRef.trim();
  const rawUnquoted = unquoteIdentifier(trimmedRef);
  if (rawUnquoted.trim() === "") {
    throw new ValidationError(
      "Column name cannot be empty",
      "INVALID_IDENTIFIER",
    );
  }
  quoteSingleIdentifier(rawUnquoted);
  const colParsed = parseTableReference(trimmedRef);
  if (colParsed.schema !== undefined && colParsed.table === "") {
    quoteSingleIdentifier("");
  }
  const prefix = `${resolvedTableName.toLowerCase()}.`;
  const schemaTablePrefix = resolvedSchema
    ? `${resolvedSchema.toLowerCase()}.${prefix}`
    : "";
  if (
    schemaTablePrefix !== "" &&
    rawUnquoted.toLowerCase().startsWith(schemaTablePrefix) &&
    rawUnquoted.length > schemaTablePrefix.length
  ) {
    return quoteSingleIdentifier(
      unquoteIdentifier(rawUnquoted.slice(schemaTablePrefix.length)),
    );
  }
  if (
    rawUnquoted.toLowerCase().startsWith(prefix) &&
    rawUnquoted.length > prefix.length
  ) {
    return quoteSingleIdentifier(
      unquoteIdentifier(rawUnquoted.slice(prefix.length)),
    );
  }
  if (colParsed.schema !== undefined && colParsed.schema !== "") {
    if (colParsed.schema.toLowerCase() === resolvedTableName.toLowerCase()) {
      return quoteSingleIdentifier(colParsed.table);
    }
    const schemaMatches =
      resolvedSchema === undefined ||
      resolvedSchema === null ||
      resolvedSchema === "" ||
      colParsed.schema.toLowerCase() === resolvedSchema.toLowerCase();
    if (schemaMatches) {
      const quotedInner = quoteFromInnerParsed(
        colParsed.table,
        prefix,
        resolvedTableName,
      );
      if (quotedInner !== null) return quotedInner;
    }
  }
  return quoteSingleIdentifier(rawUnquoted);
}

export async function resolveConvenienceColumn(
  adapter: SqliteAdapter,
  rawTable: string,
  target: { safeTable: string; schema: string; table: string },
  colRef: string,
  isCodeMode = false,
): Promise<{
  sqlExpr: string;
  resolvedCol?: string;
  isImplicitRowid: boolean;
}> {
  const quotedCandidate = quoteTableColumn(
    colRef,
    target.table,
    target.schema,
  );
  try {
    const resolvedCol = await validateColumnExists(
      adapter,
      isCodeMode ? target.safeTable : rawTable,
      colRef,
      isCodeMode,
    );
    return {
      sqlExpr: quoteSingleIdentifier(resolvedCol),
      resolvedCol,
      isImplicitRowid: false,
    };
  } catch (colErr: unknown) {
    const bareCol = unquoteIdentifier(quotedCandidate);
    if (ROWID_ALIASES.has(bareCol.toLowerCase())) {
      const lowerRowid = bareCol.toLowerCase();
      try {
        await adapter.executeReadQuery(
          `SELECT ${lowerRowid} FROM ${target.safeTable} LIMIT 0`,
        );
        return {
          sqlExpr: lowerRowid,
          isImplicitRowid: true,
        };
      } catch {
        throw colErr;
      }
    }
    throw colErr;
  }
}

export function formatQualifiedTableCandidate(
  matchedSchema: string,
  matchedTable: string,
): string {
  const isSimple =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(matchedSchema) &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(matchedTable);
  return isSimple
    ? `${matchedSchema}.${matchedTable}`
    : `"${matchedSchema.replace(/"/g, '""')}"."${matchedTable.replace(/"/g, '""')}"`;
}

export const MAX_DOTTED_TABLE_PREFIX_LEN = 1030;

/** Collect top-level unquoted `.` positions inside `trimmed`, optionally stopping after `maxPrefixLen`. */
export function collectUnquotedDotIndices(
  trimmed: string,
  maxPrefixLen = MAX_DOTTED_TABLE_PREFIX_LEN,
): number[] {
  let quoteChar: string | null = null;
  const dotIndices: number[] = [];
  const limit = Math.min(trimmed.length, maxPrefixLen + 1);
  for (let i = 0; i < limit; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar === null) {
      if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
        quoteChar = ch;
      } else if (ch === ".") {
        dotIndices.push(i);
      }
      continue;
    }
    const isClosing =
      (quoteChar === "[" && ch === "]") ||
      (quoteChar !== "[" && ch === quoteChar);
    if (!isClosing) continue;

    if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
      i++;
    } else {
      quoteChar = null;
    }
  }
  return dotIndices;
}

function collectDottedSplitCandidates(
  s: string,
): { table: string; column: string }[] {
  const trimmed = s.trim();
  const dotIndices = collectUnquotedDotIndices(trimmed);
  const results: { table: string; column: string }[] = [];
  for (let j = dotIndices.length - 1; j >= 0; j--) {
    const idx = dotIndices[j];
    if (idx === undefined || idx <= 0 || idx >= trimmed.length - 1) continue;
    const tablePart = trimmed.slice(0, idx).trim();
    const columnPart = trimmed.slice(idx + 1).trim();
    if (
      tablePart === "" ||
      columnPart === "" ||
      /^(?:""|''|``|\[\])$/.test(tablePart) ||
      /^(?:""|''|``|\[\])$/.test(columnPart)
    ) {
      continue;
    }
    results.push({ table: tablePart, column: columnPart });
  }
  return results;
}

function getDottedSplits(raw: string): { table: string; column: string }[] {
  const primary = collectDottedSplitCandidates(raw);
  const unquoted = unquoteIdentifier(raw);
  if (unquoted !== raw) {
    primary.push(...collectDottedSplitCandidates(unquoted));
  }
  return primary;
}

async function isValidRecoveredCol(
  adapter: SqliteAdapter,
  tbl: string,
  col: string,
): Promise<boolean> {
  const trimmed = col.trim();
  if (trimmed === "*" || (trimmed === "1" && !/^["'`[]/.test(trimmed))) {
    return true;
  }
  const target = await resolveConvenienceTableTarget(adapter, tbl, true);
  try {
    await resolveConvenienceColumn(adapter, tbl, target, col, true);
    return true;
  } catch {
    return (
      !/["'`\]]\s*$/.test(trimmed) &&
      unquoteIdentifier(
        quoteTableColumn(trimmed, target.table, target.schema),
      ) === "*"
    );
  }
}

async function findFirstSequential<S, R>(
  items: S[],
  probe: (item: S) => Promise<R | null>,
): Promise<R | null> {
  return items.reduce<Promise<R | null>>(async (chain, item) => {
    const found = await chain;
    if (found !== null) return found;
    return probe(item);
  }, Promise.resolve(null));
}

export interface ExistingTableCatalog {
  namesLower: Set<string>;
  pairsLower: Set<string>;
  schemasLower: Set<string>;
}

function mapMasterAliasLower(nameLower: string): string {
  if (nameLower === "sqlite_master") return "sqlite_schema";
  if (nameLower === "sqlite_temp_master") return "sqlite_temp_schema";
  return nameLower;
}

export async function loadExistingTableCatalog(
  adapter: SqliteAdapter,
): Promise<ExistingTableCatalog> {
  const res = await adapter.executeReadQuery(
    "SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow')",
  );
  const namesLower = new Set<string>();
  const pairsLower = new Set<string>();
  const schemasLower = new Set<string>();
  for (const row of res.rows ?? []) {
    const rawName = row["name"];
    const rawSchema = row["schema"];
    if (typeof rawName !== "string" || rawName === "") continue;
    const nameLower = rawName.toLowerCase();
    namesLower.add(nameLower);
    if (typeof rawSchema === "string" && rawSchema !== "") {
      const schemaLower = rawSchema.toLowerCase();
      schemasLower.add(schemaLower);
      pairsLower.add(`${schemaLower}\0${nameLower}`);
    }
  }
  return { namesLower, pairsLower, schemasLower };
}

function parsedPairMatchesCatalog(
  parsed: { schema?: string | undefined; table: string },
  catalog: ExistingTableCatalog,
  allowSwappedSchema: boolean,
): boolean {
  if (parsed.schema === undefined || parsed.schema.trim() === "") return false;
  const s = mapMasterAliasLower(parsed.schema.trim().toLowerCase());
  const t = mapMasterAliasLower(parsed.table.trim().toLowerCase());
  if (catalog.pairsLower.has(`${s}\0${t}`)) return true;
  return allowSwappedSchema && catalog.pairsLower.has(`${t}\0${s}`);
}

export function tableCandidateExistsInCatalog(
  rawRef: string,
  catalog: ExistingTableCatalog,
  allowSwappedSchema = false,
): boolean {
  const unquoted = unquoteIdentifier(rawRef).trim();
  if (catalog.namesLower.has(mapMasterAliasLower(unquoted.toLowerCase()))) {
    return true;
  }
  if (parsedPairMatchesCatalog(parseTableReference(rawRef), catalog, allowSwappedSchema)) {
    return true;
  }
  if (unquoted !== rawRef) {
    return parsedPairMatchesCatalog(parseTableReference(unquoted), catalog, allowSwappedSchema);
  }
  return false;
}

async function isExistingTableAndColumn(
  adapter: SqliteAdapter,
  catalog: ExistingTableCatalog,
  tableRef: string,
  colRef: string,
): Promise<boolean> {
  if (!tableCandidateExistsInCatalog(tableRef, catalog, true)) return false;
  if ((await validateConvenienceTableExists(adapter, tableRef, true)) !== null) {
    return false;
  }
  return isValidRecoveredCol(adapter, tableRef, colRef);
}

async function recoverWithExplicitColumn<
  T extends { table: string; column?: string | undefined; distinct?: boolean | undefined },
>(
  adapter: SqliteAdapter,
  input: T,
  inputColumn: string,
  splits: { table: string; column: string }[],
  catalog: ExistingTableCatalog,
): Promise<T | null> {
  const schemaCandidate = !inputColumn.includes(".")
    ? unquoteIdentifier(inputColumn.trim()).trim()
    : !input.table.includes(".")
      ? unquoteIdentifier(input.table.trim()).trim()
      : "";
  const candidateSplits = !inputColumn.includes(".")
    ? splits
    : getDottedSplits(inputColumn);

  if (schemaCandidate !== "") {
    const matchedSchemaSplit = await findFirstSequential(
      candidateSplits,
      async (split) => {
        const combinedTable = formatQualifiedTableCandidate(
          schemaCandidate,
          unquoteIdentifier(split.table),
        );
        return (await isExistingTableAndColumn(adapter, catalog, combinedTable, split.column))
          ? { ...input, table: combinedTable, column: split.column }
          : null;
      },
    );
    if (matchedSchemaSplit !== null) return matchedSchemaSplit;
  }

  const matchedCombinedSplit = await findFirstSequential(
    getDottedSplits(`${input.table}.${inputColumn}`),
    async (split) =>
      (await isExistingTableAndColumn(adapter, catalog, split.table, split.column))
        ? { ...input, table: split.table, column: split.column }
        : null,
  );
  if (matchedCombinedSplit !== null) return matchedCombinedSplit;

  if (input.distinct !== undefined) return null;
  return findFirstSequential(splits, async (split) => {
    if (!(await isExistingTableAndColumn(adapter, catalog, split.table, split.column))) {
      return null;
    }
    const parsed = CountCodeModeValidationSchema.safeParse({
      ...input,
      table: split.table,
      column: split.column,
      distinct: inputColumn,
    });
    return parsed.success
      ? { ...input, table: split.table, column: split.column, distinct: parsed.data.distinct }
      : null;
  });
}

export async function recoverDottedCountTarget<
  T extends { table: string; column?: string | undefined; distinct?: boolean | undefined },
>(adapter: SqliteAdapter, input: T): Promise<T | null> {
  if (!input.table.includes(".") && !(input.column?.includes(".") ?? false)) {
    return null;
  }
  const splits = input.table.includes(".") ? getDottedSplits(input.table) : [];
  if (splits.length === 0 && !(input.column?.includes(".") ?? false)) {
    return null;
  }

  const catalog = await loadExistingTableCatalog(adapter);
  if (input.column !== undefined) {
    return recoverWithExplicitColumn(adapter, input, input.column, splits, catalog);
  }

  return findFirstSequential(splits, async (split) => {
    if (await isExistingTableAndColumn(adapter, catalog, split.table, split.column)) {
      return { ...input, table: split.table, column: split.column };
    }
    if (!catalog.schemasLower.has(unquoteIdentifier(split.table).toLowerCase())) {
      return null;
    }
    return findFirstSequential(
      getDottedSplits(unquoteIdentifier(split.column)),
      async (innerSplit) => {
        const combinedTable = formatQualifiedTableCandidate(
          unquoteIdentifier(split.table),
          unquoteIdentifier(innerSplit.table),
        );
        return (await isExistingTableAndColumn(adapter, catalog, combinedTable, innerSplit.column))
          ? { ...input, table: combinedTable, column: innerSplit.column }
          : null;
      },
    );
  });
}
