/**
 * FTS Match Info & Headline Schema Barrel
 *
 * Re-exports the separated Dual-Schema definitions for `sqlite_fts_match_info`
 * and `sqlite_fts_headline`.
 */

export {
  FtsMatchInfoSchema,
  FtsMatchInfoPostPreprocessSchema,
  FtsMatchInfoValidationSchema,
  type FtsMatchInfoInput,
} from "./match-info.js";

export {
  FtsHeadlineSchema,
  FtsHeadlinePostPreprocessSchema,
  FtsHeadlineValidationSchema,
  type FtsHeadlineInput,
} from "../text/search.js";
