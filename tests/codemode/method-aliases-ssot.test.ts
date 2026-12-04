/**
 * Code Mode Method Aliases SSoT Tests
 *
 * Ensures every alias in METHOD_ALIASES maps to an existing canonical method
 * in the same tool group, does not shadow any canonical method name, and binds
 * cleanly onto the live sqlite.* API object.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { SqliteAdapter } from "../../src/adapters/sqlite/sqlite-adapter.js";
import { createSqliteApi, toolNameToMethodName } from "../../src/codemode/api.js";
import { METHOD_ALIASES } from "../../src/codemode/api-constants.js";
import { TOOL_GROUPS } from "../../src/filtering/tool-constants.js";
import type { ToolGroup } from "../../src/types/index.js";

describe("Code Mode METHOD_ALIASES Single Source of Truth", () => {
  it("should resolve every alias in METHOD_ALIASES to a canonical tool in the same group without shadowing", () => {
    for (const [group, aliasMap] of Object.entries(METHOD_ALIASES)) {
      const groupTools = TOOL_GROUPS[group as ToolGroup];
      expect(groupTools, `Unknown group '${group}' in METHOD_ALIASES`).toBeDefined();

      const canonicalMethods = new Set(
        groupTools.map((toolName) => toolNameToMethodName(toolName, group)),
      );

      for (const [alias, canonicalTarget] of Object.entries(aliasMap)) {
        expect(
          canonicalMethods.has(canonicalTarget),
          `Alias ${group}.${alias} -> '${canonicalTarget}' does not match any canonical method in group '${group}'`,
        ).toBe(true);
        expect(
          canonicalMethods.has(alias),
          `Alias ${group}.${alias} shadows canonical method name in group '${group}'`,
        ).toBe(false);
        expect(alias).not.toBe(canonicalTarget);
      }
    }
  });

  describe("runtime sqlite.* API binding parity", () => {
    let adapter: SqliteAdapter;

    beforeEach(async () => {
      adapter = new SqliteAdapter();
      await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    });

    afterEach(async () => {
      if (adapter.isConnected()) {
        await adapter.disconnect();
      }
    });

    it("should bind every WASM-supported alias as a callable method alongside its canonical target", () => {
      const api = createSqliteApi(adapter.getToolDefinitions());
      const registeredByGroup = new Map<string, Set<string>>();

      for (const tool of adapter.getToolDefinitions()) {
        const canonical = toolNameToMethodName(tool.name, tool.group);
        let set = registeredByGroup.get(tool.group);
        if (!set) {
          set = new Set<string>();
          registeredByGroup.set(tool.group, set);
        }
        set.add(canonical);
      }

      const apiRecord = api as unknown as Record<
        string,
        Record<string, unknown> | undefined
      >;

      for (const [group, aliasMap] of Object.entries(METHOD_ALIASES)) {
        const groupCanonical = registeredByGroup.get(group);
        if (!groupCanonical) continue;

        const groupApi = apiRecord[group];
        expect(groupApi, `Missing sqlite.${group} namespace`).toBeDefined();

        for (const [alias, target] of Object.entries(aliasMap)) {
          if (!groupCanonical.has(target)) continue;
          expect(
            typeof groupApi?.[target],
            `Missing canonical method sqlite.${group}.${target}`,
          ).toBe("function");
          expect(
            typeof groupApi?.[alias],
            `Missing alias method sqlite.${group}.${alias}`,
          ).toBe("function");
        }
      }
    });
  });
});
