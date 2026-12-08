/**
 * db-mcp - Tool Filtering System
 *
 * Parses and applies tool filter rules from environment variables.
 * Compatible with postgres-mcp-server filtering syntax.
 *
 * Syntax:
 *   groupName     → Enable only this group (whitelist mode)
 *   shortcut      → Use a preset (starter, analytics, search, etc.)
 *   -group        → Disable all tools in a group
 *   +group        → Enable all tools in a group
 *   -tool         → Disable a specific tool
 *   +tool         → Enable a specific tool
 *
 * Mode Detection:
 *   - If first token starts with '-', start with ALL groups enabled (exclusion mode)
 *   - Otherwise, start with NO groups enabled (whitelist mode)
 *
 * Examples:
 *   "core,json"           → Whitelist: only core and json groups
 *   "starter"             → Preset: core + schema + json + codemode groups
 *   "starter,-json"       → Preset minus json group
 *   "-vector,-geo"        → Legacy: all groups except vector and geo
 */

import type {
  ToolGroup,
  MetaGroup,
  ToolFilterConfig,
  ToolDefinition,
} from "../types/index.js";

import {
  META_GROUPS,
  ALL_TOOL_GROUPS,
  TOOL_GROUPS,
  WASM_WINDOW_TOOLS,
} from "./tool-constants.js";

// Re-export for backwards compatibility
export {
  META_GROUPS,
  TOOL_GROUPS,
  ALL_TOOL_GROUPS,
  WASM_WINDOW_TOOLS,
} from "./tool-constants.js";

/**
 * Cached list of all tool names
 * Lazy-initialized since TOOL_GROUPS is immutable
 */
let cachedAllToolNames: string[] | null = null;

/**
 * Reverse lookup map: tool name -> group
 * Lazy-initialized for O(1) tool group lookups
 */
let toolToGroupMap: Map<string, ToolGroup> | null = null;

/**
 * Get all tool names from all groups (cached)
 */
export function getAllToolNames(): string[] {
  if (cachedAllToolNames) {
    return cachedAllToolNames;
  }
  cachedAllToolNames = ALL_TOOL_GROUPS.flatMap((group) => TOOL_GROUPS[group]);
  return cachedAllToolNames;
}

/**
 * Get or initialize the tool-to-group reverse lookup map
 */
function getToolToGroupMap(): Map<string, ToolGroup> {
  if (toolToGroupMap) {
    return toolToGroupMap;
  }
  toolToGroupMap = new Map<string, ToolGroup>();
  for (const group of ALL_TOOL_GROUPS) {
    for (const tool of TOOL_GROUPS[group]) {
      toolToGroupMap.set(tool, group);
    }
  }
  for (const wasmWindowTool of WASM_WINDOW_TOOLS) {
    toolToGroupMap.set(wasmWindowTool, "stats");
  }
  return toolToGroupMap;
}

/**
 * Get the group for a specific tool (O(1) lookup)
 */
export function getToolGroup(toolName: string): ToolGroup | undefined {
  return getToolToGroupMap().get(toolName);
}

/**
 * Clear all caches - useful for testing
 */
export function clearToolFilterCaches(): void {
  cachedAllToolNames = null;
  toolToGroupMap = null;
}

const TOOL_GROUP_LOOKUP: ReadonlyMap<string, ToolGroup> = new Map(
  ALL_TOOL_GROUPS.map((group) => [group, group]),
);

const META_GROUP_KEYS: Record<MetaGroup, MetaGroup> = {
  starter: "starter",
  analytics: "analytics",
  search: "search",
  spatial: "spatial",
  "dev-schema": "dev-schema",
  minimal: "minimal",
  full: "full",
};

const META_GROUP_LOOKUP: ReadonlyMap<string, MetaGroup> = new Map(
  Object.values(META_GROUP_KEYS).map((mg) => [mg, mg]),
);

/**
 * Check if a name is a valid tool group
 */
export function isToolGroup(name: string): name is ToolGroup {
  return TOOL_GROUP_LOOKUP.has(name);
}

/**
 * Check if a name is a valid meta-group
 */
export function isMetaGroup(name: string): name is MetaGroup {
  return META_GROUP_LOOKUP.has(name);
}

/**
 * Get tool groups from a meta-group
 */
export function getMetaGroupGroups(metaGroup: MetaGroup): ToolGroup[] {
  return META_GROUPS[metaGroup];
}

function applyFilterPart(
  part: string,
  rules: ToolFilterConfig["rules"],
  enabledGroups: Set<ToolGroup>,
  excludedTools: Set<string>,
  includedTools: Set<string>,
): void {
  let isInclude = true;
  let isExclude = false;
  let target = part;

  if (part.startsWith("+")) {
    isInclude = true;
    target = part.substring(1);
  } else if (part.startsWith("-")) {
    isInclude = false;
    isExclude = true;
    target = part.substring(1);
  }

  if (target === "all") {
    rules.push({
      type: isExclude ? "exclude" : "include",
      target: "all",
      isGroup: true,
    });
    if (isExclude) {
      enabledGroups.clear();
    } else {
      for (const group of ALL_TOOL_GROUPS) {
        enabledGroups.add(group);
      }
    }
    return;
  }

  const resolvedMeta = META_GROUP_LOOKUP.get(target);
  const resolvedGroup = TOOL_GROUP_LOOKUP.get(target);

  rules.push({
    type: isInclude ? "include" : "exclude",
    target,
    isGroup: resolvedGroup !== undefined || resolvedMeta !== undefined,
  });

  if (resolvedMeta !== undefined) {
    const groupsInMeta = getMetaGroupGroups(resolvedMeta);
    for (const group of groupsInMeta) {
      if (isExclude) {
        enabledGroups.delete(group);
      } else {
        enabledGroups.add(group);
      }
    }
    return;
  }

  if (resolvedGroup !== undefined) {
    if (isExclude) {
      enabledGroups.delete(resolvedGroup);
    } else {
      enabledGroups.add(resolvedGroup);
    }
    return;
  }

  if (isExclude) {
    excludedTools.add(target);
    includedTools.delete(target);
  } else {
    includedTools.add(target);
    excludedTools.delete(target);
  }
}

/**
 * Parse a tool filter string into structured rules
 *
 * @param filterString - The filter string (e.g., "starter" or "-vector,-geo")
 * @returns Parsed filter configuration with enabled groups
 */
export function parseToolFilter(
  filterString: string | undefined,
): ToolFilterConfig {
  const enabledGroups = new Set<ToolGroup>(ALL_TOOL_GROUPS);
  const excludedTools = new Set<string>();
  const includedTools = new Set<string>();

  if (!filterString || filterString.trim() === "") {
    return {
      raw: "",
      rules: [],
      enabledGroups,
      excludedTools,
      includedTools,
    };
  }

  const rules: ToolFilterConfig["rules"] = [];
  const parts = filterString
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p);

  const firstPart = parts[0];
  if (!firstPart) {
    return {
      raw: filterString,
      rules: [],
      enabledGroups,
      excludedTools,
      includedTools,
    };
  }

  if (!firstPart.startsWith("-")) {
    enabledGroups.clear();
  }

  for (const part of parts) {
    if (part) {
      applyFilterPart(
        part,
        rules,
        enabledGroups,
        excludedTools,
        includedTools,
      );
    }
  }

  return {
    raw: filterString,
    rules,
    enabledGroups,
    excludedTools,
    includedTools,
  };
}

/**
 * Check if a tool is enabled based on filter configuration
 * Uses the tool's group property for matching
 */
export function isToolEnabled(
  tool: Pick<ToolDefinition, "name" | "group">,
  config: ToolFilterConfig,
): boolean {
  if (config.excludedTools.size > 0 || config.includedTools.size > 0) {
    const baseName = tool.name.replace(
      /^(sqlite|mysql|postgres|mongodb|redis|sqlserver)_/,
      "",
    );

    // Check explicit tool exclusion
    if (
      config.excludedTools.has(tool.name) ||
      config.excludedTools.has(baseName)
    ) {
      return false;
    }

    // Check explicit tool inclusion
    if (
      config.includedTools.has(tool.name) ||
      config.includedTools.has(baseName)
    ) {
      return true;
    }
  }

  // Implicitly enable codemode tools across group filters unless excluded
  // via -codemode, -all, or a meta-group containing codemode (e.g. -starter).
  if (tool.group === "codemode") {
    let codemodeExplicitlyExcluded = false;
    for (const r of config.rules) {
      if (
        r.target === "codemode" ||
        r.target === "all" ||
        (isMetaGroup(r.target) &&
          getMetaGroupGroups(r.target).includes("codemode"))
      ) {
        codemodeExplicitlyExcluded = r.type === "exclude";
      }
    }
    if (!codemodeExplicitlyExcluded) {
      return true;
    }
  }

  // Check if tool's group is enabled
  return config.enabledGroups.has(tool.group);
}

/**
 * Filter a list of tool definitions based on filter configuration
 */
export function filterTools(
  tools: ToolDefinition[],
  config: ToolFilterConfig,
): ToolDefinition[] {
  return tools.filter((tool) => isToolEnabled(tool, config));
}

/**
 * Get the tool filter from environment variable
 */
export function getToolFilterFromEnv(): ToolFilterConfig {
  const primary = process.env["DB_MCP_TOOL_FILTER"];
  const fallback = process.env["TOOL_FILTER"];
  const filterString =
    primary !== undefined && primary.trim() !== ""
      ? primary
      : fallback !== undefined && fallback.trim() !== ""
        ? fallback
        : "";
  return parseToolFilter(filterString);
}

/**
 * Generate a summary of the current filter configuration
 */
export function getFilterSummary(config: ToolFilterConfig): string {
  const lines: string[] = [
    `Tool Filter Summary:`,
    `  Filter: ${config.raw || "(none)"}`,
    `  Enabled groups: ${config.enabledGroups.size}/${ALL_TOOL_GROUPS.length}`,
  ];

  if (config.enabledGroups.size > 0) {
    lines.push(`    Groups: ${[...config.enabledGroups].join(", ")}`);
  }

  if (config.excludedTools.size > 0) {
    lines.push(`  Excluded tools: ${[...config.excludedTools].join(", ")}`);
  }

  if (config.includedTools.size > 0) {
    lines.push(`  Included tools: ${[...config.includedTools].join(", ")}`);
  }

  if (config.rules.length > 0) {
    lines.push(`  Rules applied: ${config.rules.length}`);
    for (const rule of config.rules) {
      const prefix = rule.type === "include" ? "+" : "-";
      const type = isMetaGroup(rule.target)
        ? "meta-group"
        : rule.isGroup
          ? "group"
          : "tool";
      lines.push(`    ${prefix}${rule.target} (${type})`);
    }
  }

  return lines.join("\n");
}

/**
 * Get a list of all meta-groups with their expanded groups
 */
export function getMetaGroupInfo(): {
  metaGroup: MetaGroup;
  groups: ToolGroup[];
}[] {
  return [...META_GROUP_LOOKUP.values()].map((metaGroup) => ({
    metaGroup,
    groups: META_GROUPS[metaGroup],
  }));
}
