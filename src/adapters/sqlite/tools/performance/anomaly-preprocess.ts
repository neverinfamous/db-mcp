/**
 * SQLite Anomaly Detection Input Preprocessing
 *
 * Delegates to cycle-free Direct MCP and Code Mode preprocessors in
 * `schemas/performance/`.
 */

import { preprocessDetectAnomaliesCodeModeInput } from "../../schemas/performance/anomaly-codemode-preprocess.js";
import { preprocessDetectAnomaliesDirectInput } from "../../schemas/performance/anomaly-direct-preprocess.js";

/**
 * Normalize parameter aliases and polymorphism for detectQueryAnomalies before Zod parsing.
 * Gates positional/tuple/container/argument-swapping/undocumented-alias heuristics behind
 * `isCodeMode === true` so direct MCP calls validate literal inputs deterministically.
 */
export function preprocessDetectAnomaliesInput(
  params: unknown,
  isCodeMode = false,
): unknown {
  return isCodeMode
    ? preprocessDetectAnomaliesCodeModeInput(params)
    : preprocessDetectAnomaliesDirectInput(params);
}
