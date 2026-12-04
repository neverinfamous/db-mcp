/**
 * Describe Table Target Resolution Helpers
 *
 * Extracted from tables-describe.ts to keep every file well under 500 lines.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
} from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  resolveExplicitSchema,
  getDatabaseSchemas,
  databaseNotFoundError,
  dottedNameSuggestion,
  isEntirelyQuotedIdentifier,
  resolveSwappedSchemaTableInput,
} from "./system-filters.js";

export interface DescribeTableInputShape {
  table: string;
  schema?: string | undefined;
}

export async function checkTableOrViewInSchema(
  adapter: SqliteAdapter,
  schemaName: string,
  tblName: string,
): Promise<boolean> {
  const master =
    schemaName.toLowerCase() === "temp"
      ? "sqlite_temp_master"
      : schemaName.toLowerCase() === "main"
        ? "sqlite_master"
        : `${quoteSingleIdentifier(schemaName)}.sqlite_master`;
  try {
    const res = await adapter.executeReadQuery(
      `SELECT 1 FROM ${master} WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
      [tblName],
    );
    return (res.rows?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

export async function findFirstSchemaWithTableOrView(
  adapter: SqliteAdapter,
  searchOrder: readonly string[],
  tableName: string,
): Promise<string | undefined> {
  return searchOrder.reduce<Promise<string | undefined>>(
    async (accPromise, s) => {
      const found = await accPromise;
      if (found !== undefined) return found;
      return (await checkTableOrViewInSchema(adapter, s, tableName)) ? s : undefined;
    },
    Promise.resolve(undefined),
  );
}

async function resolveDescribeQuotedInnerSchema(
  adapter: SqliteAdapter,
  tableInput: string,
  rawUnquotedTable: string,
  explicitSchema: string,
  schemaArg: string,
  currentParsed: { schema?: string; table: string },
): Promise<{ schema?: string; table: string }> {
  if (
    !isEntirelyQuotedIdentifier(tableInput.trim()) ||
    (await checkTableOrViewInSchema(adapter, explicitSchema, currentParsed.table))
  ) {
    return currentParsed;
  }
  const innerParsed = parseTableReference(rawUnquotedTable);
  if (
    innerParsed.schema === undefined ||
    innerParsed.schema.trim() === "" ||
    innerParsed.table.trim() === ""
  ) {
    return currentParsed;
  }
  if (innerParsed.schema.toLowerCase() === explicitSchema.toLowerCase()) {
    return { schema: explicitSchema, table: innerParsed.table };
  }
  const schemas = await getDatabaseSchemas(adapter);
  if (schemas.some((s) => s.toLowerCase() === innerParsed.schema?.toLowerCase())) {
    throw new ValidationError(
      `Conflicting schema definitions: '${schemaArg}' vs '${innerParsed.schema}'`,
    );
  }
  return currentParsed;
}

export async function resolveDescribeWithExplicitSchema(
  adapter: SqliteAdapter,
  input: DescribeTableInputShape,
  initialParsed: { schema?: string; table: string },
  initialRawUnquoted: string,
  isCodeMode: boolean,
): Promise<{
  input: DescribeTableInputShape;
  parsed: { schema?: string; table: string };
  targetTableRef: string;
}> {
  let parsed = initialParsed;
  let rawUnquotedTable = initialRawUnquoted;
  let schemaArg: string;
  if (isCodeMode) {
    ({ input, schemaArg, parsed, rawUnquotedTable } =
      await resolveSwappedSchemaTableInput(
        adapter,
        input,
        parsed,
        rawUnquotedTable,
        (s, t) => checkTableOrViewInSchema(adapter, s, t),
      ));
  } else {
    schemaArg = input.schema ?? "";
  }

  const explicitSchema = await resolveExplicitSchema(adapter, schemaArg);
  if (parsed.schema !== undefined) {
    if (parsed.schema.toLowerCase() !== explicitSchema.toLowerCase()) {
      const literalExists = await checkTableOrViewInSchema(
        adapter,
        explicitSchema,
        rawUnquotedTable,
      );
      if (!literalExists) {
        const schemas = await getDatabaseSchemas(adapter);
        if (schemas.some((s) => s.toLowerCase() === parsed.schema?.toLowerCase())) {
          throw new ValidationError(
            `Conflicting schema definitions: '${schemaArg}' vs '${parsed.schema}'`,
          );
        }
      }
      parsed = { schema: explicitSchema, table: rawUnquotedTable };
    } else {
      const existsInSchema = await checkTableOrViewInSchema(
        adapter,
        explicitSchema,
        parsed.table,
      );
      const useRawUnquoted =
        !existsInSchema &&
        (await checkTableOrViewInSchema(adapter, explicitSchema, rawUnquotedTable));
      parsed = {
        schema: explicitSchema,
        table: useRawUnquoted ? rawUnquotedTable : parsed.table,
      };
    }
  } else {
    parsed = await resolveDescribeQuotedInnerSchema(
      adapter,
      input.table,
      rawUnquotedTable,
      explicitSchema,
      schemaArg,
      { schema: explicitSchema, table: parsed.table },
    );
  }

  return {
    input,
    parsed,
    targetTableRef: `${quoteSingleIdentifier(explicitSchema)}.${quoteSingleIdentifier(parsed.table)}`,
  };
}

export async function resolveDescribeWithoutExplicitSchema(
  adapter: SqliteAdapter,
  tableInput: string,
  initialParsed: { schema?: string; table: string },
  rawUnquotedTable: string,
): Promise<{ parsed: { schema?: string; table: string }; targetTableRef: string }> {
  let parsed = initialParsed;
  let targetTableRef = tableInput.trim();
  let schemas = ["main", "temp"];
  try {
    schemas = await getDatabaseSchemas(adapter);
  } catch {
    // Fallback to main and temp if PRAGMA database_list is unavailable
  }
  const searchOrder = [
    "temp",
    "main",
    ...schemas.filter(
      (s) => s.toLowerCase() !== "temp" && s.toLowerCase() !== "main",
    ),
  ];

  if (parsed.schema !== undefined && parsed.schema !== "") {
    const matchedSchema = schemas.find(
      (s) => s.toLowerCase() === parsed.schema?.toLowerCase(),
    );
    const existsQualified =
      matchedSchema !== undefined &&
      (await checkTableOrViewInSchema(adapter, matchedSchema, parsed.table));
    if (existsQualified) {
      parsed = { schema: matchedSchema, table: parsed.table };
      targetTableRef = `${quoteSingleIdentifier(matchedSchema)}.${quoteSingleIdentifier(parsed.table)}`;
      return { parsed, targetTableRef };
    }
    const foundLiteralSchema = await findFirstSchemaWithTableOrView(
      adapter,
      searchOrder,
      rawUnquotedTable,
    );
    if (foundLiteralSchema !== undefined) {
      parsed = { schema: foundLiteralSchema, table: rawUnquotedTable };
      targetTableRef = `${quoteSingleIdentifier(foundLiteralSchema)}.${quoteSingleIdentifier(rawUnquotedTable)}`;
    } else if (matchedSchema === undefined) {
      throw databaseNotFoundError(
        parsed.schema,
        dottedNameSuggestion(parsed.schema, parsed.table),
      );
    }
    return { parsed, targetTableRef };
  }

  if (isEntirelyQuotedIdentifier(tableInput.trim())) {
    const innerParsed = parseTableReference(rawUnquotedTable);
    if (
      innerParsed.schema !== undefined &&
      innerParsed.schema.trim() !== "" &&
      innerParsed.table.trim() !== ""
    ) {
      const literalMatch = await findFirstSchemaWithTableOrView(
        adapter,
        searchOrder,
        rawUnquotedTable,
      );
      if (literalMatch === undefined) {
        const matchedInnerSchema = schemas.find(
          (s) => s.toLowerCase() === innerParsed.schema?.toLowerCase(),
        );
        if (
          matchedInnerSchema !== undefined &&
          (await checkTableOrViewInSchema(
            adapter,
            matchedInnerSchema,
            innerParsed.table,
          ))
        ) {
          parsed = { schema: matchedInnerSchema, table: innerParsed.table };
          targetTableRef = `${quoteSingleIdentifier(matchedInnerSchema)}.${quoteSingleIdentifier(innerParsed.table)}`;
        }
      }
    }
  }
  return { parsed, targetTableRef };
}
