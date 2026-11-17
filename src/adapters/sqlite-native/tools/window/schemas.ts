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
  WindowRankPostPreprocessSchema,
  WindowRankValidationSchema,
} from "../../../sqlite/schemas/stats/window-rank.js";
import {
  WindowLagLeadSchema,
  WindowLagLeadPostPreprocessSchema,
  WindowLagLeadValidationSchema,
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
  WindowRankPostPreprocessSchema as RankPostPreprocessSchema,
  WindowRankValidationSchema as RankValidationSchema,
  WindowLagLeadSchema as LagLeadSchema,
  WindowLagLeadPostPreprocessSchema as LagLeadPostPreprocessSchema,
  WindowLagLeadValidationSchema as LagLeadValidationSchema,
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
