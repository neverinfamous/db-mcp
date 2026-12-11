import type { ToolGroup } from "../../types/index.js";
import {
  ALL_TOOL_GROUPS,
  TOOL_GROUPS,
  WASM_WINDOW_TOOLS,
} from "../../filtering/tool-filter.js";
import { SCOPES } from "./constants.js";
import {
  ADMIN_TOOLS,
  READ_ONLY_TOOLS,
  WRITE_TOOLS,
  ADMIN_SCOPE_GROUPS,
  READ_SCOPE_GROUPS,
  WRITE_SCOPE_GROUPS,
  TOOL_GROUP_SCOPES,
} from "./mapping.js";
import { hasReadScope, hasWriteScope, hasAdminScope } from "./validation.js";

const toolScopeMap = new Map<string, string[]>();

export function registerToolScopes(map: Map<string, string[]>): void {
  for (const [key, val] of map.entries()) {
    toolScopeMap.set(key, val);
  }
}

/**
 * Clear dynamically registered tool scopes
 */
export function clearToolScopes(): void {
  toolScopeMap.clear();
}

/**
 * Check if a scope grants access to a specific tool
 */
export function scopeGrantsToolAccess(
  scope: string,
  toolName: string,
): boolean {
  // Full scope grants access to all tools
  if (scope === "full" || scope === "admin") {
    return true;
  }

  // Use dynamic scopes if available
  if (toolScopeMap.size > 0) {
    let required = toolScopeMap.get(toolName);
    if (required === undefined) {
      const alternateName = toolName.startsWith("sqlite_")
        ? toolName.slice(7)
        : `sqlite_${toolName}`;
      required = toolScopeMap.get(alternateName);
    }

    if (required !== undefined) {
      if (required.includes(scope)) {
        return true;
      }
      // 'write' scope grants access to 'read' tools
      if (scope === "write" && required.includes("read")) {
        return true;
      }
      return false;
    }
  }

  // [INVARIANT] Static admin tools always deny read/write when not overridden dynamically
  if (ADMIN_TOOLS.has(toolName)) {
    return false;
  }

  // Fallback to static scope sets for unregistered or partial toolScopeMap entries
  if (scope === "write") {
    return WRITE_TOOLS.has(toolName) || READ_ONLY_TOOLS.has(toolName);
  }

  if (scope === "read") {
    return READ_ONLY_TOOLS.has(toolName);
  }

  return false;
}

/**
 * Check if any of the scopes grants access to a tool
 */
export function scopesGrantToolAccess(
  scopes: string[],
  toolName: string,
): boolean {
  return scopes.some((scope) => scopeGrantsToolAccess(scope, toolName));
}

/**
 * Get the required minimum scope for a tool group
 */
export function getRequiredScopeForGroup(group: ToolGroup): string {
  return TOOL_GROUP_SCOPES[group] ?? SCOPES.ADMIN;
}

/**
 * Get the required minimum scope for a tool
 */
export function getRequiredScopeForTool(toolName: string): string {
  if (toolScopeMap.size > 0) {
    let required = toolScopeMap.get(toolName);
    if (required === undefined) {
      const alternateName = toolName.startsWith("sqlite_")
        ? toolName.slice(7)
        : `sqlite_${toolName}`;
      required = toolScopeMap.get(alternateName);
    }

    if (required !== undefined) {
      if (required.includes("read")) {
        return "read";
      }
      if (required.includes("write")) {
        return "write";
      }
      if (required.includes("admin") || required.includes("full")) {
        return "admin";
      }
      // Fail-closed: unrecognized scope list requires admin scope
      return "admin";
    }
  }

  if (ADMIN_TOOLS.has(toolName)) {
    return "admin";
  }
  if (WRITE_TOOLS.has(toolName)) {
    return "write";
  }
  if (READ_ONLY_TOOLS.has(toolName)) {
    return "read";
  }
  // Fail-closed: unknown tools require admin scope
  return "admin";
}

/**
 * Get tool groups accessible with given scopes
 */
export function getAccessibleToolGroups(scopes: string[]): ToolGroup[] {
  if (scopes.includes(SCOPES.FULL) || hasAdminScope(scopes)) {
    return [...ADMIN_SCOPE_GROUPS];
  }
  if (hasWriteScope(scopes)) {
    return [...WRITE_SCOPE_GROUPS];
  }
  if (hasReadScope(scopes)) {
    return [...READ_SCOPE_GROUPS];
  }
  return [];
}

const ALL_CATALOG_TOOLS: readonly string[] = (() => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const group of ALL_TOOL_GROUPS) {
    for (const tool of TOOL_GROUPS[group] ?? []) {
      if (!seen.has(tool)) {
        seen.add(tool);
        out.push(tool);
      }
    }
    if (group === "stats") {
      for (const wasmWindowTool of WASM_WINDOW_TOOLS) {
        if (!seen.has(wasmWindowTool)) {
          seen.add(wasmWindowTool);
          out.push(wasmWindowTool);
        }
      }
    }
  }
  return out;
})();

/**
 * Get all tools accessible with given scopes
 */
export function getAccessibleTools(scopes: string[]): string[] {
  if (scopes.length === 0) return [];
  if (hasAdminScope(scopes)) return [...ALL_CATALOG_TOOLS];

  const allTools: string[] = [];
  for (const tool of ALL_CATALOG_TOOLS) {
    if (scopesGrantToolAccess(scopes, tool)) {
      allTools.push(tool);
    }
  }
  return allTools;
}
