import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALL_TOOL_GROUPS,
  TOOL_GROUPS,
  WASM_WINDOW_TOOLS,
} from "../../src/filtering/tool-constants.js";
import { createSqliteAdapter } from "../../src/adapters/sqlite/sqlite-adapter.js";
import { createNativeSqliteAdapter } from "../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { TEST_FILES } from "./test-manifest.ts";
import {
  ALL_TEST_DIRECTORIES,
  TEST_DIR,
  groupManifestByDirectory,
  renderCoordinatorContent,
  renderEntryMarkdown,
  validateManifestEntries,
  validateSuiteCompleteness,
  validateToolGroupsIntegrity,
  validateWasmWindowParity,
} from "./lib/generator-core.ts";

describe("Test-server SSoT & Generator Parity", () => {
  it("keeps TOOL_GROUPS and ALL_TOOL_GROUPS consistent without duplicates", () => {
    expect(validateToolGroupsIntegrity(TOOL_GROUPS, ALL_TOOL_GROUPS)).toEqual([]);
  });

  it("keeps TEST_FILES manifest valid and complete across all 5 suites", () => {
    expect(validateManifestEntries(TEST_FILES, TOOL_GROUPS)).toEqual([]);
    expect(validateSuiteCompleteness(TEST_FILES, TOOL_GROUPS)).toEqual([]);
  });

  it("maintains WASM_WINDOW_TOOLS parity with TOOL_GROUPS.stats", () => {
    expect(validateWasmWindowParity(TOOL_GROUPS.stats)).toEqual([]);
  });

  it("matches live Native (178) and WASM (158) adapter tool definitions against TOOL_GROUPS", () => {
    const nativeAdapter = createNativeSqliteAdapter();
    const wasmAdapter = createSqliteAdapter();
    const nativeNames = new Set(nativeAdapter.getToolDefinitions().map((t) => t.name));
    const wasmNames = new Set(wasmAdapter.getToolDefinitions().map((t) => t.name));
    const expectedNative = new Set(
      Object.values(TOOL_GROUPS)
        .flat()
        .map((t) => `sqlite_${t}`),
    );
    const wasmWindowSet = new Set<string>(WASM_WINDOW_TOOLS.map((t) => `sqlite_${t}`));

    expect(nativeNames.size).toBe(expectedNative.size);
    for (const tool of expectedNative) {
      expect(nativeNames.has(tool)).toBe(true);
    }
    for (const tool of wasmNames) {
      expect(expectedNative.has(tool) || wasmWindowSet.has(tool)).toBe(true);
    }
  });

  it("keeps generated checklists and coordinator-workflow.md in sync on disk", () => {
    const grouped = groupManifestByDirectory(TEST_FILES);

    for (const dir of ALL_TEST_DIRECTORIES) {
      const coordinatorPath = path.join(TEST_DIR, dir, "coordinator-workflow.md");
      const groupsForDir = grouped.get(dir) ?? new Map<string, string[]>();
      expect(fs.readFileSync(coordinatorPath, "utf8")).toBe(
        renderCoordinatorContent(dir, groupsForDir),
      );
    }

    for (const entry of TEST_FILES) {
      const filePath = path.join(TEST_DIR, entry.directory, entry.filename);
      expect(fs.readFileSync(filePath, "utf8")).toBe(renderEntryMarkdown(entry));
    }
  });
});
