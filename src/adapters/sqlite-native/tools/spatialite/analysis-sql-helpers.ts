/**
 * SpatiaLite Analysis SQL Query Builders
 *
 * Extracted from `analysis-helpers.ts` to keep modules concise (`<= 450` lines).
 */

export interface AnalysisQuerySpec {
  analysisType: string;
  srcTable: string;
  tgtTable: string;
  geomCol: string;
  tgtGeomCol: string;
  sameTable: boolean;
  excludeSelf: boolean;
  includeGeometry: boolean;
  limit: number;
}

function buildDistanceAnalysisSql(opts: {
  srcAlias: string;
  tgtAlias: string;
  srcIdAlias: string;
  tgtIdAlias: string;
  idExprA: string;
  idExprB: string;
  srcTable: string;
  tgtTable: string;
  geomCol: string;
  tgtGeomCol: string;
  sameTable: boolean;
  excludeSelf: boolean;
  includeGeometry: boolean;
  limit: number;
}): string {
  const {
    srcAlias,
    tgtAlias,
    srcIdAlias,
    tgtIdAlias,
    idExprA,
    idExprB,
    srcTable,
    tgtTable,
    geomCol,
    tgtGeomCol,
    sameTable,
    excludeSelf,
    includeGeometry,
    limit,
  } = opts;
  const notNullFilter = `${srcAlias}.${geomCol} IS NOT NULL AND ${tgtAlias}.${tgtGeomCol} IS NOT NULL`;
  const whereClause =
    sameTable && excludeSelf
      ? `WHERE ${idExprA} != ${idExprB} AND ${notNullFilter}`
      : `WHERE ${notNullFilter}`;
  if (!includeGeometry) {
    return `SELECT ${idExprA} as ${srcIdAlias}, ${idExprB} as ${tgtIdAlias},
                ST_Distance(${srcAlias}.${geomCol}, ${tgtAlias}.${tgtGeomCol}) as distance
              FROM ${srcTable} ${srcAlias}, ${tgtTable} ${tgtAlias}
              ${whereClause} AND ST_Distance(${srcAlias}.${geomCol}, ${tgtAlias}.${tgtGeomCol}) IS NOT NULL
              ORDER BY distance, ${srcIdAlias}, ${tgtIdAlias} LIMIT ${limit}`;
  }
  return `WITH top_pairs AS (
              SELECT ${idExprA} as ${srcIdAlias}, ${idExprB} as ${tgtIdAlias},
                ST_Distance(${srcAlias}.${geomCol}, ${tgtAlias}.${tgtGeomCol}) as distance,
                ${srcAlias}.${geomCol} as _src_geom,
                ${tgtAlias}.${tgtGeomCol} as _tgt_geom
              FROM ${srcTable} ${srcAlias}, ${tgtTable} ${tgtAlias}
              ${whereClause} AND ST_Distance(${srcAlias}.${geomCol}, ${tgtAlias}.${tgtGeomCol}) IS NOT NULL
              ORDER BY distance, ${srcIdAlias}, ${tgtIdAlias} LIMIT ${limit}
            )
            SELECT ${srcIdAlias}, ${tgtIdAlias}, distance,
              AsText(_src_geom) as source_geom, AsText(_tgt_geom) as target_geom
            FROM top_pairs
            ORDER BY distance, ${srcIdAlias}, ${tgtIdAlias}`;
}

function buildPointInPolygonSql(opts: {
  sId: string;
  tId: string;
  srcTable: string;
  tgtTable: string;
  geomCol: string;
  tgtGeomCol: string;
  includeGeometry: boolean;
  limit: number;
}): string {
  const { sId, tId, srcTable, tgtTable, geomCol, tgtGeomCol, includeGeometry, limit } = opts;
  const notNull = `s.${geomCol} IS NOT NULL AND t.${tgtGeomCol} IS NOT NULL`;
  if (!includeGeometry) {
    return `SELECT
              ${sId} as source_id, ${tId} as target_id
            FROM ${srcTable} s, ${tgtTable} t
            WHERE ${notNull} AND ST_Within(s.${geomCol}, t.${tgtGeomCol}) = 1
            ORDER BY source_id, target_id LIMIT ${limit}`;
  }
  return `WITH top_pairs AS (
            SELECT ${sId} as source_id, ${tId} as target_id,
              s.${geomCol} as _src_geom, t.${tgtGeomCol} as _tgt_geom
            FROM ${srcTable} s, ${tgtTable} t
            WHERE ${notNull} AND ST_Within(s.${geomCol}, t.${tgtGeomCol}) = 1
            ORDER BY source_id, target_id LIMIT ${limit}
          )
          SELECT source_id, target_id,
            AsText(_src_geom) as source_geom, AsText(_tgt_geom) as target_geom
          FROM top_pairs
          ORDER BY source_id, target_id`;
}

export function buildSpatialAnalysisQuery(
  spec: AnalysisQuerySpec,
  srcIdExprFn: (alias: string) => string,
  tgtIdExprFn: (alias: string) => string,
): string {
  const {
    analysisType,
    srcTable,
    tgtTable,
    geomCol,
    tgtGeomCol,
    sameTable,
    excludeSelf,
    includeGeometry,
    limit,
  } = spec;
  switch (analysisType) {
    case "spatial_extent":
      return `SELECT
              MbrMinX(Extent(${geomCol})) as min_x,
              MbrMinY(Extent(${geomCol})) as min_y,
              MbrMaxX(Extent(${geomCol})) as max_x,
              MbrMaxY(Extent(${geomCol})) as max_y,
              COUNT(MbrMinX(${geomCol})) as feature_count
            FROM ${srcTable}`;

    case "nearest_neighbor":
      return buildDistanceAnalysisSql({
        srcAlias: "s",
        tgtAlias: "t",
        srcIdAlias: "source_id",
        tgtIdAlias: "target_id",
        idExprA: srcIdExprFn("s"),
        idExprB: tgtIdExprFn("t"),
        srcTable,
        tgtTable,
        geomCol,
        tgtGeomCol,
        sameTable,
        excludeSelf,
        includeGeometry,
        limit,
      });

    case "point_in_polygon":
      return buildPointInPolygonSql({
        sId: srcIdExprFn("s"),
        tId: tgtIdExprFn("t"),
        srcTable,
        tgtTable,
        geomCol,
        tgtGeomCol,
        includeGeometry,
        limit,
      });

    case "distance_matrix":
      return buildDistanceAnalysisSql({
        srcAlias: "a",
        tgtAlias: "b",
        srcIdAlias: "id1",
        tgtIdAlias: "id2",
        idExprA: srcIdExprFn("a"),
        idExprB: tgtIdExprFn("b"),
        srcTable,
        tgtTable,
        geomCol,
        tgtGeomCol,
        sameTable,
        excludeSelf,
        includeGeometry,
        limit,
      });

    default:
      return "SELECT 1";
  }
}
