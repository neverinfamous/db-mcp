/**
 * Text Formatting Tools
 *
 * String manipulation: concat, replace, trim, case, substring,
 * and shared phonetic/fuzzy/validation algorithms.
 */

export { createTextConcatTool } from "./concat.js";
export { createTextReplaceTool } from "./replace.js";
export { createTextTrimTool } from "./trim.js";
export { createTextCaseTool } from "./case.js";
export { createTextSubstringTool } from "./substring.js";
export {
  levenshtein,
  metaphone,
  stripAccents,
  soundex,
  VALIDATION_PATTERNS,
} from "./algorithms.js";
