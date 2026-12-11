/**
 * Query-focused Prompts
 *
 * Prompts for SQL query building, debugging, and migration.
 */

import type { PromptDefinition } from "../../../types/index.js";
import type { SqliteAdapter } from "../sqlite-adapter.js";
import { fetchVisibleTableSchemaYaml } from "./schema.js";
import { sanitizePromptArg } from "./sanitize.js";

function sanitizeQueryPromptArg(value: string, singleLine = false): string {
  return sanitizePromptArg(value, { singleLine, maxLength: 2000 });
}

/**
 * Help build SQL queries
 */
export function createQueryBuilderPrompt(
  adapter?: SqliteAdapter,
): PromptDefinition {
  return {
    name: "sqlite_query_builder",
    description: "Help construct SQL queries for common operations",
    arguments: [
      {
        name: "operation",
        description:
          "The type of query (select, insert, update, delete, join, aggregate)",
        required: true,
      },
      {
        name: "tables",
        description: "Comma-separated list of tables involved",
        required: true,
      },
      {
        name: "description",
        description: "Natural language description of what you want to achieve",
        required: true,
      },
    ],
    handler: async (args: Record<string, string | undefined>) => {
      const operation = sanitizeQueryPromptArg(args["operation"] ?? "select", true);
      const rawTables = args["tables"] ?? "";
      const tables = sanitizeQueryPromptArg(rawTables, true);
      const description = sanitizeQueryPromptArg(args["description"] ?? "");

      const tableNames = rawTables
        .split(",")
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
        .slice(0, 5);
      const shadowCache = new Map<string, Promise<ReadonlySet<string>>>();
      const schemaYamls = await Promise.all(
        tableNames.map((t) =>
          fetchVisibleTableSchemaYaml(adapter, t, shadowCache),
        ),
      );
      const validSchemas = schemaYamls.filter((s): s is string => s !== null);
      const schemaSection =
        validSchemas.length > 0
          ? `\n\nTable Schemas (YAML):\n\`\`\`yaml\n${validSchemas.join("\n---\n")}\n\`\`\``
          : "";

      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Help me build a SQLite ${operation} query.

Tables involved: ${tables}

What I want to do: ${description}${schemaSection}

Please provide:
1. The complete SQL query
2. Explanation of each part
3. Any potential performance considerations
4. Alternative approaches if applicable`,
            },
          },
        ],
      };
    },
  };
}

/**
 * Migration helper prompt
 */
export function createMigrationPrompt(): PromptDefinition {
  return {
    name: "sqlite_migration",
    description: "Help create database migration scripts",
    arguments: [
      {
        name: "change",
        description: "Description of the schema change needed",
        required: true,
      },
      {
        name: "reversible",
        description: "Whether the migration should be reversible (true/false)",
        required: false,
      },
    ],
    handler: (args: Record<string, string | undefined>) => {
      const change = sanitizeQueryPromptArg(args["change"] ?? "");
      const reversible =
        (args["reversible"] ?? "").trim().toLowerCase() !== "false";
      const steps = [
        "UP migration (the change)",
        ...(reversible ? ["DOWN migration (rollback)"] : []),
        "Data migration steps if needed",
        "Testing steps to verify the migration",
      ]
        .map((step, idx) => `${String(idx + 1)}. ${step}`)
        .join("\n");

      return Promise.resolve({
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Create a SQLite migration script for the following change:

${change}

Requirements:
- Reversible: ${reversible ? "Yes, include rollback" : "No rollback needed"}
- Should be safe to run on a live database
- Handle existing data appropriately

Please provide:
${steps}`,
            },
          },
        ],
      });
    },
  };
}

/**
 * Debug query prompt
 */
export function createDebugQueryPrompt(): PromptDefinition {
  return {
    name: "sqlite_debug_query",
    description: "Help debug a SQL query that is not working as expected",
    arguments: [
      {
        name: "query",
        description: "The SQL query to debug",
        required: true,
      },
      {
        name: "error",
        description: "Error message or unexpected behavior description",
        required: false,
      },
      {
        name: "expected",
        description: "What result you expected",
        required: false,
      },
    ],
    handler: (args: Record<string, string | undefined>) => {
      const query = sanitizeQueryPromptArg(args["query"] ?? "");
      const error = sanitizeQueryPromptArg(
        args["error"] ?? "No specific error - unexpected results",
      );
      const expected = sanitizeQueryPromptArg(
        args["expected"] ?? "Not specified",
      );

      return Promise.resolve({
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Help me debug this SQLite query:

\`\`\`sql
${query}
\`\`\`

Problem: ${error}

Expected result: ${expected}

Please:
1. Identify potential issues with the query
2. Explain what the query is actually doing
3. Suggest corrections
4. Provide the fixed query`,
            },
          },
        ],
      });
    },
  };
}
