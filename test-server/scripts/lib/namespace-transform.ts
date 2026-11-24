import {
  GROUP_PREFIX_MAP,
  KEEP_PREFIX_GROUPS,
} from "../../../src/codemode/api-constants.js";

export { GROUP_PREFIX_MAP, KEEP_PREFIX_GROUPS };

export function toCodeModeName(toolName: string, groupName: string): string {
  let name = toolName.replace(/^sqlite_/, "");

  if (groupName === "stats" && name.startsWith("stats_window")) {
    name = name.substring("stats_".length);
  }

  if (!KEEP_PREFIX_GROUPS.has(groupName)) {
    const groupPrefix = GROUP_PREFIX_MAP[groupName] ?? groupName + "_";
    if (name.startsWith(groupPrefix) && groupPrefix !== "") {
      name = name.substring(groupPrefix.length);
    }
  }

  const camelName = name.replace(/_([a-z])/g, (_, letter: string) =>
    letter.toUpperCase(),
  );
  return `sqlite.${groupName}.${camelName}`;
}
