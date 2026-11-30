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
  shadowTables: ReadonlySet<string>,
): SchemaInfo {
  const filteredTables = (rawSchema.tables ?? tables).filter((t) =>
    isVisibleUserObject(t.name, shadowTables),
  );
  return {
    ...rawSchema,
    tables: filteredTables,
    indexes: filterUserIndexes(rawSchema.indexes ?? [], shadowTables),
  };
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
      const [rawTables, rawSchema, shadowTables] = await Promise.all([
        adapter.listTables(),
        adapter.getSchema(),
        collectShadowTablesInSchema(adapter, "main"),
      ]);
      const tables = rawTables.filter((t) =>
        isVisibleUserObject(t.name, shadowTables),
      );
      const schema = filterUserSchema(rawSchema, rawTables, shadowTables);

      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Please analyze and explain this SQLite database schema:

Tables: ${tables.map((t: { name: string }) => t.name).join(", ")}

Full Schema:
${JSON.stringify(schema, null, 2)}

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
      const [rawTables, rawSchema, rawIndexes, shadowTables] = await Promise.all([
        adapter.listTables(),
        adapter.getSchema(),
        adapter.getAllIndexes(),
        collectShadowTablesInSchema(adapter, "main"),
      ]);
      const tables = rawTables.filter((t) =>
        isVisibleUserObject(t.name, shadowTables),
      );
      const schema = filterUserSchema(rawSchema, rawTables, shadowTables);

      // Get indexes for context
      const allIndexes = filterUserIndexes(rawIndexes, shadowTables);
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

      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Analyze this SQLite database for optimization opportunities:

Schema: ${JSON.stringify(schema, null, 2)}

Current Indexes: ${JSON.stringify(indexInfo, null, 2)}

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
  const input = raw ?? "markdown";
  let noControls = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (
      code < 0x20 ||
      code === 0x7f ||
      (code >= 0x80 && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029
    ) {
      continue;
    }
    noControls += input[i] ?? "";
  }
  const cleaned = noControls.replace(/`/g, "'").slice(0, 50).trim();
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
      const schema = filterUserSchema(
        rawSchema,
        rawSchema.tables ?? [],
        shadowTables,
      );

      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Generate comprehensive documentation for this SQLite database schema in ${format} format:

${JSON.stringify(schema, null, 2)}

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
