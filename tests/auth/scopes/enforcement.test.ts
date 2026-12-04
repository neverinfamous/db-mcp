/**
 * Scope Enforcement Unit Tests
 *
 * Tests all scope enforcement functions: tool access, database access,
 * table access, required scopes, and accessible tool/group lookups.
 *
 * Uses actual MCP tool names (both bare and sqlite_-prefixed) to match
 * the runtime registration in tool-constants.ts.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  scopeGrantsToolAccess,
  scopesGrantToolAccess,
  getRequiredScopeForGroup,
  getRequiredScopeForTool,
  getAccessibleToolGroups,
  getAccessibleTools,
  registerToolScopes,
  clearToolScopes,
} from "../../../src/auth/scopes/enforcement.js";
import {
  ADMIN_TOOLS,
  READ_ONLY_TOOLS,
  WRITE_TOOLS,
} from "../../../src/auth/scopes/mapping.js";
import { createNativeSqliteAdapter } from "../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  ALL_TOOL_GROUPS,
  TOOL_GROUPS,
  WASM_WINDOW_TOOLS,
} from "../../../src/filtering/tool-constants.js";

beforeEach(() => {
  clearToolScopes();
});

afterEach(() => {
  clearToolScopes();
});

// =============================================================================
// scopeGrantsToolAccess
// =============================================================================

describe("scopeGrantsToolAccess", () => {
  it("should grant full scope access to all tools", () => {
    expect(scopeGrantsToolAccess("full", "vacuum")).toBe(true);
    expect(scopeGrantsToolAccess("full", "sqlite_vacuum")).toBe(true);
    expect(scopeGrantsToolAccess("full", "read_query")).toBe(true);
    expect(scopeGrantsToolAccess("full", "write_query")).toBe(true);
    expect(scopeGrantsToolAccess("full", "execute_code")).toBe(true);
  });

  it("should grant admin scope access to all tools", () => {
    expect(scopeGrantsToolAccess("admin", "vacuum")).toBe(true);
    expect(scopeGrantsToolAccess("admin", "sqlite_vacuum")).toBe(true);
    expect(scopeGrantsToolAccess("admin", "read_query")).toBe(true);
    expect(scopeGrantsToolAccess("admin", "execute_code")).toBe(true);
    expect(scopeGrantsToolAccess("admin", "sqlite_execute_code")).toBe(true);
  });

  it("should grant write scope to non-admin tools", () => {
    expect(scopeGrantsToolAccess("write", "write_query")).toBe(true);
    expect(scopeGrantsToolAccess("write", "sqlite_write_query")).toBe(true);
    expect(scopeGrantsToolAccess("write", "read_query")).toBe(true);
    expect(scopeGrantsToolAccess("write", "sqlite_read_query")).toBe(true);
  });

  it("should deny write scope for admin tools (bare names)", () => {
    expect(scopeGrantsToolAccess("write", "vacuum")).toBe(false);
    expect(scopeGrantsToolAccess("write", "backup")).toBe(false);
    expect(scopeGrantsToolAccess("write", "restore")).toBe(false);
    expect(scopeGrantsToolAccess("write", "pragma_settings")).toBe(false);
    expect(scopeGrantsToolAccess("write", "create_table")).toBe(false);
  });

  it("should deny write scope for admin tools (sqlite_-prefixed names)", () => {
    expect(scopeGrantsToolAccess("write", "sqlite_vacuum")).toBe(false);
    expect(scopeGrantsToolAccess("write", "sqlite_backup")).toBe(false);
    expect(scopeGrantsToolAccess("write", "sqlite_restore")).toBe(false);
    expect(scopeGrantsToolAccess("write", "sqlite_pragma_settings")).toBe(
      false,
    );
  });

  it("should grant write scope for all codemode tools", () => {
    expect(scopeGrantsToolAccess("write", "execute_code")).toBe(true);
    expect(scopeGrantsToolAccess("write", "sqlite_execute_code")).toBe(true);
  });

  it("should grant read scope only to read-only tools", () => {
    expect(scopeGrantsToolAccess("read", "read_query")).toBe(true);
    expect(scopeGrantsToolAccess("read", "sqlite_read_query")).toBe(true);
    expect(scopeGrantsToolAccess("read", "list_tables")).toBe(true);
    expect(scopeGrantsToolAccess("read", "sqlite_list_tables")).toBe(true);
    expect(scopeGrantsToolAccess("read", "describe_table")).toBe(true);
    expect(scopeGrantsToolAccess("read", "query_plan")).toBe(true);
  });

  it("should deny read scope for write tools", () => {
    expect(scopeGrantsToolAccess("read", "write_query")).toBe(false);
    expect(scopeGrantsToolAccess("read", "sqlite_write_query")).toBe(false);
    expect(scopeGrantsToolAccess("read", "create_table")).toBe(false);
    expect(scopeGrantsToolAccess("read", "sqlite_create_table")).toBe(false);
  });

  it("should deny read scope for admin tools", () => {
    expect(scopeGrantsToolAccess("read", "vacuum")).toBe(false);
    expect(scopeGrantsToolAccess("read", "sqlite_vacuum")).toBe(false);
  });

  it("should deny db/table scopes (they don't affect tool access)", () => {
    expect(scopeGrantsToolAccess("db:mydb", "read_query")).toBe(false);
    expect(scopeGrantsToolAccess("table:mydb:users", "read_query")).toBe(false);
  });

  it("should deny write scope for unknown tools (fail-closed via admin default)", () => {
    // Unknown tools are not in any set, so getRequiredScopeForTool returns admin
    // and scopeGrantsToolAccess denies them for write scope via ADMIN_TOOLS check
    // Note: unknown tools fail-closed because they're not in READ_ONLY_TOOLS either
    expect(scopeGrantsToolAccess("read", "unknown_tool")).toBe(false);
  });
});

// =============================================================================
// scopesGrantToolAccess
// =============================================================================

describe("scopesGrantToolAccess", () => {
  it("should return true if any scope grants access", () => {
    expect(scopesGrantToolAccess(["read", "write"], "write_query")).toBe(true);
  });

  it("should return false if no scope grants access", () => {
    expect(scopesGrantToolAccess(["read"], "vacuum")).toBe(false);
    expect(scopesGrantToolAccess(["read"], "sqlite_vacuum")).toBe(false);
  });

  it("should return false for empty scopes", () => {
    expect(scopesGrantToolAccess([], "read_query")).toBe(false);
  });

  it("should check sqlite_-prefixed tool names", () => {
    expect(scopesGrantToolAccess(["write"], "sqlite_execute_code")).toBe(true);
    expect(scopesGrantToolAccess(["read"], "sqlite_vacuum")).toBe(false);
  });
});

// =============================================================================
// getRequiredScopeForGroup / getRequiredScopeForTool
// =============================================================================

describe("getRequiredScopeForGroup", () => {
  it("should return read for read-only groups", () => {
    expect(getRequiredScopeForGroup("core")).toBe("read");
    expect(getRequiredScopeForGroup("json")).toBe("read");
    expect(getRequiredScopeForGroup("stats")).toBe("read");
    expect(getRequiredScopeForGroup("introspection")).toBe("read");
  });

  it("should return write for write groups", () => {
    expect(getRequiredScopeForGroup("migration")).toBe("write");
    expect(getRequiredScopeForGroup("transactions")).toBe("write");
  });

  it("should return admin for admin groups", () => {
    expect(getRequiredScopeForGroup("admin")).toBe("admin");
  });
});

describe("getRequiredScopeForTool", () => {
  it("should return admin for admin tools (bare names)", () => {
    expect(getRequiredScopeForTool("vacuum")).toBe("admin");
    expect(getRequiredScopeForTool("backup")).toBe("admin");
    expect(getRequiredScopeForTool("pragma_settings")).toBe("admin");
    expect(getRequiredScopeForTool("create_table")).toBe("admin");
  });

  it("should return admin for admin tools (sqlite_-prefixed names)", () => {
    expect(getRequiredScopeForTool("sqlite_vacuum")).toBe("admin");
    expect(getRequiredScopeForTool("sqlite_backup")).toBe("admin");
    expect(getRequiredScopeForTool("sqlite_create_table")).toBe("admin");
  });

  it("should return write for write tools", () => {
    expect(getRequiredScopeForTool("write_query")).toBe("write");
    expect(getRequiredScopeForTool("sqlite_write_query")).toBe("write");
  });

  it("should return read for known read-only tools", () => {
    expect(getRequiredScopeForTool("read_query")).toBe("read");
    expect(getRequiredScopeForTool("sqlite_read_query")).toBe("read");
    expect(getRequiredScopeForTool("list_tables")).toBe("read");
    expect(getRequiredScopeForTool("sqlite_list_tables")).toBe("read");
  });

  it("should return admin as fail-closed default for unknown tools", () => {
    expect(getRequiredScopeForTool("unknown_tool")).toBe("admin");
  });
});

// =============================================================================
// getAccessibleToolGroups
// =============================================================================

describe("getAccessibleToolGroups", () => {
  it("should return all groups for full scope", () => {
    const groups = getAccessibleToolGroups(["full"]);
    expect(groups).toContain("core");
    expect(groups).toContain("admin");
    expect(groups).toContain("migration");
    expect(groups).toContain("codemode");
  });

  it("should return all groups for admin scope", () => {
    const groups = getAccessibleToolGroups(["admin"]);
    expect(groups).toContain("core");
    expect(groups).toContain("admin");
    expect(groups).toContain("codemode");
  });

  it("should return read+write groups for write scope", () => {
    const groups = getAccessibleToolGroups(["write"]);
    expect(groups).toContain("core");
    expect(groups).toContain("migration");
    expect(groups).toContain("codemode");
    expect(groups).not.toContain("admin");
  });

  it("should return only read groups for read scope", () => {
    const groups = getAccessibleToolGroups(["read"]);
    expect(groups).toContain("core");
    expect(groups).toContain("codemode");
    expect(groups).not.toContain("migration");
    expect(groups).not.toContain("admin");
  });

  it("should return empty array for no scopes", () => {
    expect(getAccessibleToolGroups([])).toEqual([]);
  });
});

// =============================================================================
// getAccessibleTools
// =============================================================================

describe("getAccessibleTools", () => {
  it("should return tools for full scope", () => {
    const tools = getAccessibleTools(["full"]);
    expect(tools.length).toBeGreaterThan(0);
  });

  it("should return only read-only tools for read scope", () => {
    const tools = getAccessibleTools(["read"]);
    // Should not contain admin-only tools
    expect(tools).not.toContain("vacuum");
    expect(tools).not.toContain("backup");
  });

  it("should return empty array for no scopes", () => {
    expect(getAccessibleTools([])).toEqual([]);
  });

  it("should include read-only tools in schema, migration, transactions, and dynamically scoped admin for read scope (Code Mode parity)", () => {
    const tools = getAccessibleTools(["read"]);
    expect(tools).toContain("list_tables");
    expect(tools).toContain("describe_table");
    expect(tools).toContain("get_indexes");
    expect(tools).toContain("list_views");
    expect(tools).toContain("migration_status");
    expect(tools).toContain("transaction_status");

    // Once runtime scopes are registered (as DbMcpServer does), read-scoped admin tools appear too
    registerToolScopes(new Map([["dbstat", ["read"]], ["pragma_table_info", ["read"]]]));
    const dynamicTools = getAccessibleTools(["read"]);
    expect(dynamicTools).toContain("dbstat");
    expect(dynamicTools).toContain("pragma_table_info");
  });

  it("should match scopesGrantToolAccess across all groups for read, write, admin, and full scopes", () => {
    for (const scopeSet of [["read"], ["write"], ["admin"], ["full"]]) {
      const expected = [
        ...new Set(
          ALL_TOOL_GROUPS.flatMap((group) => [
            ...(TOOL_GROUPS[group] ?? []),
            ...(group === "stats" ? WASM_WINDOW_TOOLS : []),
          ]).filter((tool) => scopesGrantToolAccess(scopeSet, tool)),
        ),
      ];
      expect(getAccessibleTools(scopeSet)).toEqual(expected);
    }
  });
});

// =============================================================================
// Cross-cutting: ADMIN_TOOLS completeness
// =============================================================================

describe("ADMIN_TOOLS coverage", () => {
  it("should block all admin group tools with write scope", () => {
    // Every tool in the admin and codemode groups should be denied
    // when the client only has write scope
    const adminGroupTools = [
      "backup",
      "analyze",
      "integrity_check",
      "optimize",
      "restore",
      "verify_backup",
      "index_stats",
      "pragma_database_list",
      "pragma_optimize",
      "pragma_settings",
      "pragma_table_info",
      "create_view",
      "drop_view",
      "dbstat",
      "vacuum",
      "list_virtual_tables",
      "virtual_table_info",
      "drop_virtual_table",
      "create_csv_table",
      "analyze_csv_schema",
      "create_rtree_table",
      "create_series_table",
      "attach_database",
      "detach_database",
      "vacuum_into",
      "dump",
      "reindex",
      "wal",
    ];

    for (const tool of adminGroupTools) {
      expect(
        scopeGrantsToolAccess("write", tool),
        `write scope should deny bare name: ${tool}`,
      ).toBe(false);
      expect(
        scopeGrantsToolAccess("write", `sqlite_${tool}`),
        `write scope should deny prefixed name: sqlite_${tool}`,
      ).toBe(false);
    }

    for (const readTool of [
      "pragma_compile_options",
      "generate_series",
      "list_views",
    ]) {
      expect(scopeGrantsToolAccess("read", readTool)).toBe(true);
      expect(scopeGrantsToolAccess("read", `sqlite_${readTool}`)).toBe(true);
      expect(scopeGrantsToolAccess("write", `sqlite_${readTool}`)).toBe(true);
    }
  });

  it("should grant execute_code with write scope (codemode group)", () => {
    expect(scopeGrantsToolAccess("write", "execute_code")).toBe(true);
    expect(scopeGrantsToolAccess("write", "sqlite_execute_code")).toBe(true);
  });
});

// =============================================================================
// Dynamic toolScopeMap isolation & partial fallback
// =============================================================================

describe("dynamic registerToolScopes isolation & partial fallback", () => {
  it("should match both bare and sqlite_-prefixed names when dynamically registered", () => {
    registerToolScopes(
      new Map([
        ["server_info", ["read"]],
        ["sqlite_create_table", ["write"]],
      ]),
    );

    expect(scopeGrantsToolAccess("read", "server_info")).toBe(true);
    expect(scopeGrantsToolAccess("read", "sqlite_server_info")).toBe(true);
    expect(scopeGrantsToolAccess("write", "server_info")).toBe(true);
    expect(scopeGrantsToolAccess("write", "create_table")).toBe(true);
    expect(scopeGrantsToolAccess("write", "sqlite_create_table")).toBe(true);
    expect(scopeGrantsToolAccess("read", "create_table")).toBe(false);
  });

  it("should fall back to static sets when toolScopeMap is only partially populated", () => {
    registerToolScopes(new Map([["server_info", ["read"]]]));

    expect(scopeGrantsToolAccess("write", "execute_code")).toBe(true);
    expect(scopeGrantsToolAccess("write", "sqlite_execute_code")).toBe(true);
    expect(scopeGrantsToolAccess("read", "query_plan")).toBe(true);
    expect(scopeGrantsToolAccess("write", "write_query")).toBe(true);
    expect(scopeGrantsToolAccess("write", "vacuum")).toBe(false);
    expect(scopeGrantsToolAccess("write", "create_table")).toBe(false);
    expect(scopeGrantsToolAccess("read", "unknown_tool")).toBe(false);
    expect(scopeGrantsToolAccess("write", "unknown_tool")).toBe(false);
  });

  it("should restore static ADMIN_TOOLS enforcement after clearToolScopes()", () => {
    registerToolScopes(new Map([["sqlite_create_table", ["write"]]]));
    expect(scopeGrantsToolAccess("write", "create_table")).toBe(true);

    clearToolScopes();
    expect(scopeGrantsToolAccess("write", "create_table")).toBe(false);
    expect(scopeGrantsToolAccess("write", "sqlite_create_table")).toBe(false);
  });

  it("getRequiredScopeForTool consults dynamic toolScopeMap first", () => {
    expect(getRequiredScopeForTool("sqlite_migration_apply")).toBe("admin");
    expect(getRequiredScopeForTool("sqlite_migration_status")).toBe("read");
    expect(getRequiredScopeForTool("server_info")).toBe("read");
    expect(getRequiredScopeForTool("server_health")).toBe("read");
    expect(getRequiredScopeForTool("list_adapters")).toBe("read");

    registerToolScopes(
      new Map([
        ["custom_read_tool", ["read"]],
        ["sqlite_custom_write_tool", ["write"]],
        ["custom_admin_tool", ["admin"]],
        ["custom_multi_scope_tool", ["read", "write"]],
      ]),
    );
    expect(getRequiredScopeForTool("custom_read_tool")).toBe("read");
    expect(getRequiredScopeForTool("sqlite_custom_read_tool")).toBe("read");
    expect(getRequiredScopeForTool("custom_write_tool")).toBe("write");
    expect(getRequiredScopeForTool("sqlite_custom_write_tool")).toBe("write");
    expect(getRequiredScopeForTool("custom_admin_tool")).toBe("admin");
    expect(getRequiredScopeForTool("custom_multi_scope_tool")).toBe("read");

    expect(getAccessibleTools(["read"])).toContain("stats_windowRank");
  });

  it("maintains fail-closed parity between live adapter tool requiredScopes and static scope sets", async () => {
    const scopeRank: Record<string, number> = { read: 0, write: 1, admin: 2, full: 3 };
    const adapter = createNativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    try {
      for (const tool of adapter.getToolDefinitions()) {
        const liveScope = tool.requiredScopes?.[0] ?? "admin";
        const staticScope = ADMIN_TOOLS.has(tool.name)
          ? "admin"
          : WRITE_TOOLS.has(tool.name)
            ? "write"
            : READ_ONLY_TOOLS.has(tool.name)
              ? "read"
              : undefined;
        expect(
          staticScope,
          `Tool ${tool.name} is unclassified in static scope sets`,
        ).toBeDefined();
        const liveRank = scopeRank[liveScope] ?? 2;
        const staticRank = scopeRank[staticScope ?? ""] ?? -1;
        expect(
          staticRank,
          `Static scope '${staticScope}' for ${tool.name} is less restrictive than live '${liveScope}'`,
        ).toBeGreaterThanOrEqual(liveRank);
        const isStaticAdminElevated =
          tool.group === "admin" ||
          tool.name === "sqlite_create_table" ||
          tool.name === "sqlite_create_index";
        if (!isStaticAdminElevated) {
          expect(
            staticRank,
            `Expected exact static/live scope parity for ${tool.name} (live=${liveScope}, static=${staticScope})`,
          ).toBe(liveRank);
        }
      }
      for (const builtIn of ["server_info", "server_health", "list_adapters"]) {
        expect(READ_ONLY_TOOLS.has(builtIn)).toBe(true);
      }
    } finally {
      await adapter.disconnect();
    }
  });
});
