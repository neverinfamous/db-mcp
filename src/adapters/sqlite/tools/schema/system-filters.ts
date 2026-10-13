import { parseTableReference } from "../../../../utils/identifiers.js";
/**
 * SpatiaLite system table prefixes to exclude when filtering
 */
const SPATIALITE_SYSTEM_PREFIXES = [
  "geometry_columns",
  "spatial_ref_sys",
  "spatialite_history",
  "sql_statements_log",
  "views_geometry_columns",
  "virts_geometry_columns",
  "vector_layers",
  "data_licenses",
  "geom_cols_ref_sys",
  "ElementaryGeometries",
  "SpatialIndex",
  "KNN",
  "KNN2",
];

/**
 * SpatiaLite system index prefixes to exclude when filtering
 */
const SPATIALITE_SYSTEM_INDEX_PREFIXES = [
  "idx_spatial_ref_sys",
  "idx_srid_geocols",
  "idx_viewsjoin",
  "idx_virtssrid",
  "idx_vector_layers",
  "idx_geometry_columns",
];

/**
 * Helper to extract base identifier by stripping schema prefix and quotes
 */
function extractBaseIdentifier(name: string): string {
  return parseTableReference(name).table.toLowerCase();
}

/**
 * Check if an index name is a SpatiaLite system index
 */
export function isSpatialiteSystemIndex(name: string): boolean {
  const baseName = extractBaseIdentifier(name);
  return SPATIALITE_SYSTEM_INDEX_PREFIXES.some(
    (prefix) => baseName === prefix.toLowerCase() || baseName.startsWith(prefix.toLowerCase()),
  );
}

/**
 * Check if a table name is a SpatiaLite system table
 */
export function isSpatialiteSystemTable(name: string): boolean {
  const baseName = extractBaseIdentifier(name);
  return SPATIALITE_SYSTEM_PREFIXES.some(
    (prefix) => baseName === prefix.toLowerCase() || baseName.startsWith(`${prefix.toLowerCase()}_`),
  );
}

/**
 * SpatiaLite system views to exclude when filtering
 */
const SPATIALITE_SYSTEM_VIEWS = [
  "geom_cols_ref_sys",
  "spatial_ref_sys_all",
  "vector_layers",
  "vector_layers_auth",
  "vector_layers_field_infos",
  "vector_layers_statistics",
  "views_geometry_columns",
  "virts_geometry_columns",
];

/**
 * SpatiaLite system view prefixes to exclude when filtering
 */
const SPATIALITE_SYSTEM_VIEW_PREFIXES = [
  "v_spatial_",
];

/**
 * Check if a view name is a SpatiaLite system view
 */
export function isSpatialiteSystemView(name: string): boolean {
  const baseName = extractBaseIdentifier(name);
  return (
    SPATIALITE_SYSTEM_VIEWS.includes(baseName) ||
    SPATIALITE_SYSTEM_VIEW_PREFIXES.some((prefix) => baseName.startsWith(prefix))
  );
}

/**
 * SpatiaLite system trigger prefixes to exclude when filtering
 */
const SPATIALITE_SYSTEM_TRIGGER_PREFIXES = [
  "ggi_",
  "ggu_",
  "gid_",
  "gii_",
  "giu_",
  "tmd_",
  "tmi_",
  "tmu_",
];

/**
 * Check if a trigger name is a SpatiaLite system trigger
 */
export function isSpatialiteSystemTrigger(name: string): boolean {
  const baseName = extractBaseIdentifier(name);
  return SPATIALITE_SYSTEM_TRIGGER_PREFIXES.some((prefix) =>
    baseName.startsWith(prefix)
  );
}
