export const GROUP_PREFIX_MAP: Record<string, string> = {
  sysschema: "sys_",
  fulltext: "fulltext_",
  docstore: "doc_",
  transactions: "transaction_",
  shell: "sqlitesh_",
  stats: "stats_",
  vector: "vector_",
  geo: "geo_",
  admin: "",
  introspection: "",
  migration: "migration_",
  codemode: "execute_",
};

export const KEEP_PREFIX_GROUPS = new Set(["stats", "admin", "migration"]);

export function toCodeModeName(toolName: string, groupName: string): string {
  // Explicit mappings
  if (toolName === "sqlite_vector_search") return "sqlite.vector.search";
  if (toolName === "sqlite_vector_store") return "sqlite.vector.store";
  if (toolName === "sqlite_vector_batch_store") return "sqlite.vector.batchStore";
  if (toolName === "sqlite_vector_delete") return "sqlite.vector.delete";
  if (toolName === "sqlite_vector_get") return "sqlite.vector.get";
  if (toolName === "sqlite_vector_count") return "sqlite.vector.count";
  if (toolName === "sqlite_vector_stats") return "sqlite.vector.stats";
  if (toolName === "sqlite_vector_dimensions") return "sqlite.vector.dimensions";
  if (toolName === "sqlite_vector_normalize") return "sqlite.vector.normalize";
  if (toolName === "sqlite_vector_distance") return "sqlite.vector.distance";
  if (toolName === "sqlite_vector_create_table") return "sqlite.vector.createTable";

  // General transformation
  let name = toolName.replace(/^sqlite_/, "");
  const groupPrefix = GROUP_PREFIX_MAP[groupName] ?? groupName + "_";

  if (!KEEP_PREFIX_GROUPS.has(groupName) && name.startsWith(groupPrefix)) {
    name = name.substring(groupPrefix.length);
  }

  const camelName = name.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
  return `sqlite.${groupName}.${camelName}`;
}
