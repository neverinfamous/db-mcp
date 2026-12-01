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
  const selfFilter =
    sameTable && excludeSelf ? `WHERE ${idExprA} != ${idExprB}` : "";
  const innerGeomCols = includeGeometry
    ? `, AsText(${srcAlias}.${geomCol}) as source_geom, AsText(${tgtAlias}.${tgtGeomCol}) as target_geom`
    : "";
  const outerGeomCols = includeGeometry ? ", source_geom, target_geom" : "";
  return `WITH distance_pairs AS MATERIALIZED (
              SELECT ${idExprA} as ${srcIdAlias}, ${idExprB} as ${tgtIdAlias},
                ST_Distance(${srcAlias}.${geomCol}, ${tgtAlias}.${tgtGeomCol}) as distance${innerGeomCols}
              FROM ${srcTable} ${srcAlias}, ${tgtTable} ${tgtAlias}
              ${selfFilter}
            )
            SELECT ${srcIdAlias}, ${tgtIdAlias}, distance${outerGeomCols}
            FROM distance_pairs
            WHERE distance IS NOT NULL
            ORDER BY distance, ${srcIdAlias}, ${tgtIdAlias} LIMIT ${limit}`;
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

    case "point_in_polygon": {
      const sId = srcIdExprFn("s");
      const tId = tgtIdExprFn("t");
      const geomCols = includeGeometry
        ? `, AsText(s.${geomCol}) as source_geom, AsText(t.${tgtGeomCol}) as target_geom`
        : "";
      return `SELECT
              ${sId} as source_id, ${tId} as target_id${geomCols}
            FROM ${srcTable} s, ${tgtTable} t
            WHERE ST_Within(s.${geomCol}, t.${tgtGeomCol}) = 1
            ORDER BY source_id, target_id LIMIT ${limit}`;
    }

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
