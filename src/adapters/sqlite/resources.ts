/**
 * SQLite Resource Definitions
 *
 * MCP resources for schema introspection, data access, and metadata.
 * 9 resources total.
 */

import type { SqliteAdapter } from "./sqlite-adapter.js";
import type { ResourceDefinition } from "../../types/index.js";
import {
  HIGH_PRIORITY,
  MEDIUM_PRIORITY,
  LOW_PRIORITY,
  ASSISTANT_FOCUSED,
  formatResourceYaml,
} from "../../utils/resource-annotations.js";
import { ProtocolError } from "@modelcontextprotocol/server";
import { DbMcpError, ErrorCategory } from "../../utils/errors/index.js";
import {
  isSpatialiteSystemTable,
  isSpatialiteSystemView,
  isSpatialiteSystemIndex,
} from "./tools/schema/tables.js";
import { collectShadowTablesInSchema } from "./tools/schema/system-filters.js";
import { rowString } from "../../utils/row-accessors.js";
import {
  PRAGMA_GROUPS,
  readMetaPragma,
  readPragmaSetting,
} from "./resources-meta-helpers.js";
import {
  parseTableReference,
  sanitizePromptInjection,
} from "../../utils/index.js";
import { sanitizeErrorMessage } from "../../utils/errors/format.js";
import { redactString } from "../../utils/redaction.js";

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

/**
 * Get all resource definitions for the SQLite adapter
 */
export function getResourceDefinitions(
  adapter: SqliteAdapter,
): ResourceDefinition[] {
  const definitions = [
    createSchemaResource(adapter),
    createTablesResource(adapter),
    createTableSchemaResource(adapter),
    createIndexesResource(adapter),
    createViewsResource(adapter),
    createHealthResource(adapter),
    createMetaResource(adapter),
    createCompileOptionsResource(adapter),
    createPragmaResource(adapter),
  ];

  return definitions.map((def) => ({
    ...def,
    icons: [
      {
        src: "https://sqlite.org/images/sqlite370_banner.gif",
        mimeType: "image/gif",
      },
    ],
  }));
}

async function isBlockedTableRef(
  adapter: SqliteAdapter,
  schema: string,
  table: string,
): Promise<boolean> {
  const lowerSchema = schema.toLowerCase();
  const lowerTable = table.toLowerCase();
  if (lowerSchema === "temp" || lowerTable.startsWith("sqlite_")) {
    return true;
  }
  const shadowTables = await collectShadowTablesInSchema(adapter, schema);
  return !isVisibleUserObject(table, shadowTables);
}

/**
 * Full database schema resource
 */
function createSchemaResource(adapter: SqliteAdapter): ResourceDefinition {
  return {
    name: "sqlite_schema",
    uri: "sqlite://schema",
    description:
      "Get the full database schema including all tables, columns, and indexes",
    mimeType: "text/yaml",
    annotations: HIGH_PRIORITY,
    handler: async () => {
      const [rawSchema, shadowTables] = await Promise.all([
        adapter.getSchema(),
        collectShadowTablesInSchema(adapter, "main"),
      ]);
      const schema = {
        ...rawSchema,
        tables: (rawSchema.tables ?? []).filter((t) =>
          isVisibleUserObject(t.name, shadowTables),
        ),
        indexes: (rawSchema.indexes ?? []).filter(
          (idx) =>
            !isSpatialiteSystemIndex(idx.name) &&
            isVisibleUserObject(idx.tableName, shadowTables),
        ),
      };

      return formatResourceYaml(schema);
    },
  };
}

/**
 * List of all tables
 */
function createTablesResource(adapter: SqliteAdapter): ResourceDefinition {
  return {
    name: "sqlite_tables",
    uri: "sqlite://tables",
    description: "List all tables in the database",
    mimeType: "text/yaml",
    annotations: MEDIUM_PRIORITY,
    handler: async () => {
      const [rawTables, shadowTables] = await Promise.all([
        adapter.listTables(),
        collectShadowTablesInSchema(adapter, "main"),
      ]);
      const tables = rawTables.filter((t) =>
        isVisibleUserObject(t.name, shadowTables),
      );

      return formatResourceYaml({ tables });
    },
  };
}

async function assertVisibleTableUriTarget(
  adapter: SqliteAdapter,
  tableName: string,
): Promise<void> {
  const trimmedName = tableName.trim();
  if (
    trimmedName === "" ||
    trimmedName === "*" ||
    trimmedName === ".." ||
    trimmedName.includes("/") ||
    trimmedName.includes("\\")
  ) {
    throw new ProtocolError(
      -32002,
      `Invalid table name in URI: ${trimmedName || "(empty)"}`,
    );
  }
  const parsedRef = parseTableReference(trimmedName);
  const rawSchema = parsedRef.schema?.trim();
  const resolvedSchema =
    rawSchema !== undefined && rawSchema !== "" ? rawSchema : "main";
  const unquotedTable = parsedRef.table.trim();
  let blocked =
    unquotedTable === "" ||
    unquotedTable === "*" ||
    (await isBlockedTableRef(adapter, resolvedSchema, unquotedTable));
  if (!blocked && parsedRef.schema === undefined && unquotedTable.includes(".")) {
    const innerParsed = parseTableReference(unquotedTable);
    const innerSchema = innerParsed.schema?.trim();
    const innerTable = innerParsed.table.trim();
    if (innerSchema !== undefined && innerSchema !== "" && innerTable !== "") {
      blocked = await isBlockedTableRef(adapter, innerSchema, innerTable);
    }
  }
  if (blocked) {
    const cleanedRef = sanitizeErrorMessage(redactString(tableName));
    const injectedRef = sanitizePromptInjection(cleanedRef);
    const safeRef = typeof injectedRef === "string" ? injectedRef : cleanedRef;
    throw new ProtocolError(
      -32002,
      `Table not found or internal system table: ${safeRef}`,
    );
  }
}

/**
 * Individual table schema (template)
 */
function createTableSchemaResource(adapter: SqliteAdapter): ResourceDefinition {
  return {
    name: "sqlite_table_schema",
    uri: "sqlite://table/{tableName}/schema",
    description: "Get the schema for a specific table",
    mimeType: "text/yaml",
    annotations: MEDIUM_PRIORITY,
    handler: async (uri: string) => {
      // Extract table name from URI
      const regex = /^sqlite:\/\/table\/([^/]+)\/schema$/;
      const match = regex.exec(uri);
      if (!match?.[1]) {
        throw new ProtocolError(-32002, "Invalid table URI format");
      }
      let tableName: string;
      try {
        tableName = decodeURIComponent(match[1]);
      } catch {
        throw new ProtocolError(-32002, "Invalid table name encoding in URI");
      }
      await assertVisibleTableUriTarget(adapter, tableName);
      try {
        const tableInfo = await adapter.describeTable(tableName);
        return formatResourceYaml({ ...tableInfo });
      } catch (error) {
        const rawMsg = error instanceof Error ? error.message : String(error);
        const cleaned = sanitizeErrorMessage(redactString(rawMsg));
        const sanitized = sanitizePromptInjection(cleaned);
        const safeMsg = typeof sanitized === "string" ? sanitized : cleaned;
        const isResourceNotFound =
          (error instanceof DbMcpError &&
            (error.category === ErrorCategory.RESOURCE ||
              error.code === "TABLE_NOT_FOUND" ||
              error.code === "SQLITE_TABLE_NOT_FOUND")) ||
          /\b(?:not found|does not exist)\b/i.test(safeMsg);
        if (isResourceNotFound) {
          throw new ProtocolError(-32002, safeMsg);
        }
        throw new ProtocolError(-32603, safeMsg);
      }
    },
  };
}

/**
 * All indexes
 */
function createIndexesResource(adapter: SqliteAdapter): ResourceDefinition {
  return {
    name: "sqlite_indexes",
    uri: "sqlite://indexes",
    description: "List all indexes in the database",
    mimeType: "text/yaml",
    annotations: MEDIUM_PRIORITY,
    handler: async () => {
      // Use single cached query via SchemaManager (eliminates N+1)
      const [allRawIndexes, shadowTables] = await Promise.all([
        adapter.getAllIndexes(),
        collectShadowTablesInSchema(adapter, "main"),
      ]);

      const indexes = allRawIndexes.filter(
        (idx) =>
          !isSpatialiteSystemIndex(idx.name) &&
          isVisibleUserObject(idx.tableName, shadowTables),
      );

      // Group by table name for output format (Map prevents Object.prototype collisions)
      const grouped = new Map<string, unknown[]>();
      for (const idx of indexes) {
        const list = grouped.get(idx.tableName);
        if (list !== undefined) {
          list.push(idx);
        } else {
          grouped.set(idx.tableName, [idx]);
        }
      }
      const allIndexes = Object.fromEntries(grouped);

      return formatResourceYaml(allIndexes);
    },
  };
}

/**
 * All views
 */
function createViewsResource(adapter: SqliteAdapter): ResourceDefinition {
  return {
    name: "sqlite_views",
    uri: "sqlite://views",
    description: "List all views in the database",
    mimeType: "text/yaml",
    annotations: MEDIUM_PRIORITY,
    handler: async () => {
      const result = await adapter.executeReadQuery(
        "SELECT name, sql FROM sqlite_master WHERE type = 'view' ORDER BY name",
      );

      const views = (result.rows ?? []).filter(
        (row) => {
          const name = rowString(row, "name");
          return (
            !name.toLowerCase().startsWith("sqlite_") &&
            !isSpatialiteSystemTable(name) &&
            !isSpatialiteSystemView(name) &&
            !name.startsWith("_mcp_")
          );
        },
      );

      return formatResourceYaml({ views });
    },
  };
}

/**
 * Database health status
 */
function createHealthResource(adapter: SqliteAdapter): ResourceDefinition {
  return {
    name: "sqlite_health",
    uri: "sqlite://health",
    description: "Get database health and connection status",
    mimeType: "text/yaml",
    annotations: HIGH_PRIORITY,
    handler: async () => {
      const rawHealth = await adapter.getHealth();
      let safeHealth = rawHealth;
      if (typeof rawHealth.error === "string") {
        const cleaned = sanitizeErrorMessage(redactString(rawHealth.error));
        const sanitized = sanitizePromptInjection(cleaned);
        safeHealth = {
          ...rawHealth,
          error: typeof sanitized === "string" ? sanitized : cleaned,
        };
      }
      return formatResourceYaml({ ...safeHealth });
    },
  };
}

/**
 * Database metadata
 */
function createMetaResource(adapter: SqliteAdapter): ResourceDefinition {
  return {
    name: "sqlite_meta",
    uri: "sqlite://meta",
    description: "Get database metadata and configuration",
    mimeType: "text/yaml",
    annotations: LOW_PRIORITY,
    handler: async () => {
      const pragmas = [
        "database_list",
        "page_count",
        "page_size",
        "journal_mode",
        "synchronous",
        "foreign_keys",
        "wal_autocheckpoint",
      ];

      const entries = await Promise.all(
        pragmas.map((pragma) => readMetaPragma(adapter, pragma)),
      );
      const meta: Record<string, unknown> = {
        adapter: adapter.getInfo(),
        ...Object.fromEntries(entries),
      };

      return formatResourceYaml(meta);
    },
  };
}

/**
 * SQLite compile-time options
 */
function createCompileOptionsResource(
  adapter: SqliteAdapter,
): ResourceDefinition {
  return {
    name: "sqlite_compile_options",
    uri: "sqlite://compile_options",
    description: "SQLite compile-time build options",
    mimeType: "text/yaml",
    annotations: ASSISTANT_FOCUSED,
    handler: async () => {
      const result = await adapter.executeReadQuery("PRAGMA compile_options");

      const options = (result.rows ?? []).map((r) =>
        String(r["compile_options"]),
      );

      // Extract notable features to highlight
      const highlights = [];
      const notablePatterns = [
        "FTS5",
        "JSON1",
        "RTREE",
        "MATH_FUNCTIONS",
        "ENABLE_GEOPOLY",
        "ENABLE_STAT4",
        "THREADSAFE",
      ];

      for (const opt of options) {
        for (const pattern of notablePatterns) {
          if (opt.includes(pattern)) {
            highlights.push(opt);
          }
        }
      }

      return formatResourceYaml({
        options,
        count: options.length,
        highlights,
      });
    },
  };
}

/**
 * Curated PRAGMA configuration snapshot
 */
function createPragmaResource(adapter: SqliteAdapter): ResourceDefinition {
  return {
    name: "sqlite_pragma",
    uri: "sqlite://pragma",
    description: "Runtime PRAGMA configuration snapshot",
    mimeType: "text/yaml",
    annotations: ASSISTANT_FOCUSED,
    handler: async () => {
      const queries = Object.entries(PRAGMA_GROUPS).flatMap(
        ([category, pragmas]) =>
          pragmas.map((pragma) => readPragmaSetting(adapter, category, pragma)),
      );
      const settings = Object.fromEntries(await Promise.all(queries));

      return formatResourceYaml({
        settings,
        settingsCount: Object.keys(settings).length,
      });
    },
  };
}
