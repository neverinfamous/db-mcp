/**
 * SQL Query Validation Constants & Security Patterns
 */

export const UNSAFE_FUNCTIONS = new Set([
  "LOAD_EXTENSION",
  "WRITEFILE",
  "READFILE",
  "BLOBFROMFILE",
  "BLOBTOFILE",
  "IMPORTSHP",
  "EXPORTSHP",
  "EXPORTGEOJSON",
  "EXPORTGEOJSON2",
  "EXPORTKML",
  "EXPORTGML",
  "EXPORTDXF",
  "IMPORTDXF",
  "IMPORTDBF",
  "EXPORTDBF",
  "IMPORTWFS",
  "IMPORTZIPSHP",
  "IMPORTXLS",
  "EVAL",
  "XB_CREATE",
  "XB_GETPAYLOAD",
  "XB_LOADXML",
  "XB_STOREXML",
  "FTS3_TOKENIZER",
  "SQLITE_EXEC",
  "EDIT",
  "RANDOMBLOB",
  "ZEROBLOB",
]);

export const MUTATING_SPATIALITE_FUNCTIONS = [
  "DropTable",
  "DropGeoTable",
  "CloneTable",
  "CreateClonedTable",
  "ElementaryGeometries",
  "AddGeometryColumn",
  "AddFDOGeometryColumn",
  "AddTemporaryGeometryColumn",
  "DiscardGeometryColumn",
  "DiscardFDOGeometryColumn",
  "RecoverGeometryColumn",
  "RecoverFDOGeometryColumn",
  "CreateSpatialIndex",
  "CreateTemporarySpatialIndex",
  "RecoverSpatialIndex",
  "DisableSpatialIndex",
  "RebuildGeometryTriggers",
  "UpgradeGeometryTriggers",
  "InitSpatialMetaData",
  "InitSpatialMetaDataFull",
  "InitAdvancedMetaData",
  "InitFDOSpatialMetaData",
  "InsertEpsgSrid",
  "UpdateLayerStatistics",
  "InvalidateLayerStatistics",
  "UpdateMetaCatalogStatistics",
  "CreateTopology",
  "DropTopology",
  "CreateTopoTables",
  "CreateNetwork",
  "DropNetwork",
  "CreateRouting",
  "CreateRoutingNodes",
  "CreateStylingTables",
  "CreateIsoMetaDataTables",
  "CreateMetaCatalogTables",
  "CreateMbrCache",
  "CreateRasterCoveragesTable",
  "CreateVectorCoveragesTables",
  "CreateMissingSystemTables",
  "CreateMissingRasterLite2Columns",
  "RegisterVirtualGeometry",
  "DropVirtualGeometry",
  "RegisterIsoMetadata",
  "RegisterDataLicense",
  "UnregisterDataLicense",
  "SetDataLicenseUrl",
  "RemoveDuplicateRows",
] as const;

const MUTATING_SPATIALITE_PREFIX_GROUP =
  "(?:TopoGeo|TopoNet|ST_CreateTopoGeo|ST_InitTopoGeo|ST_InitTopoNet|GPKGCreate|GPKGAdd|GPKGInsert|EnableGpkg|DisableGpkg|EnableTinyPoint|DisableTinyPoint|EnablePause|DisablePause|AutoFDO|AutoGPKG|Recreate(?:IsoMetaRefs|RasterCoverages|Styling|Topo|VectorCoverages)Triggers|SE_(?:Auto)?Register|SE_Unregister|SE_Update|RL2_(?:Register|Reload|Unregister)MapConfiguration|WMS_(?:Create|Register|Unregister)|XB_(?:Create|Compress|Uncompress|Add|Set|CacheFlush))\\w*";

export const MUTATING_SPATIALITE_FN_PATTERN = new RegExp(
  `(?:\\b|["\`\\[])(${MUTATING_SPATIALITE_FUNCTIONS.join("|")}|${MUTATING_SPATIALITE_PREFIX_GROUP})["\`\\]]?\\s*\\(`,
  "i",
);

const MUTATING_SPATIALITE_FN_SET: ReadonlySet<string> = new Set(
  MUTATING_SPATIALITE_FUNCTIONS.map((f) => f.toLowerCase()),
);

const MUTATING_SPATIALITE_LOWER_PREFIXES: readonly string[] = [
  "topogeo",
  "toponet",
  "st_createtopogeo",
  "st_inittopogeo",
  "st_inittoponet",
  "gpkgcreate",
  "gpkgadd",
  "gpkginsert",
  "enablegpkg",
  "disablegpkg",
  "enabletinypoint",
  "disabletinypoint",
  "enablepause",
  "disablepause",
  "autofdo",
  "autogpkg",
  "recreateisometarefstriggers",
  "recreaterastercoveragestriggers",
  "recreatestylingtriggers",
  "recreatetopotriggers",
  "recreatevectorcoveragestriggers",
  "se_autoregister",
  "se_register",
  "se_unregister",
  "se_update",
  "rl2_registermapconfiguration",
  "rl2_reloadmapconfiguration",
  "rl2_unregistermapconfiguration",
  "wms_create",
  "wms_register",
  "wms_unregister",
  "xb_create",
  "xb_compress",
  "xb_uncompress",
  "xb_add",
  "xb_set",
  "xb_cacheflush",
];

const MUTATING_SPATIALITE_BY_PREFIX2 = (() => {
  const map = new Map<string, string[]>();
  for (const prefix of MUTATING_SPATIALITE_LOWER_PREFIXES) {
    const p2 = prefix.slice(0, 2);
    const list = map.get(p2);
    if (list !== undefined) list.push(prefix);
    else map.set(p2, [prefix]);
  }
  return map as ReadonlyMap<string, readonly string[]>;
})();

/**
 * Find the first mutating SpatiaLite function call in `strippedStringsOnly`
 * by scanning identifiers immediately preceding `(` in O(K) without evaluating
 * a ~75-branch alternation regex.
 */
export function findMutatingSpatialiteFunction(
  strippedStringsOnly: string,
): string | null {
  let cursor = 0;
  while (true) {
    const parenIdx = strippedStringsOnly.indexOf("(", cursor);
    if (parenIdx === -1) return null;
    cursor = parenIdx + 1;
    let end = parenIdx - 1;
    while (end >= 0 && strippedStringsOnly.charCodeAt(end) <= 32) {
      end--;
    }
    if (end < 0) continue;
    const closeCh = strippedStringsOnly.charCodeAt(end);
    if (closeCh === 34 || closeCh === 96 || closeCh === 93) {
      end--;
    }
    if (end < 0) continue;
    const identEnd = end + 1;
    let start = identEnd;
    while (start > 0 && isWordCharCode(strippedStringsOnly.charCodeAt(start - 1))) {
      start--;
    }
    if (start === identEnd) continue;
    const ident = strippedStringsOnly.slice(start, identEnd);
    const lower = ident.toLowerCase();
    if (MUTATING_SPATIALITE_FN_SET.has(lower)) {
      return ident;
    }
    if (lower.length < 6) continue;
    const prefixes = MUTATING_SPATIALITE_BY_PREFIX2.get(lower.slice(0, 2));
    if (prefixes?.some((prefix) => lower.startsWith(prefix))) {
      return ident;
    }
  }
}

export const UNSAFE_PREFIX_PATTERN = /\b(?:SQLPROC_|STOREDPROC_|STOREDVAR_)\w*\b/i;

export const BLOCKED_PRAGMAS = new Set([
  "writable_schema",
  "trusted_schema",
  "defensive",
  "cell_size_check",
  "temp_store_directory",
  "journal_mode",
  "synchronous",
  "page_size",
  "temp_store",
  "wal_autocheckpoint",
  "locking_mode",
  "mmap_size",
  "busy_timeout",
  "cache_size",
  "query_only",
  "ignore_check_constraints",
  "hard_heap_limit",
  "soft_heap_limit",
  "recursive_triggers",
  "key",
  "rekey",
  "hexkey",
  "hexrekey",
]);

export const UNQUOTED_SQLITE_IDENT = "[a-zA-Z0-9_$\\u0080-\\uFFFF]+";
export const QUOTED_OR_UNQUOTED_SCHEMA = `(?:(?:"(?:[^"]|"")*"|'(?:[^']|'')*'|\`(?:[^\`]|\`\`)*\`|\\[[^\\]]*\\]|${UNQUOTED_SQLITE_IDENT})\\s*\\.\\s*)`;

export const PRAGMA_MATCH_PATTERN = new RegExp(
  `\\bPRAGMA(?:\\s+|(?=["'\`[]))${QUOTED_OR_UNQUOTED_SCHEMA}?["'\`[]?(${UNQUOTED_SQLITE_IDENT})["'\`\\]]?\\s*(?:=|\\()|'(?:[^']|'')*'|"(?:[^"]|"")*"|\`(?:[^\`]|\`\`)*\`|\\[[^\\]]*\\]`,
  "gi",
);

export const MULTIPLE_STMT_PATTERN =
  /;\s*(?:INSERT|UPDATE|DELETE|DROP|CREATE|ALTER|REPLACE|UPSERT|PRAGMA|TRUNCATE|WITH|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|ATTACH|DETACH|VACUUM|ANALYZE|REINDEX|SELECT|EXPLAIN|VALUES|LIMIT)\b/i;

export const SAFE_READ_PATTERN = /^\s*(?:SELECT|EXPLAIN|PRAGMA|VALUES)\b/i;
export const WRITE_MATCH_PATTERN =
  /^\s*(INSERT|UPDATE|DELETE|REPLACE|DROP|CREATE|ALTER|VACUUM|ANALYZE|REINDEX|TRUNCATE)\b/i;
export const DDL_PATTERN =
  /^\s*(?:BEGIN\s+)?(CREATE|DROP|ALTER|VACUUM|ANALYZE|REINDEX)\b/i;
export const UNSAFE_PATTERN = new RegExp(
  `\\b(${Array.from(UNSAFE_FUNCTIONS).join("|")})\\b`,
  "i",
);

function isWordCharCode(c: number): boolean {
  return (
    (c >= 97 && c <= 122) ||
    (c >= 65 && c <= 90) ||
    (c >= 48 && c <= 57) ||
    c === 95
  );
}

/**
 * Single-pass O(N) identifier scanner checking `UNSAFE_FUNCTIONS` without
 * running a 28-branch alternation regex on every SQL query.
 */
export function findUnsafeFunctionName(sql: string): string | null {
  const len = sql.length;
  let i = 0;
  while (i < len) {
    if (!isWordCharCode(sql.charCodeAt(i))) {
      i++;
      continue;
    }
    const start = i;
    i++;
    while (i < len && isWordCharCode(sql.charCodeAt(i))) {
      i++;
    }
    const tokLen = i - start;
    if (tokLen >= 4 && tokLen <= 24) {
      const tok = sql.slice(start, i);
      if (UNSAFE_FUNCTIONS.has(tok.toUpperCase())) {
        return tok;
      }
    }
  }
  return null;
}

const SPATIALITE_DDL_EXTRA_FN_PATTERN =
  "(?:IMPORT|EXPORT)(?:SHP|DBF|DXF|GEOJSON2?|KML|GML|WFS|ZIPSHP|XLS)|(?:SQLPROC|STOREDPROC|STOREDVAR)_[A-Z0-9_]+";

export const FORBIDDEN_DDL_FUNCTION_RE = new RegExp(
  `(?:\\b|["\`\\[])(?:${Array.from(UNSAFE_FUNCTIONS).join("|")}|${SPATIALITE_DDL_EXTRA_FN_PATTERN})["\`\\]]?\\s*\\(`,
  "i",
);
