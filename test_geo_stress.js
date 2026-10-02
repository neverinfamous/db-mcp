export async function stressTest() {
  const failures = [];
  try {
    await sqlite.geo.spatialiteLoad();

    // Setup
    await sqlite.core.writeQuery("DROP TABLE IF EXISTS test_spatial_stress_pts");
    await sqlite.core.writeQuery("DROP TABLE IF EXISTS test_spatial_stress_poly");
    await sqlite.geo.spatialiteCreateTable({ tableName: "test_spatial_stress_pts", geometryColumn: "geom", geometryType: "POINT", srid: 4326 });
    await sqlite.geo.spatialiteCreateTable({ tableName: "test_spatial_stress_poly", geometryColumn: "geom", geometryType: "POLYGON", srid: 4326 });
    
    await sqlite.geo.spatialiteImport({ tableName: "test_spatial_stress_pts", format: "wkt", data: "POINT(0 0)" });
    await sqlite.geo.spatialiteImport({ tableName: "test_spatial_stress_poly", format: "wkt", data: "POLYGON((-1 -1, -1 1, 1 1, 1 -1, -1 -1))" });

    // 1. spatialiteQuery - Happy path
    const q1 = await sqlite.geo.spatialiteQuery({ query: "SELECT ST_AsText(geom) as g FROM test_spatial_stress_pts" });
    if (!q1.success || q1.rows[0].g !== "POINT(0 0)") failures.push("q1 failed");

    // 2. spatialiteQuery - WITH syntax
    const q2 = await sqlite.geo.spatialiteQuery({ query: "WITH c AS (SELECT ST_Point(1,1) as pt) SELECT ST_AsText(pt) as g FROM c" });
    if (!q2.success || q2.rows[0].g !== "POINT(1 1)") failures.push("q2 failed");

    // 3. spatialiteQuery - EXPLAIN
    const q3 = await sqlite.geo.spatialiteQuery({ query: "EXPLAIN QUERY PLAN SELECT * FROM test_spatial_stress_pts" });
    if (!q3.success) failures.push("q3 failed");

    // 4. spatialiteQuery - Invalid buffer
    try {
      await sqlite.geo.spatialiteQuery({ query: "SELECT ST_AsText(?)", params: [new Uint8Array([1,2,3])] });
    } catch(e) { failures.push("q4 threw"); }

    // 5. spatialiteAnalyze - spatial_extent
    const a1 = await sqlite.geo.spatialiteAnalyze({ analysisType: "spatial_extent", sourceTable: "test_spatial_stress_pts" });
    if (!a1.success || a1.results[0].feature_count !== 1) failures.push("a1 failed");

    // 6. spatialiteAnalyze - point_in_polygon
    const a2 = await sqlite.geo.spatialiteAnalyze({ analysisType: "point_in_polygon", sourceTable: "test_spatial_stress_pts", targetTable: "test_spatial_stress_poly" });
    if (!a2.success || a2.rowCount !== 1) failures.push("a2 failed: " + JSON.stringify(a2));

    // 7. spatialiteAnalyze - nearest_neighbor
    const a3 = await sqlite.geo.spatialiteAnalyze({ analysisType: "nearest_neighbor", sourceTable: "test_spatial_stress_pts" });
    if (!a3.success || a3.rowCount !== 0) failures.push("a3 failed: " + JSON.stringify(a3));

    // 8. spatialiteAnalyze - distance_matrix
    const a4 = await sqlite.geo.spatialiteAnalyze({ analysisType: "distance_matrix", sourceTable: "test_spatial_stress_pts" });
    if (!a4.success || a4.rowCount !== 0) failures.push("a4 failed: " + JSON.stringify(a4));

    // 9. Error cases
    const e1 = await sqlite.geo.spatialiteQuery({ query: "INSERT INTO test_spatial_stress_pts(geom) VALUES (ST_Point(1,1))" }).catch(e => e);
    if (!e1.code || e1.code !== "DB_READ_ONLY_VIOLATION") failures.push("e1 failed");

  } catch(e) {
    failures.push("Fatal: " + String(e));
  }
  
  return failures;
}
return await stressTest();
