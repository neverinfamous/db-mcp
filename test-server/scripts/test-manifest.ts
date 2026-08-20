import { TestFileEntry } from './lib/types.js';

export const TEST_FILES: TestFileEntry[] = [
  {
    "filename": "test-usability-core-part1.md",
    "directory": "test-usability",
    "group": "core",
    "tools": [
      "sqlite_read_query",
      "sqlite_write_query",
      "sqlite_upsert"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-core-part1.md",
    "directory": "test-advanced",
    "group": "core",
    "tools": [
      "sqlite_read_query",
      "sqlite_write_query",
      "sqlite_upsert"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-core-part1.md",
    "directory": "test-tool-groups",
    "group": "core",
    "tools": [
      "sqlite_read_query",
      "sqlite_write_query",
      "sqlite_upsert"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-core-part2.md",
    "directory": "test-usability",
    "group": "core",
    "tools": [
      "sqlite_batch_insert",
      "sqlite_count",
      "sqlite_exists"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-core-part2.md",
    "directory": "test-advanced",
    "group": "core",
    "tools": [
      "sqlite_batch_insert",
      "sqlite_count",
      "sqlite_exists"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-core-part2.md",
    "directory": "test-tool-groups",
    "group": "core",
    "tools": [
      "sqlite_batch_insert",
      "sqlite_count",
      "sqlite_exists"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-core-part3.md",
    "directory": "test-usability",
    "group": "core",
    "tools": [
      "sqlite_truncate",
      "sqlite_date_add",
      "sqlite_date_diff"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-core-part3.md",
    "directory": "test-advanced",
    "group": "core",
    "tools": [
      "sqlite_truncate",
      "sqlite_date_add",
      "sqlite_date_diff"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-core-part3.md",
    "directory": "test-tool-groups",
    "group": "core",
    "tools": [
      "sqlite_truncate",
      "sqlite_date_add",
      "sqlite_date_diff"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-core-part4.md",
    "directory": "test-usability",
    "group": "core",
    "tools": [
      "sqlite_enable_versioning",
      "sqlite_disable_versioning",
      "sqlite_check_version"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-core-part4.md",
    "directory": "test-advanced",
    "group": "core",
    "tools": [
      "sqlite_enable_versioning",
      "sqlite_disable_versioning",
      "sqlite_check_version"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-core-part4.md",
    "directory": "test-tool-groups",
    "group": "core",
    "tools": [
      "sqlite_enable_versioning",
      "sqlite_disable_versioning",
      "sqlite_check_version"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-core-part5.md",
    "directory": "test-usability",
    "group": "core",
    "tools": [
      "sqlite_conditional_update"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-core-part5.md",
    "directory": "test-advanced",
    "group": "core",
    "tools": [
      "sqlite_conditional_update"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-core-part5.md",
    "directory": "test-tool-groups",
    "group": "core",
    "tools": [
      "sqlite_conditional_update"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-json-part1.md",
    "directory": "test-usability",
    "group": "json",
    "tools": [
      "sqlite_json_insert",
      "sqlite_json_update",
      "sqlite_json_select"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-json-part1.md",
    "directory": "test-advanced",
    "group": "json",
    "tools": [
      "sqlite_json_insert",
      "sqlite_json_update",
      "sqlite_json_select"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-json-part1.md",
    "directory": "test-tool-groups",
    "group": "json",
    "tools": [
      "sqlite_json_insert",
      "sqlite_json_update",
      "sqlite_json_select"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-json-part2.md",
    "directory": "test-usability",
    "group": "json",
    "tools": [
      "sqlite_json_query",
      "sqlite_json_validate_path",
      "sqlite_json_merge"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-json-part2.md",
    "directory": "test-advanced",
    "group": "json",
    "tools": [
      "sqlite_json_query",
      "sqlite_json_validate_path",
      "sqlite_json_merge"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-json-part2.md",
    "directory": "test-tool-groups",
    "group": "json",
    "tools": [
      "sqlite_json_query",
      "sqlite_json_validate_path",
      "sqlite_json_merge"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-json-part3.md",
    "directory": "test-usability",
    "group": "json",
    "tools": [
      "sqlite_json_analyze_schema",
      "sqlite_create_json_collection",
      "sqlite_json_valid"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-json-part3.md",
    "directory": "test-advanced",
    "group": "json",
    "tools": [
      "sqlite_json_analyze_schema",
      "sqlite_create_json_collection",
      "sqlite_json_valid"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-json-part3.md",
    "directory": "test-tool-groups",
    "group": "json",
    "tools": [
      "sqlite_json_analyze_schema",
      "sqlite_create_json_collection",
      "sqlite_json_valid"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-json-part4.md",
    "directory": "test-usability",
    "group": "json",
    "tools": [
      "sqlite_json_extract",
      "sqlite_json_set",
      "sqlite_json_remove"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-json-part4.md",
    "directory": "test-advanced",
    "group": "json",
    "tools": [
      "sqlite_json_extract",
      "sqlite_json_set",
      "sqlite_json_remove"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-json-part4.md",
    "directory": "test-tool-groups",
    "group": "json",
    "tools": [
      "sqlite_json_extract",
      "sqlite_json_set",
      "sqlite_json_remove"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-json-part5.md",
    "directory": "test-usability",
    "group": "json",
    "tools": [
      "sqlite_json_type",
      "sqlite_json_array_length",
      "sqlite_json_array_append"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-json-part5.md",
    "directory": "test-advanced",
    "group": "json",
    "tools": [
      "sqlite_json_type",
      "sqlite_json_array_length",
      "sqlite_json_array_append"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-json-part5.md",
    "directory": "test-tool-groups",
    "group": "json",
    "tools": [
      "sqlite_json_type",
      "sqlite_json_array_length",
      "sqlite_json_array_append"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-json-part6.md",
    "directory": "test-usability",
    "group": "json",
    "tools": [
      "sqlite_json_keys",
      "sqlite_json_each",
      "sqlite_json_group_array"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-json-part6.md",
    "directory": "test-advanced",
    "group": "json",
    "tools": [
      "sqlite_json_keys",
      "sqlite_json_each",
      "sqlite_json_group_array"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-json-part6.md",
    "directory": "test-tool-groups",
    "group": "json",
    "tools": [
      "sqlite_json_keys",
      "sqlite_json_each",
      "sqlite_json_group_array"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-json-part7.md",
    "directory": "test-usability",
    "group": "json",
    "tools": [
      "sqlite_json_group_object",
      "sqlite_json_pretty",
      "sqlite_jsonb_convert"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-json-part7.md",
    "directory": "test-advanced",
    "group": "json",
    "tools": [
      "sqlite_json_group_object",
      "sqlite_json_pretty",
      "sqlite_jsonb_convert"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-json-part7.md",
    "directory": "test-tool-groups",
    "group": "json",
    "tools": [
      "sqlite_json_group_object",
      "sqlite_json_pretty",
      "sqlite_jsonb_convert"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-json-part8.md",
    "directory": "test-usability",
    "group": "json",
    "tools": [
      "sqlite_json_storage_info",
      "sqlite_json_normalize_column",
      "sqlite_json_security_scan"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-json-part8.md",
    "directory": "test-advanced",
    "group": "json",
    "tools": [
      "sqlite_json_storage_info",
      "sqlite_json_normalize_column",
      "sqlite_json_security_scan"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-json-part8.md",
    "directory": "test-tool-groups",
    "group": "json",
    "tools": [
      "sqlite_json_storage_info",
      "sqlite_json_normalize_column",
      "sqlite_json_security_scan"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-json-part9.md",
    "directory": "test-usability",
    "group": "json",
    "tools": [
      "sqlite_json_diff"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-json-part9.md",
    "directory": "test-advanced",
    "group": "json",
    "tools": [
      "sqlite_json_diff"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-json-part9.md",
    "directory": "test-tool-groups",
    "group": "json",
    "tools": [
      "sqlite_json_diff"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-text-part1.md",
    "directory": "test-usability",
    "group": "text",
    "tools": [
      "sqlite_regex_extract",
      "sqlite_regex_match",
      "sqlite_text_split"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-text-part1.md",
    "directory": "test-advanced",
    "group": "text",
    "tools": [
      "sqlite_regex_extract",
      "sqlite_regex_match",
      "sqlite_text_split"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-text-part1.md",
    "directory": "test-tool-groups",
    "group": "text",
    "tools": [
      "sqlite_regex_extract",
      "sqlite_regex_match",
      "sqlite_text_split"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-text-part2.md",
    "directory": "test-usability",
    "group": "text",
    "tools": [
      "sqlite_text_concat",
      "sqlite_text_replace",
      "sqlite_text_trim"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-text-part2.md",
    "directory": "test-advanced",
    "group": "text",
    "tools": [
      "sqlite_text_concat",
      "sqlite_text_replace",
      "sqlite_text_trim"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-text-part2.md",
    "directory": "test-tool-groups",
    "group": "text",
    "tools": [
      "sqlite_text_concat",
      "sqlite_text_replace",
      "sqlite_text_trim"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-text-part3.md",
    "directory": "test-usability",
    "group": "text",
    "tools": [
      "sqlite_text_case",
      "sqlite_text_substring",
      "sqlite_fuzzy_match"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-text-part3.md",
    "directory": "test-advanced",
    "group": "text",
    "tools": [
      "sqlite_text_case",
      "sqlite_text_substring",
      "sqlite_fuzzy_match"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-text-part3.md",
    "directory": "test-tool-groups",
    "group": "text",
    "tools": [
      "sqlite_text_case",
      "sqlite_text_substring",
      "sqlite_fuzzy_match"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-text-part4.md",
    "directory": "test-usability",
    "group": "text",
    "tools": [
      "sqlite_phonetic_match",
      "sqlite_text_normalize",
      "sqlite_text_validate"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-text-part4.md",
    "directory": "test-advanced",
    "group": "text",
    "tools": [
      "sqlite_phonetic_match",
      "sqlite_text_normalize",
      "sqlite_text_validate"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-text-part4.md",
    "directory": "test-tool-groups",
    "group": "text",
    "tools": [
      "sqlite_phonetic_match",
      "sqlite_text_normalize",
      "sqlite_text_validate"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-text-part5.md",
    "directory": "test-usability",
    "group": "text",
    "tools": [
      "sqlite_advanced_search",
      "sqlite_hybrid_search",
      "sqlite_text_sentiment"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-text-part5.md",
    "directory": "test-advanced",
    "group": "text",
    "tools": [
      "sqlite_advanced_search",
      "sqlite_hybrid_search",
      "sqlite_text_sentiment"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-text-part5.md",
    "directory": "test-tool-groups",
    "group": "text",
    "tools": [
      "sqlite_advanced_search",
      "sqlite_hybrid_search",
      "sqlite_text_sentiment"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-text-part6.md",
    "directory": "test-usability",
    "group": "text",
    "tools": [
      "sqlite_fts_create",
      "sqlite_fts_search",
      "sqlite_fts_rebuild"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-text-part6.md",
    "directory": "test-advanced",
    "group": "text",
    "tools": [
      "sqlite_fts_create",
      "sqlite_fts_search",
      "sqlite_fts_rebuild"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-text-part6.md",
    "directory": "test-tool-groups",
    "group": "text",
    "tools": [
      "sqlite_fts_create",
      "sqlite_fts_search",
      "sqlite_fts_rebuild"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-text-part7.md",
    "directory": "test-usability",
    "group": "text",
    "tools": [
      "sqlite_fts_match_info",
      "sqlite_fts_headline"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-text-part7.md",
    "directory": "test-advanced",
    "group": "text",
    "tools": [
      "sqlite_fts_match_info",
      "sqlite_fts_headline"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-text-part7.md",
    "directory": "test-tool-groups",
    "group": "text",
    "tools": [
      "sqlite_fts_match_info",
      "sqlite_fts_headline"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-stats-part1.md",
    "directory": "test-usability",
    "group": "stats",
    "tools": [
      "sqlite_stats_basic",
      "sqlite_stats_count",
      "sqlite_stats_group_by"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-stats-part1.md",
    "directory": "test-advanced",
    "group": "stats",
    "tools": [
      "sqlite_stats_basic",
      "sqlite_stats_count",
      "sqlite_stats_group_by"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-stats-part1.md",
    "directory": "test-tool-groups",
    "group": "stats",
    "tools": [
      "sqlite_stats_basic",
      "sqlite_stats_count",
      "sqlite_stats_group_by"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-stats-part2.md",
    "directory": "test-usability",
    "group": "stats",
    "tools": [
      "sqlite_stats_histogram",
      "sqlite_stats_percentile",
      "sqlite_stats_correlation"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-stats-part2.md",
    "directory": "test-advanced",
    "group": "stats",
    "tools": [
      "sqlite_stats_histogram",
      "sqlite_stats_percentile",
      "sqlite_stats_correlation"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-stats-part2.md",
    "directory": "test-tool-groups",
    "group": "stats",
    "tools": [
      "sqlite_stats_histogram",
      "sqlite_stats_percentile",
      "sqlite_stats_correlation"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-stats-part3.md",
    "directory": "test-usability",
    "group": "stats",
    "tools": [
      "sqlite_stats_top_n",
      "sqlite_stats_distinct",
      "sqlite_stats_summary"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-stats-part3.md",
    "directory": "test-advanced",
    "group": "stats",
    "tools": [
      "sqlite_stats_top_n",
      "sqlite_stats_distinct",
      "sqlite_stats_summary"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-stats-part3.md",
    "directory": "test-tool-groups",
    "group": "stats",
    "tools": [
      "sqlite_stats_top_n",
      "sqlite_stats_distinct",
      "sqlite_stats_summary"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-stats-part4.md",
    "directory": "test-usability",
    "group": "stats",
    "tools": [
      "sqlite_stats_frequency",
      "sqlite_stats_outliers",
      "sqlite_stats_regression"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-stats-part4.md",
    "directory": "test-advanced",
    "group": "stats",
    "tools": [
      "sqlite_stats_frequency",
      "sqlite_stats_outliers",
      "sqlite_stats_regression"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-stats-part4.md",
    "directory": "test-tool-groups",
    "group": "stats",
    "tools": [
      "sqlite_stats_frequency",
      "sqlite_stats_outliers",
      "sqlite_stats_regression"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-stats-part5.md",
    "directory": "test-usability",
    "group": "stats",
    "tools": [
      "sqlite_stats_hypothesis",
      "sqlite_window_row_number",
      "sqlite_window_rank"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-stats-part5.md",
    "directory": "test-advanced",
    "group": "stats",
    "tools": [
      "sqlite_stats_hypothesis",
      "sqlite_window_row_number",
      "sqlite_window_rank"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-stats-part5.md",
    "directory": "test-tool-groups",
    "group": "stats",
    "tools": [
      "sqlite_stats_hypothesis",
      "sqlite_window_row_number",
      "sqlite_window_rank"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-stats-part6.md",
    "directory": "test-usability",
    "group": "stats",
    "tools": [
      "sqlite_window_lag_lead",
      "sqlite_window_running_total",
      "sqlite_window_moving_avg"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-stats-part6.md",
    "directory": "test-advanced",
    "group": "stats",
    "tools": [
      "sqlite_window_lag_lead",
      "sqlite_window_running_total",
      "sqlite_window_moving_avg"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-stats-part6.md",
    "directory": "test-tool-groups",
    "group": "stats",
    "tools": [
      "sqlite_window_lag_lead",
      "sqlite_window_running_total",
      "sqlite_window_moving_avg"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-stats-part7.md",
    "directory": "test-usability",
    "group": "stats",
    "tools": [
      "sqlite_window_ntile",
      "sqlite_stats_sample"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-stats-part7.md",
    "directory": "test-advanced",
    "group": "stats",
    "tools": [
      "sqlite_window_ntile",
      "sqlite_stats_sample"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-stats-part7.md",
    "directory": "test-tool-groups",
    "group": "stats",
    "tools": [
      "sqlite_window_ntile",
      "sqlite_stats_sample"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-vector-part1.md",
    "directory": "test-usability",
    "group": "vector",
    "tools": [
      "sqlite_vector_create_table",
      "sqlite_vector_store",
      "sqlite_vector_batch_store"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-vector-part1.md",
    "directory": "test-advanced",
    "group": "vector",
    "tools": [
      "sqlite_vector_create_table",
      "sqlite_vector_store",
      "sqlite_vector_batch_store"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-vector-part1.md",
    "directory": "test-tool-groups",
    "group": "vector",
    "tools": [
      "sqlite_vector_create_table",
      "sqlite_vector_store",
      "sqlite_vector_batch_store"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-vector-part2.md",
    "directory": "test-usability",
    "group": "vector",
    "tools": [
      "sqlite_vector_search",
      "sqlite_vector_get",
      "sqlite_vector_delete"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-vector-part2.md",
    "directory": "test-advanced",
    "group": "vector",
    "tools": [
      "sqlite_vector_search",
      "sqlite_vector_get",
      "sqlite_vector_delete"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-vector-part2.md",
    "directory": "test-tool-groups",
    "group": "vector",
    "tools": [
      "sqlite_vector_search",
      "sqlite_vector_get",
      "sqlite_vector_delete"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-vector-part3.md",
    "directory": "test-usability",
    "group": "vector",
    "tools": [
      "sqlite_vector_count",
      "sqlite_vector_stats",
      "sqlite_vector_dimensions"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-vector-part3.md",
    "directory": "test-advanced",
    "group": "vector",
    "tools": [
      "sqlite_vector_count",
      "sqlite_vector_stats",
      "sqlite_vector_dimensions"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-vector-part3.md",
    "directory": "test-tool-groups",
    "group": "vector",
    "tools": [
      "sqlite_vector_count",
      "sqlite_vector_stats",
      "sqlite_vector_dimensions"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-vector-part4.md",
    "directory": "test-usability",
    "group": "vector",
    "tools": [
      "sqlite_vector_normalize",
      "sqlite_vector_distance"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-vector-part4.md",
    "directory": "test-advanced",
    "group": "vector",
    "tools": [
      "sqlite_vector_normalize",
      "sqlite_vector_distance"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-vector-part4.md",
    "directory": "test-tool-groups",
    "group": "vector",
    "tools": [
      "sqlite_vector_normalize",
      "sqlite_vector_distance"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-admin-part1.md",
    "directory": "test-usability",
    "group": "admin",
    "tools": [
      "sqlite_backup",
      "sqlite_analyze",
      "sqlite_integrity_check"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-admin-part1.md",
    "directory": "test-advanced",
    "group": "admin",
    "tools": [
      "sqlite_backup",
      "sqlite_analyze",
      "sqlite_integrity_check"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-admin-part1.md",
    "directory": "test-tool-groups",
    "group": "admin",
    "tools": [
      "sqlite_backup",
      "sqlite_analyze",
      "sqlite_integrity_check"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-admin-part2.md",
    "directory": "test-usability",
    "group": "admin",
    "tools": [
      "sqlite_optimize",
      "sqlite_restore",
      "sqlite_verify_backup"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-admin-part2.md",
    "directory": "test-advanced",
    "group": "admin",
    "tools": [
      "sqlite_optimize",
      "sqlite_restore",
      "sqlite_verify_backup"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-admin-part2.md",
    "directory": "test-tool-groups",
    "group": "admin",
    "tools": [
      "sqlite_optimize",
      "sqlite_restore",
      "sqlite_verify_backup"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-admin-part3.md",
    "directory": "test-usability",
    "group": "admin",
    "tools": [
      "sqlite_index_stats",
      "sqlite_pragma_database_list",
      "sqlite_pragma_optimize"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-admin-part3.md",
    "directory": "test-advanced",
    "group": "admin",
    "tools": [
      "sqlite_index_stats",
      "sqlite_pragma_database_list",
      "sqlite_pragma_optimize"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-admin-part3.md",
    "directory": "test-tool-groups",
    "group": "admin",
    "tools": [
      "sqlite_index_stats",
      "sqlite_pragma_database_list",
      "sqlite_pragma_optimize"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-admin-part4.md",
    "directory": "test-usability",
    "group": "admin",
    "tools": [
      "sqlite_pragma_settings",
      "sqlite_pragma_table_info",
      "sqlite_dbstat"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-admin-part4.md",
    "directory": "test-advanced",
    "group": "admin",
    "tools": [
      "sqlite_pragma_settings",
      "sqlite_pragma_table_info",
      "sqlite_dbstat"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-admin-part4.md",
    "directory": "test-tool-groups",
    "group": "admin",
    "tools": [
      "sqlite_pragma_settings",
      "sqlite_pragma_table_info",
      "sqlite_dbstat"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-admin-part5.md",
    "directory": "test-usability",
    "group": "admin",
    "tools": [
      "sqlite_vacuum",
      "sqlite_list_virtual_tables",
      "sqlite_virtual_table_info"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-admin-part5.md",
    "directory": "test-advanced",
    "group": "admin",
    "tools": [
      "sqlite_vacuum",
      "sqlite_list_virtual_tables",
      "sqlite_virtual_table_info"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-admin-part5.md",
    "directory": "test-tool-groups",
    "group": "admin",
    "tools": [
      "sqlite_vacuum",
      "sqlite_list_virtual_tables",
      "sqlite_virtual_table_info"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-admin-part6.md",
    "directory": "test-usability",
    "group": "admin",
    "tools": [
      "sqlite_drop_virtual_table",
      "sqlite_create_csv_table",
      "sqlite_analyze_csv_schema"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-admin-part6.md",
    "directory": "test-advanced",
    "group": "admin",
    "tools": [
      "sqlite_drop_virtual_table",
      "sqlite_create_csv_table",
      "sqlite_analyze_csv_schema"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-admin-part6.md",
    "directory": "test-tool-groups",
    "group": "admin",
    "tools": [
      "sqlite_drop_virtual_table",
      "sqlite_create_csv_table",
      "sqlite_analyze_csv_schema"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-admin-part7.md",
    "directory": "test-usability",
    "group": "admin",
    "tools": [
      "sqlite_create_rtree_table",
      "sqlite_create_series_table",
      "sqlite_attach_database"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-admin-part7.md",
    "directory": "test-advanced",
    "group": "admin",
    "tools": [
      "sqlite_create_rtree_table",
      "sqlite_create_series_table",
      "sqlite_attach_database"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-admin-part7.md",
    "directory": "test-tool-groups",
    "group": "admin",
    "tools": [
      "sqlite_create_rtree_table",
      "sqlite_create_series_table",
      "sqlite_attach_database"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-admin-part8.md",
    "directory": "test-usability",
    "group": "admin",
    "tools": [
      "sqlite_detach_database",
      "sqlite_vacuum_into",
      "sqlite_dump"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-admin-part8.md",
    "directory": "test-advanced",
    "group": "admin",
    "tools": [
      "sqlite_detach_database",
      "sqlite_vacuum_into",
      "sqlite_dump"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-admin-part8.md",
    "directory": "test-tool-groups",
    "group": "admin",
    "tools": [
      "sqlite_detach_database",
      "sqlite_vacuum_into",
      "sqlite_dump"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-admin-part9.md",
    "directory": "test-usability",
    "group": "admin",
    "tools": [
      "sqlite_reindex",
      "sqlite_wal"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-admin-part9.md",
    "directory": "test-advanced",
    "group": "admin",
    "tools": [
      "sqlite_reindex",
      "sqlite_wal"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-admin-part9.md",
    "directory": "test-tool-groups",
    "group": "admin",
    "tools": [
      "sqlite_reindex",
      "sqlite_wal"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-transactions-part1.md",
    "directory": "test-usability",
    "group": "transactions",
    "tools": [
      "sqlite_transaction_begin",
      "sqlite_transaction_status",
      "sqlite_transaction_commit"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-transactions-part1.md",
    "directory": "test-advanced",
    "group": "transactions",
    "tools": [
      "sqlite_transaction_begin",
      "sqlite_transaction_status",
      "sqlite_transaction_commit"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-transactions-part1.md",
    "directory": "test-tool-groups",
    "group": "transactions",
    "tools": [
      "sqlite_transaction_begin",
      "sqlite_transaction_status",
      "sqlite_transaction_commit"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-transactions-part2.md",
    "directory": "test-usability",
    "group": "transactions",
    "tools": [
      "sqlite_transaction_rollback",
      "sqlite_transaction_savepoint",
      "sqlite_transaction_release"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-transactions-part2.md",
    "directory": "test-advanced",
    "group": "transactions",
    "tools": [
      "sqlite_transaction_rollback",
      "sqlite_transaction_savepoint",
      "sqlite_transaction_release"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-transactions-part2.md",
    "directory": "test-tool-groups",
    "group": "transactions",
    "tools": [
      "sqlite_transaction_rollback",
      "sqlite_transaction_savepoint",
      "sqlite_transaction_release"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-transactions-part3.md",
    "directory": "test-usability",
    "group": "transactions",
    "tools": [
      "sqlite_transaction_rollback_to",
      "sqlite_transaction_execute"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-transactions-part3.md",
    "directory": "test-advanced",
    "group": "transactions",
    "tools": [
      "sqlite_transaction_rollback_to",
      "sqlite_transaction_execute"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-transactions-part3.md",
    "directory": "test-tool-groups",
    "group": "transactions",
    "tools": [
      "sqlite_transaction_rollback_to",
      "sqlite_transaction_execute"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-geo-part1.md",
    "directory": "test-usability",
    "group": "geo",
    "tools": [
      "sqlite_geo_distance",
      "sqlite_geo_nearby",
      "sqlite_geo_bounding_box"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-geo-part1.md",
    "directory": "test-advanced",
    "group": "geo",
    "tools": [
      "sqlite_geo_distance",
      "sqlite_geo_nearby",
      "sqlite_geo_bounding_box"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-geo-part1.md",
    "directory": "test-tool-groups",
    "group": "geo",
    "tools": [
      "sqlite_geo_distance",
      "sqlite_geo_nearby",
      "sqlite_geo_bounding_box"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-geo-part2.md",
    "directory": "test-usability",
    "group": "geo",
    "tools": [
      "sqlite_geo_cluster",
      "sqlite_spatialite_load",
      "sqlite_spatialite_create_table"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-geo-part2.md",
    "directory": "test-advanced",
    "group": "geo",
    "tools": [
      "sqlite_geo_cluster",
      "sqlite_spatialite_load",
      "sqlite_spatialite_create_table"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-geo-part2.md",
    "directory": "test-tool-groups",
    "group": "geo",
    "tools": [
      "sqlite_geo_cluster",
      "sqlite_spatialite_load",
      "sqlite_spatialite_create_table"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-geo-part3.md",
    "directory": "test-usability",
    "group": "geo",
    "tools": [
      "sqlite_spatialite_query",
      "sqlite_spatialite_analyze",
      "sqlite_spatialite_index"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-geo-part3.md",
    "directory": "test-advanced",
    "group": "geo",
    "tools": [
      "sqlite_spatialite_query",
      "sqlite_spatialite_analyze",
      "sqlite_spatialite_index"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-geo-part3.md",
    "directory": "test-tool-groups",
    "group": "geo",
    "tools": [
      "sqlite_spatialite_query",
      "sqlite_spatialite_analyze",
      "sqlite_spatialite_index"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-geo-part4.md",
    "directory": "test-usability",
    "group": "geo",
    "tools": [
      "sqlite_spatialite_transform",
      "sqlite_spatialite_import"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-geo-part4.md",
    "directory": "test-advanced",
    "group": "geo",
    "tools": [
      "sqlite_spatialite_transform",
      "sqlite_spatialite_import"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-geo-part4.md",
    "directory": "test-tool-groups",
    "group": "geo",
    "tools": [
      "sqlite_spatialite_transform",
      "sqlite_spatialite_import"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-introspection-part1.md",
    "directory": "test-usability",
    "group": "introspection",
    "tools": [
      "sqlite_dependency_graph",
      "sqlite_topological_sort",
      "sqlite_cascade_simulator"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-introspection-part1.md",
    "directory": "test-advanced",
    "group": "introspection",
    "tools": [
      "sqlite_dependency_graph",
      "sqlite_topological_sort",
      "sqlite_cascade_simulator"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-introspection-part1.md",
    "directory": "test-tool-groups",
    "group": "introspection",
    "tools": [
      "sqlite_dependency_graph",
      "sqlite_topological_sort",
      "sqlite_cascade_simulator"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-introspection-part2.md",
    "directory": "test-usability",
    "group": "introspection",
    "tools": [
      "sqlite_schema_snapshot",
      "sqlite_schema_diff",
      "sqlite_constraint_analysis"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-introspection-part2.md",
    "directory": "test-advanced",
    "group": "introspection",
    "tools": [
      "sqlite_schema_snapshot",
      "sqlite_schema_diff",
      "sqlite_constraint_analysis"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-introspection-part2.md",
    "directory": "test-tool-groups",
    "group": "introspection",
    "tools": [
      "sqlite_schema_snapshot",
      "sqlite_schema_diff",
      "sqlite_constraint_analysis"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-introspection-part3.md",
    "directory": "test-usability",
    "group": "introspection",
    "tools": [
      "sqlite_migration_risks",
      "sqlite_storage_analysis",
      "sqlite_index_audit"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-introspection-part3.md",
    "directory": "test-advanced",
    "group": "introspection",
    "tools": [
      "sqlite_migration_risks",
      "sqlite_storage_analysis",
      "sqlite_index_audit"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-introspection-part3.md",
    "directory": "test-tool-groups",
    "group": "introspection",
    "tools": [
      "sqlite_migration_risks",
      "sqlite_storage_analysis",
      "sqlite_index_audit"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-introspection-part4.md",
    "directory": "test-usability",
    "group": "introspection",
    "tools": [
      "sqlite_query_plan"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-introspection-part4.md",
    "directory": "test-advanced",
    "group": "introspection",
    "tools": [
      "sqlite_query_plan"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-introspection-part4.md",
    "directory": "test-tool-groups",
    "group": "introspection",
    "tools": [
      "sqlite_query_plan"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-migration-part1.md",
    "directory": "test-usability",
    "group": "migration",
    "tools": [
      "sqlite_migration_init",
      "sqlite_migration_record",
      "sqlite_migration_apply"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-migration-part1.md",
    "directory": "test-advanced",
    "group": "migration",
    "tools": [
      "sqlite_migration_init",
      "sqlite_migration_record",
      "sqlite_migration_apply"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-migration-part1.md",
    "directory": "test-tool-groups",
    "group": "migration",
    "tools": [
      "sqlite_migration_init",
      "sqlite_migration_record",
      "sqlite_migration_apply"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-migration-part2.md",
    "directory": "test-usability",
    "group": "migration",
    "tools": [
      "sqlite_migration_rollback",
      "sqlite_migration_history",
      "sqlite_migration_status"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-migration-part2.md",
    "directory": "test-advanced",
    "group": "migration",
    "tools": [
      "sqlite_migration_rollback",
      "sqlite_migration_history",
      "sqlite_migration_status"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-migration-part2.md",
    "directory": "test-tool-groups",
    "group": "migration",
    "tools": [
      "sqlite_migration_rollback",
      "sqlite_migration_history",
      "sqlite_migration_status"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-performance-part1.md",
    "directory": "test-usability",
    "group": "performance",
    "tools": [
      "sqlite_explain_query",
      "sqlite_query_cost",
      "sqlite_index_hit_rate"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-performance-part1.md",
    "directory": "test-advanced",
    "group": "performance",
    "tools": [
      "sqlite_explain_query",
      "sqlite_query_cost",
      "sqlite_index_hit_rate"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-performance-part1.md",
    "directory": "test-tool-groups",
    "group": "performance",
    "tools": [
      "sqlite_explain_query",
      "sqlite_query_cost",
      "sqlite_index_hit_rate"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-performance-part2.md",
    "directory": "test-usability",
    "group": "performance",
    "tools": [
      "sqlite_detect_query_anomalies",
      "sqlite_detect_bloat_risk",
      "sqlite_detect_schema_risks"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-performance-part2.md",
    "directory": "test-advanced",
    "group": "performance",
    "tools": [
      "sqlite_detect_query_anomalies",
      "sqlite_detect_bloat_risk",
      "sqlite_detect_schema_risks"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-performance-part2.md",
    "directory": "test-tool-groups",
    "group": "performance",
    "tools": [
      "sqlite_detect_query_anomalies",
      "sqlite_detect_bloat_risk",
      "sqlite_detect_schema_risks"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-schema-part1.md",
    "directory": "test-usability",
    "group": "schema",
    "tools": [
      "sqlite_create_table",
      "sqlite_list_tables",
      "sqlite_describe_table"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-schema-part1.md",
    "directory": "test-advanced",
    "group": "schema",
    "tools": [
      "sqlite_create_table",
      "sqlite_list_tables",
      "sqlite_describe_table"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-schema-part1.md",
    "directory": "test-tool-groups",
    "group": "schema",
    "tools": [
      "sqlite_create_table",
      "sqlite_list_tables",
      "sqlite_describe_table"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-schema-part2.md",
    "directory": "test-usability",
    "group": "schema",
    "tools": [
      "sqlite_drop_table",
      "sqlite_get_indexes",
      "sqlite_create_index"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-schema-part2.md",
    "directory": "test-advanced",
    "group": "schema",
    "tools": [
      "sqlite_drop_table",
      "sqlite_get_indexes",
      "sqlite_create_index"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-schema-part2.md",
    "directory": "test-tool-groups",
    "group": "schema",
    "tools": [
      "sqlite_drop_table",
      "sqlite_get_indexes",
      "sqlite_create_index"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-schema-part3.md",
    "directory": "test-usability",
    "group": "schema",
    "tools": [
      "sqlite_drop_index",
      "sqlite_list_triggers",
      "sqlite_create_trigger"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-schema-part3.md",
    "directory": "test-advanced",
    "group": "schema",
    "tools": [
      "sqlite_drop_index",
      "sqlite_list_triggers",
      "sqlite_create_trigger"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-schema-part3.md",
    "directory": "test-tool-groups",
    "group": "schema",
    "tools": [
      "sqlite_drop_index",
      "sqlite_list_triggers",
      "sqlite_create_trigger"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-schema-part4.md",
    "directory": "test-usability",
    "group": "schema",
    "tools": [
      "sqlite_drop_trigger",
      "sqlite_list_constraints",
      "sqlite_alter_table"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-schema-part4.md",
    "directory": "test-advanced",
    "group": "schema",
    "tools": [
      "sqlite_drop_trigger",
      "sqlite_list_constraints",
      "sqlite_alter_table"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-schema-part4.md",
    "directory": "test-tool-groups",
    "group": "schema",
    "tools": [
      "sqlite_drop_trigger",
      "sqlite_list_constraints",
      "sqlite_alter_table"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-schema-part5.md",
    "directory": "test-usability",
    "group": "schema",
    "tools": [
      "sqlite_generate_series",
      "sqlite_create_view",
      "sqlite_list_views"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-schema-part5.md",
    "directory": "test-advanced",
    "group": "schema",
    "tools": [
      "sqlite_generate_series",
      "sqlite_create_view",
      "sqlite_list_views"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-schema-part5.md",
    "directory": "test-tool-groups",
    "group": "schema",
    "tools": [
      "sqlite_generate_series",
      "sqlite_create_view",
      "sqlite_list_views"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-schema-part6.md",
    "directory": "test-usability",
    "group": "schema",
    "tools": [
      "sqlite_drop_view"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-schema-part6.md",
    "directory": "test-advanced",
    "group": "schema",
    "tools": [
      "sqlite_drop_view"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-schema-part6.md",
    "directory": "test-tool-groups",
    "group": "schema",
    "tools": [
      "sqlite_drop_view"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-monitoring-part1.md",
    "directory": "test-usability",
    "group": "monitoring",
    "tools": [
      "sqlite_active_locks",
      "sqlite_wal_size",
      "sqlite_memory_usage"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-monitoring-part1.md",
    "directory": "test-advanced",
    "group": "monitoring",
    "tools": [
      "sqlite_active_locks",
      "sqlite_wal_size",
      "sqlite_memory_usage"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-monitoring-part1.md",
    "directory": "test-tool-groups",
    "group": "monitoring",
    "tools": [
      "sqlite_active_locks",
      "sqlite_wal_size",
      "sqlite_memory_usage"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-usability-monitoring-part2.md",
    "directory": "test-usability",
    "group": "monitoring",
    "tools": [
      "sqlite_database_stats",
      "sqlite_pragma_compile_options"
    ],
    "contentPartial": "test-usability-fuzzing.content.md"
  },
  {
    "filename": "test-advanced-monitoring-part2.md",
    "directory": "test-advanced",
    "group": "monitoring",
    "tools": [
      "sqlite_database_stats",
      "sqlite_pragma_compile_options"
    ],
    "contentPartial": "test-advanced-fuzzing.content.md"
  },
  {
    "filename": "test-tool-groups-monitoring-part2.md",
    "directory": "test-tool-groups",
    "group": "monitoring",
    "tools": [
      "sqlite_database_stats",
      "sqlite_pragma_compile_options"
    ],
    "contentPartial": "test-tool-groups.content.md"
  },
  {
    "filename": "test-codemode-sandbox.md",
    "directory": "test-codemode",
    "group": "codemode",
    "tools": [
      "sqlite_execute_code"
    ],
    "contentPartial": "test-codemode.content.md"
  }
];
