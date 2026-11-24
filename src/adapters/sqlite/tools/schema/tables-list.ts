/**
 * List Tables Tool
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  needsQuoting,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { rowNumber, rowString } from "../../../../utils/row-accessors.js";
import {
  ListTablesSchema,
  ListTablesValidationSchema,
  ListTablesCodeModeValidationSchema,
  ListTablesOutputSchema,
} from "../../schemas/schema.js";
import { collectVirtualAndShadowTables } from "../introspection/diagnostics/helpers.js";
import { extractVirtualTableModule } from "../virtual/helpers.js";
import {
  isSpatialiteSystemTable,
  isSpatialiteSystemView,
  resolveExplicitSchema,
  getDatabaseSchemas,
  isEntirelyQuotedIdentifier,
} from "./system-filters.js";

interface ListedTableEntry {
  name: string;
  type: "table" | "view" | "materialized_view";
  rowCount?: number | undefined;
  columns?: { name: string; type: string }[] | undefined;
}

async function resolveListTablesCodeModeSearch(
  adapter: SqliteAdapter,
  explicitSchema: string | undefined,
  effectiveSearch: string | undefined,
): Promise<{
  explicitSchema: string | undefined;
  effectiveSearch: string | undefined;
}> {
  if (explicitSchema !== undefined || effectiveSearch === undefined) {
    return { explicitSchema, effectiveSearch };
  }
  const trimmedSearch = effectiveSearch.trim();
  const entirelyQuotedSearch = isEntirelyQuotedIdentifier(trimmedSearch);
  const parsedSearch = parseTableReference(
    entirelyQuotedSearch
      ? unquoteIdentifier(trimmedSearch).trim()
      : trimmedSearch,
  );
  if (
    parsedSearch.schema !== undefined &&
    parsedSearch.schema.trim() !== "" &&
    parsedSearch.table.trim() !== ""
  ) {
    try {
      const knownSchemas = await getDatabaseSchemas(adapter);
      const matchedSchema = knownSchemas.find(
        (s) =>
          s.toLowerCase() ===
          unquoteIdentifier(parsedSearch.schema ?? "").trim().toLowerCase(),
      );
      if (matchedSchema !== undefined) {
        const mainLiteralCheck = await adapter.executeReadQuery(
          "SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE",
          [unquoteIdentifier(trimmedSearch)],
        );
        if ((mainLiteralCheck.rows?.length ?? 0) === 0) {
          return { explicitSchema: matchedSchema, effectiveSearch: parsedSearch.table };
        }
      }
    } catch {
      // ignore and treat as regular search
    }
    return { explicitSchema, effectiveSearch };
  }

  if (
    !entirelyQuotedSearch &&
    !trimmedSearch.includes("%") &&
    !trimmedSearch.includes("*")
  ) {
    try {
      const knownSchemas = await getDatabaseSchemas(adapter);
      const candidateSchema = unquoteIdentifier(trimmedSearch).trim();
      const matchedSchema = knownSchemas.find(
        (s) => s.toLowerCase() === candidateSchema.toLowerCase(),
      );
      if (matchedSchema !== undefined) {
        const mainTables = await adapter.listTables();
        const lowerTerm = candidateSchema.toLowerCase();
        if (!mainTables.some((t) => t.name.toLowerCase().includes(lowerTerm))) {
          return { explicitSchema: matchedSchema, effectiveSearch: undefined };
        }
      }
    } catch {
      // ignore
    }
  }
  return { explicitSchema, effectiveSearch };
}

async function resolveListTablesScope(
  adapter: SqliteAdapter,
  schemaInput: string | undefined,
  searchInput: string | undefined,
  isCodeMode: boolean,
): Promise<{
  explicitSchema: string | undefined;
  effectiveSearch: string | undefined;
}> {
  let explicitSchema: string | undefined;
  let effectiveSearch = searchInput;
  if (schemaInput !== undefined) {
    try {
      explicitSchema = await resolveExplicitSchema(adapter, schemaInput);
    } catch (error: unknown) {
      const rawSchemaTrimmed = unquoteIdentifier(schemaInput.trim()).trim();
      if (
        !isCodeMode ||
        (!(error instanceof ResourceNotFoundError) &&
          !(error instanceof ValidationError && rawSchemaTrimmed !== "")) ||
        effectiveSearch === undefined
      ) {
        throw error;
      }
      try {
        explicitSchema = await resolveExplicitSchema(adapter, effectiveSearch);
        effectiveSearch = schemaInput;
      } catch {
        throw error;
      }
    }
  }
  if (isCodeMode) {
    return resolveListTablesCodeModeSearch(adapter, explicitSchema, effectiveSearch);
  }
  return { explicitSchema, effectiveSearch };
}

async function loadScopedSchemaTables(
  adapter: SqliteAdapter,
  explicitSchema: string,
): Promise<ListedTableEntry[]> {
  const masterTable =
    explicitSchema.toLowerCase() === "temp"
      ? "sqlite_temp_master"
      : `${quoteSingleIdentifier(explicitSchema)}.sqlite_master`;
  const rawRes = await adapter.executeQuery(
    `SELECT name, type, sql FROM ${masterTable} WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`,
  );
  const rawRows = rawRes.rows ?? [];
  const ftsTables = new Set<string>();
  for (const r of rawRows) {
    const rName = rowString(r, "name");
    const rSql = rowString(r, "sql");
    const strippedSql = rSql.replace(
      /^(?:\s*(?:--[^\r\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/))*\s*/,
      "",
    );
    if (
      /^CREATE\s+VIRTUAL\s+TABLE\b/i.test(strippedSql) &&
      extractVirtualTableModule(rSql).toLowerCase() === "fts5"
    ) {
      ftsTables.add(rName);
    }
  }

  const nonShadowRows: { rName: string; rType: "table" | "view" }[] = [];
  for (const r of rawRows) {
    const rName = rowString(r, "name");
    const rType = r["type"] === "view" ? "view" : "table";
    const isShadow = ["_data", "_idx", "_content", "_docsize", "_config"].some(
      (suffix) =>
        rName.endsWith(suffix) && ftsTables.has(rName.slice(0, -suffix.length)),
    );
    if (!ftsTables.has(rName) && !isShadow) {
      nonShadowRows.push({ rName, rType });
    }
  }

  return Promise.all(
    nonShadowRows.map(async ({ rName, rType }) => {
      const cols: { name: string; type: string }[] = [];
      try {
        const xinfo = await adapter.executeReadQuery(
          `PRAGMA ${quoteSingleIdentifier(explicitSchema)}.table_xinfo(${quoteSingleIdentifier(rName)})`,
        );
        for (const cRow of xinfo.rows ?? []) {
          if (rowNumber(cRow, "hidden") === 1) continue;
          cols.push({
            name: rowString(cRow, "name"),
            type: rowString(cRow, "type", "UNKNOWN"),
          });
        }
      } catch {
        // ignore broken view/virtual table column lookup
      }
      return { name: rName, type: rType, columns: cols };
    }),
  );
}

function filterTablesBySearch(
  tables: ListedTableEntry[],
  effectiveSearch: string,
): ListedTableEntry[] {
  const term = effectiveSearch.toLowerCase();
  const rawUnquoted = unquoteIdentifier(effectiveSearch);
  const unquotedTerm = rawUnquoted.toLowerCase();
  if (effectiveSearch.includes("%") || effectiveSearch.includes("*")) {
    const regexStr =
      "^" +
      effectiveSearch
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/[%*]/g, "[\\s\\S]*")
        .replace(/_/g, "[\\s\\S]") +
      "$";
    const regex = new RegExp(regexStr, "i");
    const unquotedRegex =
      rawUnquoted !== effectiveSearch
        ? new RegExp(
            "^" +
              rawUnquoted
                .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
                .replace(/[%*]/g, "[\\s\\S]*")
                .replace(/_/g, "[\\s\\S]") +
              "$",
            "i",
          )
        : null;
    return tables.filter((t) => {
      const quotedName = needsQuoting(t.name) ? quoteSingleIdentifier(t.name) : t.name;
      return (
        regex.test(t.name) ||
        regex.test(quotedName) ||
        (unquotedRegex !== null &&
          (unquotedRegex.test(t.name) || unquotedRegex.test(quotedName))) ||
        t.name.toLowerCase().includes(term) ||
        quotedName.toLowerCase().includes(term)
      );
    });
  }

  const underscoreRegex = effectiveSearch.includes("_")
    ? new RegExp(
        "^" +
          effectiveSearch
            .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
            .replace(/_/g, "[\\s\\S]") +
          "$",
        "i",
      )
    : null;
  const unquotedUnderscoreRegex =
    rawUnquoted !== effectiveSearch && rawUnquoted.includes("_")
      ? new RegExp(
          "^" +
            rawUnquoted
              .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
              .replace(/_/g, "[\\s\\S]") +
            "$",
          "i",
        )
      : null;
  return tables.filter((t) => {
    const quotedName = needsQuoting(t.name) ? quoteSingleIdentifier(t.name) : t.name;
    const lowerName = t.name.toLowerCase();
    const lowerQuoted = quotedName.toLowerCase();
    return (
      lowerName.includes(term) ||
      lowerQuoted.includes(term) ||
      (unquotedTerm !== "" && lowerName.includes(unquotedTerm)) ||
      (underscoreRegex !== null &&
        (underscoreRegex.test(t.name) || underscoreRegex.test(quotedName))) ||
      (unquotedUnderscoreRegex !== null &&
        (unquotedUnderscoreRegex.test(t.name) ||
          unquotedUnderscoreRegex.test(quotedName)))
    );
  });
}

async function excludeSystemTablesFromList(
  adapter: SqliteAdapter,
  tables: ListedTableEntry[],
  explicitSchema: string | undefined,
): Promise<ListedTableEntry[]> {
  const schemaPrefix =
    explicitSchema !== undefined && explicitSchema.toLowerCase() !== "main"
      ? `${quoteSingleIdentifier(explicitSchema)}.`
      : "";
  const { shadowTables } = await collectVirtualAndShadowTables(adapter, schemaPrefix);
  return tables.filter(
    (t) =>
      !isSpatialiteSystemTable(t.name) &&
      !isSpatialiteSystemView(t.name) &&
      !t.name.startsWith("_mcp_") &&
      !shadowTables.has(t.name),
  );
}

function stripMatchedSchemaFromSearch(
  tables: ListedTableEntry[],
  explicitSchema: string,
  effectiveSearch: string,
): string {
  const trimmedEff = effectiveSearch.trim();
  const parsedSearch = parseTableReference(
    isEntirelyQuotedIdentifier(trimmedEff)
      ? unquoteIdentifier(trimmedEff).trim()
      : trimmedEff,
  );
  const searchSchemaLower = unquoteIdentifier(parsedSearch.schema ?? "")
    .trim()
    .toLowerCase();
  if (
    searchSchemaLower !== "" &&
    parsedSearch.table.trim() !== "" &&
    searchSchemaLower === explicitSchema.toLowerCase() &&
    !tables.some((t) => t.name.toLowerCase().startsWith(`${searchSchemaLower}.`))
  ) {
    return parsedSearch.table;
  }
  return effectiveSearch;
}

async function handleListTables(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input;
  try {
    // [INVARIANT] Gate Code Mode positional/container/alias/swapping heuristics
    // behind context.isCodeMode === true so direct MCP calls validate literally.
    input = isCodeMode
      ? ListTablesCodeModeValidationSchema.parse(params)
      : ListTablesValidationSchema.parse(params);
  } catch (error: unknown) {
    return { ...formatHandlerError(error), count: 0, tables: [] };
  }

  if (input.search?.includes("\x00")) {
    return {
      ...formatHandlerError(
        new ValidationError("Invalid search pattern: cannot contain null bytes"),
      ),
      count: 0,
      tables: [],
    };
  }

  let explicitSchema: string | undefined;
  let effectiveSearch: string | undefined;
  try {
    ({ explicitSchema, effectiveSearch } = await resolveListTablesScope(
      adapter,
      input.schema,
      input.search,
      isCodeMode,
    ));
  } catch (error: unknown) {
    return { ...formatHandlerError(error), count: 0, tables: [] };
  }

  let tables: ListedTableEntry[] =
    explicitSchema !== undefined && explicitSchema.toLowerCase() !== "main"
      ? await loadScopedSchemaTables(adapter, explicitSchema)
      : await adapter.listTables();

  if (input.excludeSystemTables) {
    tables = await excludeSystemTablesFromList(adapter, tables, explicitSchema);
  }

  if (isCodeMode && explicitSchema !== undefined && effectiveSearch !== undefined) {
    effectiveSearch = stripMatchedSchemaFromSearch(tables, explicitSchema, effectiveSearch);
  }

  if (effectiveSearch) {
    tables = filterTablesBySearch(tables, effectiveSearch);
  }

  const totalCount = tables.length;
  if (input.limit !== undefined || input.offset !== undefined) {
    const offset = input.offset ?? 0;
    const limit = input.limit ?? 100;
    tables = tables.slice(offset, offset + limit);
  }

  return {
    success: true,
    count: totalCount,
    tables: tables.map((t) => ({
      name: needsQuoting(t.name) ? quoteSingleIdentifier(t.name) : t.name,
      type: t.type,
      ...(t.rowCount !== undefined ? { rowCount: t.rowCount } : {}),
      columnCount: t.columns?.length ?? 0,
    })),
  };
}

/**
 * List all tables in the database
 */
export function createListTablesTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_list_tables",
    description:
      "List all tables and views in the database with their column counts.",
    group: "schema",
    inputSchema: ListTablesSchema,
    outputSchema: ListTablesOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("List Tables"),
    handler: (params: unknown, context: RequestContext) =>
      handleListTables(adapter, params, context),
  };
}
