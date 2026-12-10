/**
 * db-mcp - Positional Normalization Phase Registry
 *
 * Groups normalizer steps (`PRE_SPLIT_STEPS` -> text split/concat -> `POST_SPLIT_STEPS`)
 * by tool group via `STEPS_BY_GROUP` while preserving the exact fallback sequence
 * when groupName is omitted.
 */

import type { PositionalNormalizerFn } from "../types.js";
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

const preSchemaListTablesStep: PositionalNormalizerFn = (s, m, k, g) =>
  normalizeSchemaListTablesIndexesTriggers(s, m, k, g, s.isListTables === true);
const preSchemaCreateIndexStep: PositionalNormalizerFn = (s, m, k, g) =>
  normalizeSchemaCreateIndex(s, m, k, g, s.isCreateIndex === true);
const postWindowNtilePrePassStep: PositionalNormalizerFn = (s, m) => {
  normalizeWindowNtilePrePass(s, m);
  return undefined;
};
const postSchemaViewsStep: PositionalNormalizerFn = (s, m, k, g) =>
  normalizeSchemaViewsAndCreateTable(s, m, k, g, s.isListViews === true);
const postAdminVtableStep: PositionalNormalizerFn = (s, m, k, g) =>
  normalizeAdminVirtualTables(s, m, k, g, s.isListVirtualTables === true);

export const PRE_SPLIT_STEPS: readonly PositionalNormalizerFn[] = [
  preSchemaListTablesStep, normalizeAdminIndexStats, preSchemaCreateIndexStep,
  normalizeSchemaTriggerAndAlter, normalizeJsonGroupObject,
  normalizeAdminDbstatAndReindex, normalizeIntrospectionAnalysis,
  normalizeIntrospectionAuditAndPlan, normalizeIntrospectionCascade,
  normalizeAdminCsvAndAttach, normalizeAdminAnalyzeAndPragma,
  normalizeAdminCheckAndWal, normalizeTextFtsCreateAndSearch,
  normalizeTextFtsMatchAndHeadline, normalizeTextRegex,
];

export const POST_SPLIT_STEPS: readonly PositionalNormalizerFn[] = [
  normalizeTextReplace, normalizeTextTrim, normalizeTextCase,
  normalizeTextSubstring, normalizeTextFuzzy, normalizeTextPhonetic,
  normalizeTextNormalize, normalizeTextValidate, normalizeAdminMigration,
  normalizeGeoSpatialiteTransformAndIndex, normalizeWindowRank,
  normalizeWindowLagLead, postWindowNtilePrePassStep, normalizeTextAdvancedSearch,
  normalizeTextHybridSearch, normalizeCoreQueries, normalizeStatsBasicAndCount,
  normalizeStatsGroupByAndHistogram, normalizeStatsPercentile,
  normalizeStatsCorrelation, normalizeStatsTopN, normalizeStatsDistinctAndSummary,
  normalizeStatsOutliers, normalizeStatsRegression, normalizeStatsHypothesis,
  normalizeWindowRowNumber, normalizeWindowRunningTotal, normalizeWindowMovingAvg,
  normalizeWindowNtile, normalizeStatsSample, normalizeCoreExistsAndDateTime,
  normalizeCoreVersioning, normalizeGeoDistance, normalizeGeoNearby,
  normalizeGeoBoundingBox, normalizeGeoCluster, normalizeGeoSpatialiteCreateTable,
  normalizeGeoSpatialiteAnalyze, normalizeGeoSpatialiteImport,
  normalizeJsonSelectAndQuery, normalizeJsonExtractAndInspect,
  normalizeJsonGroupArray, normalizeJsonArrayAppend, normalizeJsonInsertAndMerge,
  normalizeJsonSetAndUpdate, normalizeJsonRemove, normalizeJsonStorageAndSecurity,
  normalizeJsonNormalizeColumn, normalizeJsonbConvert,
  normalizeJsonSchemaAndCollection, normalizeJsonDiff, normalizeStatsAnomalies,
  postSchemaViewsStep, normalizeSchemaDropIndexAndTrigger,
  normalizeSchemaDescribeAndDropTable, normalizeCoreTruncate,
  normalizeVectorTableAndStore, normalizeVectorBatchStore, normalizeVectorSearch,
  normalizeVectorGet, normalizeVectorDelete, normalizeVectorCountAndStats,
  normalizeVectorDimensionsAndNormalize, normalizeAdminRestore,
  postAdminVtableStep, normalizeAdminRtreeTable, normalizeAdminSeriesTable,
  normalizeCoreBatchInsertAndUpsert, normalizeIntrospectionGraph,
];

export interface GroupStepBucket {
  readonly pre: readonly PositionalNormalizerFn[];
  readonly post: readonly PositionalNormalizerFn[];
  readonly runSplitConcat: boolean;
}

export const STEPS_BY_GROUP = new Map<string, GroupStepBucket>([
  ["core", { pre: [preSchemaListTablesStep], post: [normalizeCoreQueries, normalizeStatsBasicAndCount, normalizeCoreExistsAndDateTime, normalizeCoreVersioning, postSchemaViewsStep, normalizeSchemaDescribeAndDropTable, normalizeCoreTruncate, normalizeCoreBatchInsertAndUpsert], runSplitConcat: false }],
  ["schema", { pre: [preSchemaListTablesStep, preSchemaCreateIndexStep, normalizeSchemaTriggerAndAlter], post: [postSchemaViewsStep, normalizeSchemaDropIndexAndTrigger, normalizeSchemaDescribeAndDropTable], runSplitConcat: false }],
  ["introspection", { pre: [normalizeIntrospectionAnalysis, normalizeIntrospectionAuditAndPlan, normalizeIntrospectionCascade], post: [normalizeIntrospectionGraph], runSplitConcat: false }],
  ["admin", { pre: [normalizeAdminIndexStats, normalizeAdminDbstatAndReindex, normalizeAdminCsvAndAttach, normalizeAdminAnalyzeAndPragma, normalizeAdminCheckAndWal], post: [normalizeAdminMigration, normalizeAdminRestore, postAdminVtableStep, normalizeAdminRtreeTable, normalizeAdminSeriesTable], runSplitConcat: false }],
  ["migration", { pre: [], post: [normalizeAdminMigration], runSplitConcat: false }],
  ["text", { pre: [normalizeTextFtsCreateAndSearch, normalizeTextFtsMatchAndHeadline, normalizeTextRegex], post: [normalizeTextReplace, normalizeTextTrim, normalizeTextCase, normalizeTextSubstring, normalizeTextFuzzy, normalizeTextPhonetic, normalizeTextNormalize, normalizeTextValidate, normalizeTextAdvancedSearch, normalizeTextHybridSearch], runSplitConcat: true }],
  ["stats", { pre: [], post: [normalizeWindowRank, normalizeWindowLagLead, postWindowNtilePrePassStep, normalizeStatsBasicAndCount, normalizeStatsGroupByAndHistogram, normalizeStatsPercentile, normalizeStatsCorrelation, normalizeStatsTopN, normalizeStatsDistinctAndSummary, normalizeStatsOutliers, normalizeStatsRegression, normalizeStatsHypothesis, normalizeWindowRowNumber, normalizeWindowRunningTotal, normalizeWindowMovingAvg, normalizeWindowNtile, normalizeStatsSample, normalizeStatsAnomalies], runSplitConcat: false }],
  ["geo", { pre: [], post: [normalizeGeoSpatialiteTransformAndIndex, normalizeCoreQueries, normalizeGeoDistance, normalizeGeoNearby, normalizeGeoBoundingBox, normalizeGeoCluster, normalizeGeoSpatialiteCreateTable, normalizeGeoSpatialiteAnalyze, normalizeGeoSpatialiteImport, normalizeAdminRtreeTable], runSplitConcat: false }],
  ["json", { pre: [normalizeJsonGroupObject], post: [normalizeJsonSelectAndQuery, normalizeJsonExtractAndInspect, normalizeJsonGroupArray, normalizeJsonArrayAppend, normalizeJsonInsertAndMerge, normalizeJsonSetAndUpdate, normalizeJsonRemove, normalizeJsonStorageAndSecurity, normalizeJsonNormalizeColumn, normalizeJsonbConvert, normalizeJsonSchemaAndCollection, normalizeJsonDiff], runSplitConcat: false }],
  ["vector", { pre: [], post: [normalizeVectorTableAndStore, normalizeVectorBatchStore, normalizeVectorSearch, normalizeVectorGet, normalizeVectorDelete, normalizeVectorCountAndStats, normalizeVectorDimensionsAndNormalize], runSplitConcat: false }],
  ["transactions", { pre: [], post: [], runSplitConcat: false }],
  ["performance", { pre: [normalizeAdminIndexStats, normalizeIntrospectionAnalysis, normalizeIntrospectionAuditAndPlan, normalizeAdminAnalyzeAndPragma], post: [normalizeStatsAnomalies], runSplitConcat: false }],
  ["monitoring", { pre: [], post: [], runSplitConcat: false }],
]);
