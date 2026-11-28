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
} from "../../utils/resource-annotations.js";
import { ProtocolError } from "@modelcontextprotocol/server";
import yaml from "yaml";
import { DbMcpError, ErrorCategory } from "../../utils/errors/index.js";
import {
  isSpatialiteSystemTable,
  isSpatialiteSystemView,
  isSpatialiteSystemIndex,
} from "./tools/schema/tables.js";
import { collectShadowTablesInSchema } from "./tools/schema/system-filters.js";
import { rowString } from "../../utils/row-accessors.js";
import { getPragmaValue } from "./tools/admin/pragma-validation.js";
import { sanitizePromptInjection } from "../../utils/index.js";
import { sanitizeErrorMessage } from "../../utils/errors/format.js";
import { redactString } from "../../utils/redaction.js";

function isVisibleUserObject(
  name: string,
  shadowTables: ReadonlySet<string>,
): boolean {
  return (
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

      const yamlText = yaml.stringify(schema);
      return yaml.stringify({
        ...schema,
        _meta: { tokenEstimate: Math.ceil(yamlText.length / 3) },
      });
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

      const yamlText = yaml.stringify(tables);
      return yaml.stringify({
        tables,
        _meta: { tokenEstimate: Math.ceil(yamlText.length / 3) },
      });
    },
  };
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
      try {
        const tableInfo = await adapter.describeTable(tableName);
        const yamlText = yaml.stringify(tableInfo);
        return yaml.stringify({
          ...tableInfo,
          _meta: { tokenEstimate: Math.ceil(yamlText.length / 3) },
        });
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

      const yamlText = yaml.stringify(allIndexes);
      return yaml.stringify({
        ...allIndexes,
        _meta: { tokenEstimate: Math.ceil(yamlText.length / 3) },
      });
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
        (row) =>
          !isSpatialiteSystemTable(rowString(row, "name")) &&
          !isSpatialiteSystemView(rowString(row, "name")) &&
          !rowString(row, "name").startsWith("_mcp_"),
      );

      const yamlText = yaml.stringify(views);
      return yaml.stringify({
        views,
        _meta: { tokenEstimate: Math.ceil(yamlText.length / 3) },
      });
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
      const yamlText = yaml.stringify(safeHealth);
      return yaml.stringify({
        ...safeHealth,
        _meta: { tokenEstimate: Math.ceil(yamlText.length / 3) },
      });
    },
  };
}

const PRAGMA_GROUPS: Record<string, readonly string[]> = {
  storage: ["page_size", "page_count", "max_page_count", "auto_vacuum"],
  performance: [
    "cache_size",
    "mmap_size",
    "temp_store",
    "journal_mode",
    "synchronous",
  ],
  safety: ["foreign_keys", "secure_delete", "locking_mode"],
  behavior: ["wal_autocheckpoint", "busy_timeout", "encoding"],
};

const PRAGMA_DESCRIPTIONS: Record<string, string> = {
  page_size: "Database page size in bytes",
  page_count: "Current number of pages",
  max_page_count: "Maximum allowed number of pages",
  auto_vacuum: "Auto-vacuum mode (0=none, 1=full, 2=incremental)",
  cache_size: "Suggested max number of database disk pages in memory",
  mmap_size: "Max bytes that can be memory-mapped",
  temp_store:
    "Where to store temporary tables (0=default, 1=file, 2=memory)",
  journal_mode:
    "Transaction journal mode (e.g., DELETE, TRUNCATE, PERSIST, MEMORY, WAL)",
  synchronous: "Sync disk writes (0=OFF, 1=NORMAL, 2=FULL, 3=EXTRA)",
  foreign_keys: "Foreign key constraint enforcement",
  secure_delete: "Overwrite deleted content with zeros",
  locking_mode: "Connection locking mode (NORMAL or EXCLUSIVE)",
  wal_autocheckpoint: "WAL auto-checkpoint size in pages",
  busy_timeout: "Milliseconds to wait for a lock",
  encoding: "Text encoding used by the database",
};

async function readMetaPragma(
  adapter: SqliteAdapter,
  pragma: string,
): Promise<[string, unknown]> {
  try {
    const result = await adapter.executeReadQuery(`PRAGMA ${pragma}`);
    if (pragma === "database_list") {
      return [
        pragma,
        (result.rows ?? []).map((r) => ({
          ...r,
          file:
            typeof r["file"] === "string" && r["file"].length > 0
              ? "<redacted>"
              : "",
        })),
      ];
    }
    return [pragma, result.rows?.[0] ?? null];
  } catch {
    return [pragma, null];
  }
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

      const yamlText = yaml.stringify(meta);
      return yaml.stringify({
        ...meta,
        _meta: { tokenEstimate: Math.ceil(yamlText.length / 3) },
      });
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

      const payload = {
        options,
        count: options.length,
        highlights,
      };
      const yamlText = yaml.stringify(payload);
      return yaml.stringify({
        ...payload,
        _meta: { tokenEstimate: Math.ceil(yamlText.length / 3) },
      });
    },
  };
}

async function readPragmaSetting(
  adapter: SqliteAdapter,
  category: string,
  pragma: string,
): Promise<[string, { value: unknown; category: string; description: string }]> {
  const description = PRAGMA_DESCRIPTIONS[pragma] ?? "";
  try {
    const result = await adapter.executeReadQuery(`PRAGMA ${pragma}`);
    return [
      pragma,
      {
        value: getPragmaValue(result.rows, pragma) ?? null,
        category,
        description,
      },
    ];
  } catch {
    return [pragma, { value: null, category, description }];
  }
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

      const payload = {
        settings,
        settingsCount: Object.keys(settings).length,
      };
      const yamlText = yaml.stringify(payload);
      return yaml.stringify({
        ...payload,
        _meta: { tokenEstimate: Math.ceil(yamlText.length / 3) },
      });
    },
  };
}
