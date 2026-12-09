/**
 * Schema-focused Prompts
 *
 * Prompts for database schema explanation, optimization, and documentation.
 */

import type { SqliteAdapter } from "../sqlite-adapter.js";
import type {
  IndexInfo,
  PromptDefinition,
  SchemaInfo,
  TableInfo,
} from "../../../types/index.js";
import {
  collectShadowTablesInSchema,
  isSpatialiteSystemIndex,
  isSpatialiteSystemTable,
  isSpatialiteSystemView,
} from "../tools/schema/system-filters.js";
import {
  escapeMarkdownFences,
  sanitizePromptArg,
  stripPromptControlChars,
} from "./sanitize.js";
import * as yaml from "yaml";
import { parseTableReference } from "../../../utils/index.js";

function isVisibleUserObject(
  name: string,
  shadowTables: ReadonlySet<string>,
): boolean {
  return (
    !name.toLowerCase().startsWith("sqlite_") &&
    !isSpatialiteSystemTable(name) &&
    !isSpatialiteSystemView(name) &&
    !name.startsWith("_mcp_") &&
    !shadowTables.has(name.toLowerCase())
  );
}

function filterUserIndexes(
  indexes: IndexInfo[],
  shadowTables: ReadonlySet<string>,
): IndexInfo[] {
  return indexes.filter(
    (idx) =>
      !isSpatialiteSystemIndex(idx.name) &&
      isVisibleUserObject(idx.tableName, shadowTables),
  );
}

function filterUserSchema(
  rawSchema: SchemaInfo,
  tables: TableInfo[],
  indexes: IndexInfo[],
): SchemaInfo {
  return {
    ...rawSchema,
    tables,
    indexes,
  };
}

async function isBlockedPromptTableRef(
  adapter: SqliteAdapter,
  schema: string,
  table: string,
  shadowCache?: Map<string, Promise<ReadonlySet<string>>>,
): Promise<boolean> {
  const lowerSchema = schema.toLowerCase();
  const lowerTable = table.toLowerCase();
  if (lowerSchema === "temp" || lowerTable.startsWith("sqlite_")) {
    return true;
  }
  let shadowPromise = shadowCache?.get(lowerSchema);
  if (!shadowPromise) {
    shadowPromise = collectShadowTablesInSchema(adapter, schema);
    shadowCache?.set(lowerSchema, shadowPromise);
  }
  const shadowTables = await shadowPromise;
  return !isVisibleUserObject(table, shadowTables);
}

/**
 * Fetch compact YAML schema for a single visible user table, or null if invalid/internal/not found.
 */
export async function fetchVisibleTableSchemaYaml(
  adapter: SqliteAdapter | undefined,
  rawTableName: string,
  shadowCache?: Map<string, Promise<ReadonlySet<string>>>,
): Promise<string | null> {
  if (!adapter) {
    return null;
  }
  const trimmed = rawTableName.trim();
  if (
    trimmed === "" ||
    trimmed === "*" ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\")
  ) {
    return null;
  }
  const parsedRef = parseTableReference(trimmed);
  const rawSchema = parsedRef.schema?.trim();
  const resolvedSchema =
    rawSchema !== undefined && rawSchema !== "" ? rawSchema : "main";
  const unquotedTable = parsedRef.table.trim();
  if (
    unquotedTable === "" ||
    unquotedTable === "*" ||
    (await isBlockedPromptTableRef(
      adapter,
      resolvedSchema,
      unquotedTable,
      shadowCache,
    ))
  ) {
    return null;
  }
  if (parsedRef.schema === undefined && unquotedTable.includes(".")) {
    const innerParsed = parseTableReference(unquotedTable);
    const innerSchema = innerParsed.schema?.trim();
    const innerTable = innerParsed.table.trim();
    if (
      innerSchema !== undefined &&
      innerSchema !== "" &&
      innerTable !== "" &&
      (await isBlockedPromptTableRef(
        adapter,
        innerSchema,
        innerTable,
        shadowCache,
      ))
    ) {
      return null;
    }
  }
  try {
    const tableInfo = await adapter.describeTable(trimmed);
    return escapeMarkdownFences(
      stripPromptControlChars(yaml.stringify(tableInfo).trimEnd()),
    );
  } catch {
    return null;
  }
}

/**
 * Explain the database schema
 */
export function createExplainSchemaPrompt(
  adapter: SqliteAdapter,
): PromptDefinition {
  return {
    name: "sqlite_explain_schema",
    description:
      "Explain the structure and relationships in this SQLite database",
    arguments: [],
    handler: async () => {
      const [rawSchema, shadowTables] = await Promise.all([
        adapter.getSchema(),
        collectShadowTablesInSchema(adapter, "main"),
      ]);
      const tables = rawSchema.tables.filter((t) =>
        isVisibleUserObject(t.name, shadowTables),
      );
      const indexes = filterUserIndexes(rawSchema.indexes ?? [], shadowTables);
      const schema = filterUserSchema(rawSchema, tables, indexes);

      const safeTableNames = tables
        .map((t: { name: string }) =>
          sanitizePromptArg(t.name, {
            singleLine: true,
            maxLength: 256,
            escapeAllBackticks: true,
          }),
        )
        .join(", ");
      const safeSchemaYaml = stripPromptControlChars(
        yaml.stringify(schema).trimEnd(),
      );

      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Please analyze and explain this SQLite database schema:

Tables: ${safeTableNames}

Full Schema (YAML):
${safeSchemaYaml}

Please explain:
1. What is the purpose of each table?
2. What are the relationships between tables?
3. What are the key fields and their purposes?
4. Any observations about the data model design?`,
            },
          },
        ],
      };
    },
  };
}

/**
 * Database optimization prompt
 */
export function createOptimizationPrompt(
  adapter: SqliteAdapter,
): PromptDefinition {
  return {
    name: "sqlite_optimization",
    description: "Analyze and suggest database optimizations",
    arguments: [],
    handler: async () => {
      const [rawSchema, shadowTables] = await Promise.all([
        adapter.getSchema(),
        collectShadowTablesInSchema(adapter, "main"),
      ]);
      const tables = rawSchema.tables.filter((t) =>
        isVisibleUserObject(t.name, shadowTables),
      );
      const allIndexes = filterUserIndexes(rawSchema.indexes ?? [], shadowTables);
      const schema = filterUserSchema(rawSchema, tables, allIndexes);
      const indexMap = new Map<string, unknown[]>();
      for (const table of tables) {
        indexMap.set(table.name, []);
      }
      for (const index of allIndexes) {
        const tableIndexes = indexMap.get(index.tableName);
        if (tableIndexes !== undefined) {
          tableIndexes.push(index);
        }
      }
      const indexInfo = Object.fromEntries(indexMap);

      const schemaWithoutIndexes = Object.fromEntries(
        Object.entries(schema).filter(([k]) => k !== "indexes"),
      );
      const safeSchemaYaml = stripPromptControlChars(
        yaml.stringify(schemaWithoutIndexes).trimEnd(),
      );
      const safeIndexYaml = stripPromptControlChars(
        yaml.stringify(indexInfo).trimEnd(),
      );

      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Analyze this SQLite database for optimization opportunities:

Schema (YAML):
${safeSchemaYaml}

Current Indexes (YAML):
${safeIndexYaml}

Please analyze and suggest:
1. Missing indexes that could improve query performance
2. Table design optimizations
3. Query patterns that might benefit from denormalization
4. Storage optimizations (VACUUM, etc.)
5. Any anti-patterns detected`,
            },
          },
        ],
      };
    },
  };
}

/**
 * Documentation generator prompt
 */
function sanitizeFormatArg(raw: string | undefined): string {
  const cleaned = sanitizePromptArg(raw ?? "markdown", {
    singleLine: true,
    maxLength: 50,
    escapeAllBackticks: true,
  });
  return cleaned.length > 0 ? cleaned : "markdown";
}

export function createDocumentationPrompt(
  adapter: SqliteAdapter,
): PromptDefinition {
  return {
    name: "sqlite_documentation",
    description: "Generate documentation for the database schema",
    arguments: [
      {
        name: "format",
        description: "Output format (markdown, json, html)",
        required: false,
      },
    ],
    handler: async (args: Record<string, string | undefined>) => {
      const format = sanitizeFormatArg(args["format"]);
      const [rawSchema, shadowTables] = await Promise.all([
        adapter.getSchema(),
        collectShadowTablesInSchema(adapter, "main"),
      ]);
      const tables = (rawSchema.tables ?? []).filter((t) =>
        isVisibleUserObject(t.name, shadowTables),
      );
      const indexes = filterUserIndexes(rawSchema.indexes ?? [], shadowTables);
      const schema = filterUserSchema(rawSchema, tables, indexes);

      const safeSchemaYaml = stripPromptControlChars(
        yaml.stringify(schema).trimEnd(),
      );

      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Generate comprehensive documentation for this SQLite database schema in ${format} format:

${safeSchemaYaml}

Include:
1. Overview of the database purpose
2. Entity Relationship description
3. Table-by-table documentation with column descriptions
4. Common query examples
5. Important relationships and constraints`,
            },
          },
        ],
      };
    },
  };
}
