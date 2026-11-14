export function getStatsSummaryOutliersAnomaliesConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  _groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "statsSummary" ||
    scopedKey === "stats.statsSummary" ||
    methodName === "summary" ||
    scopedKey === "stats.summary" ||
    methodName === "describe" ||
    scopedKey === "stats.describe"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "schema",
      "database",
      "db",
      "alias",
      "table",
      "tableName",
      "table_name",
      "tbl",
      ...(argKeys.length > 1 ? ["name"] : []),
      ...(result["columns"] === undefined
        ? [
            "columns",
            "column",
            "columnName",
            "col",
            "cols",
            "columnNames",
            "fields",
            "field",
            "selectColumns",
            "selectColumn",
            "returnColumns",
            "select",
          ]
        : []),
    ]);
  if (
    methodName === "statsOutliers" ||
    scopedKey === "stats.statsOutliers" ||
    methodName === "outliers" ||
    scopedKey === "stats.outliers" ||
    methodName === "outlier" ||
    scopedKey === "stats.outlier"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "where_clause",
      "schema",
      "database",
      "db",
      "alias",
      "table",
      "tableName",
      "table_name",
      "tbl",
      ...(argKeys.length > 1 ? ["name"] : []),
      "limit",
      "maxOutliers",
      "max_outliers",
      "maxResults",
      "max_results",
      "maxRows",
      "max_rows",
      ...(result["column"] === undefined
        ? [
            "column",
            "columnName",
            "column_name",
            "col",
            "field",
            "valueColumn",
            "value_column",
            "targetColumn",
            "target_column",
          ]
        : []),
      ...(result["method"] === undefined ? ["method"] : []),
      ...(result["threshold"] === undefined
        ? [
            "threshold",
            "multiplier",
            "zThreshold",
            "z_threshold",
            "iqrMultiplier",
            "iqr_multiplier",
          ]
        : []),
      ...(result["maxOutliers"] === undefined && result["limit"] === undefined
        ? ["max", "n", "top", "count"]
        : []),
    ]);
  if (
    methodName === "detectQueryAnomalies" ||
    methodName === "anomalies" ||
    methodName === "detectAnomalies" ||
    methodName === "queryAnomalies" ||
    methodName === "statsDetectAnomalies" ||
    scopedKey === "performance.detectQueryAnomalies" ||
    scopedKey === "performance.anomalies" ||
    scopedKey === "performance.detectAnomalies" ||
    scopedKey === "performance.queryAnomalies" ||
    scopedKey === "stats.statsDetectAnomalies" ||
    scopedKey === "stats.detectAnomalies"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "where_clause",
      "schema",
      "database",
      "db",
      "alias",
      "tableName",
      "table_name",
      "tbl",
      ...(argKeys.length > 1 ? ["name"] : []),
      ...(["table"].filter(
        () =>
          result["table"] === undefined ||
          argKeys.length > 1 ||
          Reflect.get(arg, "table") === result["table"],
      )),
      ...(result["column"] === undefined && result["columns"] === undefined
        ? [
            "column",
            "columnName",
            "col",
            "field",
            "columns",
            "cols",
            "columnNames",
            "fields",
            "selectColumns",
          ]
        : []),
      ...(result["threshold"] === undefined
        ? ["threshold", "zScore", "zscore", "z_score", "minZScore"]
        : []),
      ...(result["limit"] === undefined
        ? ["limit", "maxResults", "max", "topK", "maxAnomalies"]
        : []),
    ]);
  if (
    methodName === "statsRegression" ||
    scopedKey === "stats.statsRegression" ||
    methodName === "regression" ||
    scopedKey === "stats.regression" ||
    methodName === "regress" ||
    scopedKey === "stats.regress"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "where_clause",
      ...(result["degree"] === undefined
        ? [
            "degree",
            "order",
            "polynomialDegree",
            "polynomial_degree",
            "polyDegree",
            "poly_degree",
            "type",
          ]
        : []),
      ...((result["xColumn"] === undefined ||
        result["yColumn"] === undefined) &&
      result["columns"] === undefined
        ? [
            "xColumn",
            "yColumn",
            "x_column",
            "y_column",
            "xColumnName",
            "yColumnName",
            "x_column_name",
            "y_column_name",
            "x",
            "y",
            "independent",
            "dependent",
            "independent_column",
            "dependent_column",
            "column1",
            "column2",
            "column_1",
            "column_2",
            "col1",
            "col2",
            "col_1",
            "col_2",
            "columnName1",
            "columnName2",
            "field1",
            "field2",
            "columnX",
            "columnY",
            "colX",
            "colY",
            "column1Name",
            "column2Name",
            "targetColumn1",
            "targetColumn2",
            "columns",
            "cols",
          ]
        : []),
      "schema",
      "database",
      "db",
      "alias",
      "table",
      "tableName",
      "table_name",
      "tbl",
      ...(argKeys.length > 1 ? ["name"] : []),
    ]);
  return undefined;
}

export function getStatsRegressionConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  _groupName: string | undefined,
  _result: Record<string, unknown>,
  _arg: Record<string, unknown> | object,
  _argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "statsHypothesis" ||
    scopedKey === "stats.statsHypothesis" ||
    methodName === "hypothesis" ||
    scopedKey === "stats.hypothesis" ||
    methodName === "ttest" ||
    scopedKey === "stats.ttest"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "schema",
      "database",
      "db",
      "expectedMean",
      "mean",
      "mu",
      "populationMean",
      "targetMean",
      "testType",
      "test",
      "type",
      "column",
      "columnName",
      "col",
      "field",
      "column1",
      "col1",
      "field1",
      "columnName1",
      "columns",
      "cols",
      "column2",
      "col2",
      "field2",
      "columnName2",
      "groupColumn",
      "group",
      "groupBy",
      "groupByColumn",
      "groupField",
    ]);
  return undefined;
}

export function getStatsHypothesisSampleConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  _groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "statsSample" ||
    scopedKey === "stats.statsSample" ||
    methodName === "sample" ||
    scopedKey === "stats.sample"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "schema",
      "database",
      "db",
      "alias",
      "table",
      "tableName",
      "table_name",
      "tbl",
      ...(argKeys.length > 1 ? ["name"] : []),
      "sampleSize",
      "samplingMethod",
      "sampleMethod",
      "strataColumn",
      "strataCol",
      "strata",
      "stratum",
      "stratifyBy",
      "fraction",
      "percentage",
      "percent",
      "pct",
      "seed",
      "randomSeed",
      "rngSeed",
      "selectColumns",
      "returnColumns",
      "columnNames",
      "selectColumn",
      "maxResults",
      "maxRows",
      "groupBy",
      "groupByColumn",
      "groupColumn",
      "partitionBy",
      "partitionColumn",
      ...(result["sampleSize"] === undefined &&
      result["fraction"] === undefined &&
      result["percentage"] === undefined
        ? ["size", "n", "count", "limit", "sample"].filter((k) => {
            const v: unknown = Reflect.get(arg, k);
            return (
              typeof v === "number" ||
              (typeof v === "string" && /^\s*[-+]?\d+\s*$/.test(v))
            );
          })
        : []),
      ...(result["fraction"] === undefined
        ? ["ratio", "rate", "probability", "prob", "proportion"].filter((k) => {
            const v: unknown = Reflect.get(arg, k);
            return (
              typeof v === "number" ||
              (typeof v === "string" &&
                v.trim() !== "" &&
                Number.isFinite(Number(v.trim())))
            );
          })
        : []),
      ...(result["method"] === undefined ? ["method"] : []),
      ...(result["method"] === undefined
        ? ["type", "mode", "strategy", "algorithm"].filter((k) => {
            const v: unknown = Reflect.get(arg, k);
            return (
              typeof v === "string" &&
              /^(?:random|systematic|stratified|bernoulli|reservoir)(?:[_-\s]*sampling)?$/i.test(
                v
                  .trim()
                  .replace(/^["'`]+|["'`]+$/g, "")
                  .trim(),
              )
            );
          })
        : []),
      ...(result["strataColumn"] === undefined
        ? [
            "partition",
            "column",
            "col",
            "columnName",
            "field",
            "targetColumn",
          ]
        : []),
      ...(result["selectColumns"] === undefined
        ? ["columns", "select", "cols", "fields", "column", "col", "field"]
        : []),
    ]);
  return undefined;
}
