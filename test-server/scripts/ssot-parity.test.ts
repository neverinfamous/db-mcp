import { describe, expect, it } from "vitest";
import {
  ALL_TOOL_GROUPS,
  TOOL_GROUPS,
} from "../../src/filtering/tool-constants.js";
import { TEST_FILES } from "./test-manifest.ts";
import {
  ALL_TEST_DIRECTORIES,
  groupManifestByDirectory,
  validateManifestEntries,
  validateSuiteCompleteness,
  validateToolGroupsIntegrity,
  validateWasmWindowParity,
} from "./lib/generator-core.ts";
import {
  checkLiveAdapterParity,
  checkOnDiskParity,
  checkUnusedPartials,
} from "./dynamic-audit.ts";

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

  it("matches live Native (178) and WASM (158) adapter tool definitions and groups against TOOL_GROUPS", () => {
    const expectedNative = new Set(
      Object.values(TOOL_GROUPS)
        .flat()
        .map((t) => `sqlite_${t}`),
    );
    expect(checkLiveAdapterParity(expectedNative)).toEqual([]);
  });

  it("keeps generated checklists, coordinators, and partials in sync with zero orphans on disk", () => {
    const grouped = groupManifestByDirectory(TEST_FILES);

    for (const dir of ALL_TEST_DIRECTORIES) {
      const dirEntries = TEST_FILES.filter((entry) => entry.directory === dir);
      const groupsForDir = grouped.get(dir) ?? new Map<string, string[]>();
      expect(checkOnDiskParity(dir, dirEntries, groupsForDir)).toEqual([]);
    }

    expect(checkUnusedPartials()).toEqual([]);
  });
});
