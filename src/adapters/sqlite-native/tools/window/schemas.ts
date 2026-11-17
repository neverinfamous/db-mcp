import {
  WindowRowNumberSchema,
  WindowRowNumberDirectPostPreprocessSchema,
  WindowRowNumberCodeModePostPreprocessSchema,
  WindowRowNumberPostPreprocessSchema,
  WindowRowNumberValidationSchema,
  WindowRowNumberCodeModeValidationSchema,
} from "../../../sqlite/schemas/stats/window-row-number.js";
import {
  WindowRankSchema,
  WindowRankDirectPostPreprocessSchema,
  WindowRankCodeModePostPreprocessSchema,
  WindowRankPostPreprocessSchema,
  WindowRankValidationSchema,
  WindowRankCodeModeValidationSchema,
} from "../../../sqlite/schemas/stats/window-rank.js";
import {
  WindowLagLeadSchema,
  WindowLagLeadDirectPostPreprocessSchema,
  WindowLagLeadCodeModePostPreprocessSchema,
  WindowLagLeadPostPreprocessSchema,
  WindowLagLeadValidationSchema,
  WindowLagLeadCodeModeValidationSchema,
} from "../../../sqlite/schemas/stats/window-lag-lead.js";
import {
  WindowRunningTotalSchema,
  WindowRunningTotalPostPreprocessSchema,
  WindowRunningTotalValidationSchema,
} from "../../../sqlite/schemas/stats/window-running-total.js";
import {
  WindowMovingAvgSchema,
  WindowMovingAvgPostPreprocessSchema,
  WindowMovingAvgValidationSchema,
} from "../../../sqlite/schemas/stats/window-moving-avg.js";
import {
  WindowNtileSchema,
  WindowNtilePostPreprocessSchema,
  WindowNtileValidationSchema,
} from "../../../sqlite/schemas/stats/window-ntile.js";

// Schemas
export {
  WindowRowNumberSchema as RowNumberSchema,
  WindowRowNumberDirectPostPreprocessSchema as RowNumberDirectPostPreprocessSchema,
  WindowRowNumberCodeModePostPreprocessSchema as RowNumberCodeModePostPreprocessSchema,
  WindowRowNumberPostPreprocessSchema as RowNumberPostPreprocessSchema,
  WindowRowNumberValidationSchema as RowNumberValidationSchema,
  WindowRowNumberCodeModeValidationSchema as RowNumberCodeModeValidationSchema,
  WindowRankSchema as RankSchema,
  WindowRankDirectPostPreprocessSchema as RankDirectPostPreprocessSchema,
  WindowRankCodeModePostPreprocessSchema as RankCodeModePostPreprocessSchema,
  WindowRankPostPreprocessSchema as RankPostPreprocessSchema,
  WindowRankValidationSchema as RankValidationSchema,
  WindowRankCodeModeValidationSchema as RankCodeModeValidationSchema,
  WindowLagLeadSchema as LagLeadSchema,
  WindowLagLeadDirectPostPreprocessSchema as LagLeadDirectPostPreprocessSchema,
  WindowLagLeadCodeModePostPreprocessSchema as LagLeadCodeModePostPreprocessSchema,
  WindowLagLeadPostPreprocessSchema as LagLeadPostPreprocessSchema,
  WindowLagLeadValidationSchema as LagLeadValidationSchema,
  WindowLagLeadCodeModeValidationSchema as LagLeadCodeModeValidationSchema,
  WindowRunningTotalSchema as RunningTotalSchema,
  WindowRunningTotalPostPreprocessSchema as RunningTotalPostPreprocessSchema,
  WindowRunningTotalValidationSchema as RunningTotalValidationSchema,
  WindowMovingAvgSchema as MovingAverageSchema,
  WindowMovingAvgPostPreprocessSchema as MovingAveragePostPreprocessSchema,
  WindowMovingAvgValidationSchema as MovingAverageValidationSchema,
  WindowNtileSchema as NtileSchema,
  WindowNtilePostPreprocessSchema as NtilePostPreprocessSchema,
  WindowNtileValidationSchema as NtileValidationSchema,
};
