/**
 * Input Parsing & Target Resolution for SQLite Regex Tools
 *
 * Strictly gates Code Mode aliases, coercions, containers, and swapped-schema
 * heuristics behind `context.isCodeMode === true`, while enforcing deterministic
 * Direct MCP validation and omitted-table dotted-column lookup.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  collectUnquotedDotIndices,
  loadExistingTableCatalog,
  tableCandidateExistsInCatalog,
} from "../core/convenience-dotted-helpers.js";
import {
  getAttachedDatabaseNames,
  validateAdminSchemaIdentifier,
} from "../admin/helpers.js";
import { validateColumnExists as baseValidateColumnExists } from "../column-validation.js";
import { validateTableExists } from "../table-validation.js";
import {
  resolveTextTableTarget,
  validateColumnExists,
  validateColumnsExist,
} from "./helpers.js";
import { extractDirectConcatDottedContext } from "../../schemas/text/formatting.js";
import {
  RegexExtractCodeModeValidationSchema,
  RegexExtractValidationSchema,
  RegexMatchCodeModeValidationSchema,
  RegexMatchValidationSchema,
  extractDirectRegexDottedContext,
  type RegexExtractInput,
  type RegexMatchInput,
} from "../../schemas/text/regex.js";

export type RegexTableCheck = Awaited<ReturnType<typeof validateTableExists>>;

export interface ResolvedRegexTarget {
  table: string;
  column: string;
  tableCheck: RegexTableCheck;
  resolvedCol: string;
}

export interface ResolvedConcatTarget {
  table: string;
  columns: string[];
  tableCheck: RegexTableCheck;
  resolvedCols: string[];
}

/**
 * [BOUNDARY] Parse raw parameters with the Code Mode or Direct MCP regex schema.
 */
export function parseRegexExtractInput(
  params: unknown,
  isCodeMode: boolean,
): RegexExtractInput {
  return isCodeMode
    ? RegexExtractCodeModeValidationSchema.parse(params)
    : RegexExtractValidationSchema.parse(params);
}

/**
 * [BOUNDARY] Parse raw parameters with the Code Mode or Direct MCP regex schema.
 */
export function parseRegexMatchInput(
  params: unknown,
  isCodeMode: boolean,
): RegexMatchInput {
  return isCodeMode
    ? RegexMatchCodeModeValidationSchema.parse(params)
    : RegexMatchValidationSchema.parse(params);
}

function foldCandidateWithSchema(
  candidateTable: string,
  cleanSchema?: string,
): string {
  if (cleanSchema === undefined) {
    return candidateTable;
  }
  const parsed = parseTableReference(candidateTable);
  if (parsed.schema?.toLowerCase() === cleanSchema.toLowerCase()) {
    return candidateTable;
  }
  const rawTable = unquoteIdentifier(candidateTable.trim());
  return `${quoteSingleIdentifier(cleanSchema)}.${quoteSingleIdentifier(rawTable)}`;
}

function isDottedCandidateInCatalog(
  splitTable: string,
  catalog: Awaited<ReturnType<typeof loadExistingTableCatalog>>,
  cleanSchema?: string,
): boolean {
  if (cleanSchema === undefined) {
    return tableCandidateExistsInCatalog(splitTable, catalog, false);
  }
  const schemaLower = cleanSchema.toLowerCase();
  const rawLower = unquoteIdentifier(splitTable).toLowerCase();
  const parsed = parseTableReference(splitTable);
  const sameSchemaPrefix =
    parsed.schema?.toLowerCase() === schemaLower &&
    catalog.pairsLower.has(`${schemaLower}\0${parsed.table.toLowerCase()}`);
  return (
    sameSchemaPrefix || catalog.pairsLower.has(`${schemaLower}\0${rawLower}`)
  );
}

export async function resolveDirectDottedColumn(
  adapter: SqliteAdapter,
  rawDottedCol: string,
  cleanSchema?: string,
  allowImplicitRowid = true,
): Promise<{ table: string; column: string } | null> {
  if (!rawDottedCol.includes(".")) {
    return null;
  }
  const catalog = await loadExistingTableCatalog(adapter);
  const colValidator = allowImplicitRowid
    ? validateColumnExists
    : baseValidateColumnExists;
  const candidates = [rawDottedCol];
  const unquoted = unquoteIdentifier(rawDottedCol);
  if (unquoted !== rawDottedCol) {
    candidates.push(unquoted);
  }
  const steps: { qualifiedTable: string; nextCol: string }[] = [];
  for (const candidate of candidates) {
    const trimmed = candidate.trim();
    const dotIndices = collectUnquotedDotIndices(trimmed);
    for (let j = dotIndices.length - 1; j >= 0; j--) {
      const idx = dotIndices[j];
      if (idx === undefined || idx <= 0 || idx >= trimmed.length - 1) continue;
      const splitTable = trimmed.slice(0, idx).trim();
      const nextCol = trimmed.slice(idx + 1).trim();
      if (
        splitTable === "" ||
        nextCol === "" ||
        /^(?:""|''|``|\[\])$/.test(splitTable) ||
        /^(?:""|''|``|\[\])$/.test(nextCol) ||
        !isDottedCandidateInCatalog(splitTable, catalog, cleanSchema)
      ) {
        continue;
      }
      steps.push({
        qualifiedTable: foldCandidateWithSchema(splitTable, cleanSchema),
        nextCol,
      });
    }
  }

  interface DottedStepAcc {
    firstTableMatch: { table: string; column: string } | null;
    exactMatch: { table: string; column: string } | null;
  }

  const resolved = await steps.reduce<Promise<DottedStepAcc>>(
    async (accPromise, step) => {
      const state = await accPromise;
      if (state.exactMatch !== null) return state;
      try {
        await validateTableExists(adapter, step.qualifiedTable, false);
        const firstTableMatch = state.firstTableMatch ?? {
          table: step.qualifiedTable,
          column: step.nextCol,
        };
        try {
          await colValidator(adapter, step.qualifiedTable, step.nextCol);
          return {
            firstTableMatch,
            exactMatch: { table: step.qualifiedTable, column: step.nextCol },
          };
        } catch {
          return { firstTableMatch, exactMatch: null };
        }
      } catch {
        return state;
      }
    },
    Promise.resolve({ firstTableMatch: null, exactMatch: null }),
  );

  return resolved.exactMatch ?? resolved.firstTableMatch;
}

export async function validateDirectSchema(
  adapter: SqliteAdapter,
  schema: string | undefined,
): Promise<string | undefined> {
  if (schema === undefined) {
    return undefined;
  }
  const cleanSchema = validateAdminSchemaIdentifier(schema);
  const dbNames = await getAttachedDatabaseNames(adapter);
  if (!dbNames.some((n) => n.toLowerCase() === cleanSchema.toLowerCase())) {
    throw new ResourceNotFoundError(
      `Database/schema '${cleanSchema}' not found`,
      "DATABASE_NOT_FOUND",
      {
        resourceType: "schema",
        resourceName: cleanSchema,
        suggestion: `Available schemas: ${dbNames.join(", ")}`,
      },
    );
  }
  return cleanSchema;
}

/**
 * Direct MCP target resolution for single-column text tools without swapped-schema
 * or dropped-parameter Code Mode heuristics.
 */
export async function resolveDirectSingleColumnTarget(
  adapter: SqliteAdapter,
  rawParams: unknown,
  input: { schema?: string | undefined; table: string; column: string },
  extractDottedContext: (raw: unknown) => {
    hasTable: boolean;
    schemaHint: string | undefined;
    dottedCol: string | undefined;
  } = extractDirectRegexDottedContext,
  allowImplicitRowid = true,
): Promise<ResolvedRegexTarget> {
  const colValidator = allowImplicitRowid
    ? validateColumnExists
    : baseValidateColumnExists;
  const cleanSchema = await validateDirectSchema(adapter, input.schema);
  const dottedCtx = extractDottedContext(rawParams);
  if (!dottedCtx.hasTable && dottedCtx.dottedCol !== undefined) {
    const resolvedDotted = await resolveDirectDottedColumn(
      adapter,
      dottedCtx.dottedCol,
      cleanSchema,
      allowImplicitRowid,
    );
    if (resolvedDotted !== null) {
      const tableCheck = await validateTableExists(
        adapter,
        resolvedDotted.table,
        false,
      );
      const resolvedCol = await colValidator(
        adapter,
        resolvedDotted.table,
        resolvedDotted.column,
      );
      return {
        table: resolvedDotted.table,
        column: resolvedDotted.column,
        tableCheck,
        resolvedCol,
      };
    }
  }

  const tableCheck = await validateTableExists(adapter, input.table, false);
  const resolvedCol = await colValidator(adapter, input.table, input.column);
  return {
    table: input.table,
    column: input.column,
    tableCheck,
    resolvedCol,
  };
}

/**
 * Validate schema/table/column targets for single-column text tools
 * (`sqlite_regex_extract`, `sqlite_regex_match`, `sqlite_text_split`),
 * gating swapped schema fallback to Code Mode only.
 */
export async function resolveRegexTarget(
  adapter: SqliteAdapter,
  rawParams: unknown,
  input: { schema?: string | undefined; table: string; column: string },
  isCodeMode: boolean,
): Promise<ResolvedRegexTarget> {
  if (isCodeMode) {
    const tableCheck = await resolveTextTableTarget(adapter, input);
    const resolvedCol = await validateColumnExists(
      adapter,
      input.table,
      input.column,
    );
    return {
      table: input.table,
      column: input.column,
      tableCheck,
      resolvedCol,
    };
  }

  return resolveDirectSingleColumnTarget(adapter, rawParams, input);
}

/**
 * Direct MCP target resolution for `sqlite_text_concat` without swapped-schema
 * or dropped-column Code Mode heuristics.
 */
export async function resolveDirectConcatTarget(
  adapter: SqliteAdapter,
  rawParams: unknown,
  input: { schema?: string | undefined; table: string; columns: string[] },
): Promise<ResolvedConcatTarget> {
  const cleanSchema = await validateDirectSchema(adapter, input.schema);
  const dottedCtx = extractDirectConcatDottedContext(rawParams);
  if (!dottedCtx.hasTable && dottedCtx.firstDottedCol !== undefined) {
    const resolvedDotted = await resolveDirectDottedColumn(
      adapter,
      dottedCtx.firstDottedCol,
      cleanSchema,
    );
    if (resolvedDotted !== null) {
      const tableCheck = await validateTableExists(
        adapter,
        resolvedDotted.table,
        false,
      );
      const effectiveColumns = [
        resolvedDotted.column,
        ...input.columns.slice(1),
      ];
      const resolvedCols = await validateColumnsExist(
        adapter,
        resolvedDotted.table,
        effectiveColumns,
      );
      return {
        table: resolvedDotted.table,
        columns: effectiveColumns,
        tableCheck,
        resolvedCols,
      };
    }
  }

  const tableCheck = await validateTableExists(adapter, input.table, false);
  const resolvedCols = await validateColumnsExist(
    adapter,
    input.table,
    input.columns,
  );
  return {
    table: input.table,
    columns: input.columns,
    tableCheck,
    resolvedCols,
  };
}
