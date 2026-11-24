/**
 * db-mcp - Positional Normalization Phase Runner
 *
 * Executes all domain group positional normalizers in their exact
 * Phase 1 → Phase 9 sequence.
 */

import type {
  PositionalNormalizationState,
  PositionalNormalizerFn,
} from "../types.js";
import {
  normalizeSchemaListTablesIndexesTriggers,
  normalizeSchemaCreateIndex,
} from "../groups/schema/list-and-index.js";
import { normalizeSchemaTriggerAndAlter } from "../groups/schema/trigger-and-alter.js";
import { normalizeSchemaViewsAndCreateTable } from "../groups/schema/views-and-drops.js";
import {
  normalizeSchemaDropIndexAndTrigger,
  normalizeSchemaDescribeAndDropTable,
} from "../groups/schema/drop-index-trigger-table.js";
import {
  normalizeCoreQueries,
  normalizeCoreExistsAndDateTime,
} from "../groups/core/queries-and-datetime.js";
import { normalizeCoreVersioning } from "../groups/core/versioning.js";
import {
  normalizeCoreTruncate,
  normalizeCoreBatchInsertAndUpsert,
} from "../groups/core/convenience-writes.js";
import { normalizeIntrospectionAnalysis } from "../groups/introspection/analysis.js";
import { normalizeIntrospectionAuditAndPlan } from "../groups/introspection/audit-and-plan.js";
import {
  normalizeIntrospectionCascade,
  normalizeIntrospectionGraph,
} from "../groups/introspection/graph-and-cascade.js";
import { normalizeAdminCsvAndAttach } from "../groups/admin/csv-and-attach.js";
import {
  normalizeAdminIndexStats,
  normalizeAdminDbstatAndReindex,
  normalizeAdminAnalyzeAndPragma,
} from "../groups/admin/maintenance-and-pragma.js";
import {
  normalizeAdminCheckAndWal,
  normalizeAdminRestore,
} from "../groups/admin/check-and-wal.js";
import {
  normalizeAdminVirtualTables,
  normalizeAdminSeriesTable,
} from "../groups/admin/virtual-tables.js";
import {
  normalizeAdminMigration,
  normalizeAdminRtreeTable,
} from "../groups/admin/rtree-and-migration.js";
import { resolveTextSplitAndConcatMapping } from "../groups/text/concat.js";
import { normalizeTextFtsCreateAndSearch } from "../groups/text/fts-create-and-search.js";
import { normalizeTextFtsMatchAndHeadline } from "../groups/text/fts-match-and-headline.js";
import { normalizeTextRegex } from "../groups/text/regex.js";
import { normalizeTextReplace } from "../groups/text/replace.js";
import { normalizeTextTrim } from "../groups/text/trim.js";
import { normalizeTextCase } from "../groups/text/case.js";
import { normalizeTextSubstring } from "../groups/text/substring.js";
import { normalizeTextFuzzy } from "../groups/text/fuzzy.js";
import { normalizeTextPhonetic } from "../groups/text/phonetic.js";
import { normalizeTextNormalize } from "../groups/text/normalize.js";
import { normalizeTextValidate } from "../groups/text/validate.js";
import { normalizeTextAdvancedSearch } from "../groups/text/advanced-search.js";
import { normalizeTextHybridSearch } from "../groups/text/hybrid-search.js";
import { normalizeStatsBasicAndCount } from "../groups/stats/basic-and-count.js";
import { normalizeStatsGroupByAndHistogram } from "../groups/stats/groupby-and-histogram.js";
import { normalizeStatsPercentile } from "../groups/stats/percentile.js";
import { normalizeStatsCorrelation } from "../groups/stats/correlation.js";
import { normalizeStatsTopN } from "../groups/stats/topn.js";
import { normalizeStatsDistinctAndSummary } from "../groups/stats/distinct-and-summary.js";
import { normalizeStatsOutliers } from "../groups/stats/outliers.js";
import { normalizeStatsRegression } from "../groups/stats/regression.js";
import { normalizeStatsHypothesis } from "../groups/stats/hypothesis.js";
import { normalizeStatsSample } from "../groups/stats/sample.js";
import { normalizeStatsAnomalies } from "../groups/stats/anomalies.js";
import { normalizeWindowRank } from "../groups/window/rank.js";
import { normalizeWindowLagLead } from "../groups/window/lag-lead.js";
import { normalizeWindowRowNumber } from "../groups/window/row-number.js";
import { normalizeWindowRunningTotal } from "../groups/window/running-total.js";
import { normalizeWindowMovingAvg } from "../groups/window/moving-avg.js";
import {
  normalizeWindowNtilePrePass,
  normalizeWindowNtile,
} from "../groups/window/ntile.js";
import {
  normalizeGeoSpatialiteTransformAndIndex,
  normalizeGeoSpatialiteAnalyze,
} from "../groups/geo/spatialite-ops.js";
import {
  normalizeGeoDistance,
  normalizeGeoNearby,
} from "../groups/geo/distance-and-nearby.js";
import { normalizeGeoBoundingBox } from "../groups/geo/bbox.js";
import { normalizeGeoCluster } from "../groups/geo/cluster.js";
import {
  normalizeGeoSpatialiteCreateTable,
  normalizeGeoSpatialiteImport,
} from "../groups/geo/spatialite-table-import.js";
import { normalizeJsonGroupObject } from "../groups/json/group-object.js";
import { normalizeJsonSelectAndQuery } from "../groups/json/select-and-query.js";
import { normalizeJsonExtractAndInspect } from "../groups/json/extract-and-inspect.js";
import { normalizeJsonGroupArray } from "../groups/json/group-array.js";
import { normalizeJsonArrayAppend } from "../groups/json/array-append.js";
import { normalizeJsonInsertAndMerge } from "../groups/json/insert-and-merge.js";
import { normalizeJsonSetAndUpdate } from "../groups/json/set-and-update.js";
import { normalizeJsonRemove } from "../groups/json/remove.js";
import {
  normalizeJsonStorageAndSecurity,
  normalizeJsonbConvert,
} from "../groups/json/storage-and-convert.js";
import { normalizeJsonNormalizeColumn } from "../groups/json/normalize-column.js";
import { normalizeJsonSchemaAndCollection } from "../groups/json/schema-and-collection.js";
import { normalizeJsonDiff } from "../groups/json/diff.js";
import { normalizeVectorTableAndStore } from "../groups/vector/table-and-store.js";
import { normalizeVectorBatchStore } from "../groups/vector/batch-store.js";
import { normalizeVectorSearch } from "../groups/vector/search.js";
import { normalizeVectorGet } from "../groups/vector/get.js";
import { normalizeVectorDelete } from "../groups/vector/delete.js";
import { normalizeVectorCountAndStats } from "../groups/vector/count-and-stats.js";
import { normalizeVectorDimensionsAndNormalize } from "../groups/vector/dimensions-and-normalize.js";

function buildPreSplitSteps(
  isListTables: boolean,
  isCreateIndex: boolean,
): PositionalNormalizerFn[] {
  return [
    (s, m, k, g) =>
      normalizeSchemaListTablesIndexesTriggers(s, m, k, g, isListTables),
    normalizeAdminIndexStats,
    (s, m, k, g) => normalizeSchemaCreateIndex(s, m, k, g, isCreateIndex),
    normalizeSchemaTriggerAndAlter,
    normalizeJsonGroupObject,
    normalizeAdminDbstatAndReindex,
    normalizeIntrospectionAnalysis,
    normalizeIntrospectionAuditAndPlan,
    normalizeIntrospectionCascade,
    normalizeAdminCsvAndAttach,
    normalizeAdminAnalyzeAndPragma,
    normalizeAdminCheckAndWal,
    normalizeTextFtsCreateAndSearch,
    normalizeTextFtsMatchAndHeadline,
    normalizeTextRegex,
  ];
}

function buildPostSplitTextStatsSteps(): PositionalNormalizerFn[] {
  return [
    normalizeTextReplace,
    normalizeTextTrim,
    normalizeTextCase,
    normalizeTextSubstring,
    normalizeTextFuzzy,
    normalizeTextPhonetic,
    normalizeTextNormalize,
    normalizeTextValidate,
    normalizeAdminMigration,
    normalizeGeoSpatialiteTransformAndIndex,
    normalizeWindowRank,
    normalizeWindowLagLead,
    (s, m) => {
      normalizeWindowNtilePrePass(s, m);
      return undefined;
    },
    normalizeTextAdvancedSearch,
    normalizeTextHybridSearch,
    normalizeCoreQueries,
    normalizeStatsBasicAndCount,
    normalizeStatsGroupByAndHistogram,
    normalizeStatsPercentile,
    normalizeStatsCorrelation,
    normalizeStatsTopN,
    normalizeStatsDistinctAndSummary,
    normalizeStatsOutliers,
    normalizeStatsRegression,
    normalizeStatsHypothesis,
    normalizeWindowRowNumber,
    normalizeWindowRunningTotal,
    normalizeWindowMovingAvg,
    normalizeWindowNtile,
    normalizeStatsSample,
  ];
}

function buildPostSplitDomainSteps(
  isListViews: boolean,
  isListVirtualTables: boolean,
): PositionalNormalizerFn[] {
  return [
    normalizeCoreExistsAndDateTime,
    normalizeCoreVersioning,
    normalizeGeoDistance,
    normalizeGeoNearby,
    normalizeGeoBoundingBox,
    normalizeGeoCluster,
    normalizeGeoSpatialiteCreateTable,
    normalizeGeoSpatialiteAnalyze,
    normalizeGeoSpatialiteImport,
    normalizeJsonSelectAndQuery,
    normalizeJsonExtractAndInspect,
    normalizeJsonGroupArray,
    normalizeJsonArrayAppend,
    normalizeJsonInsertAndMerge,
    normalizeJsonSetAndUpdate,
    normalizeJsonRemove,
    normalizeJsonStorageAndSecurity,
    normalizeJsonNormalizeColumn,
    normalizeJsonbConvert,
    normalizeJsonSchemaAndCollection,
    normalizeJsonDiff,
    normalizeStatsAnomalies,
    (s, m, k, g) => normalizeSchemaViewsAndCreateTable(s, m, k, g, isListViews),
    normalizeSchemaDropIndexAndTrigger,
    normalizeSchemaDescribeAndDropTable,
    normalizeCoreTruncate,
    normalizeVectorTableAndStore,
    normalizeVectorBatchStore,
    normalizeVectorSearch,
    normalizeVectorGet,
    normalizeVectorDelete,
    normalizeVectorCountAndStats,
    normalizeVectorDimensionsAndNormalize,
    normalizeAdminRestore,
    (s, m, k, g) =>
      normalizeAdminVirtualTables(s, m, k, g, isListVirtualTables),
    normalizeAdminRtreeTable,
    normalizeAdminSeriesTable,
    normalizeCoreBatchInsertAndUpsert,
    normalizeIntrospectionGraph,
  ];
}

function runSteps(
  steps: PositionalNormalizerFn[],
  posState: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
): Record<string, unknown> | undefined {
  for (const step of steps) {
    const early = step(posState, methodName, scopedKey, groupName);
    if (early !== undefined) return early;
  }
  return undefined;
}

export function runPositionalNormalizationPhases(
  posState: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  isListTables: boolean,
  isCreateIndex: boolean,
  isListViews: boolean,
  isListVirtualTables: boolean,
): Record<string, unknown> | undefined {
  const preEarly = runSteps(
    buildPreSplitSteps(isListTables, isCreateIndex),
    posState,
    methodName,
    scopedKey,
    groupName,
  );
  if (preEarly !== undefined) return preEarly;

  const splitConcatMapped = resolveTextSplitAndConcatMapping(
    methodName,
    scopedKey,
    posState.args,
    posState.effectiveParamMapping,
  );
  posState.args = splitConcatMapped.args;
  posState.effectiveParamMapping = splitConcatMapped.effectiveParamMapping;

  return runSteps(
    [
      ...buildPostSplitTextStatsSteps(),
      ...buildPostSplitDomainSteps(isListViews, isListVirtualTables),
    ],
    posState,
    methodName,
    scopedKey,
    groupName,
  );
}
