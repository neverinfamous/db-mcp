/**
 * Cycle-Free Legacy Alias Wrapper for statsTopN, statsDistinct, and statsFrequency
 *
 * Delegates all preprocessors to the cycle-free Code Mode preprocessors.
 */

import {
  DISTINCT_ALIAS_MAP,
  DISTINCT_SNAKE_ALIAS_MAP,
  TOP_N_ALIAS_MAP,
  TOP_N_SNAKE_ALIAS_MAP,
  coerceSelectColumns,
  coerceStatsNumber,
  coerceTopNOrderDirection,
  splitCsvOutsideQuotes,
} from "./topn-distinct-coercion.js";
import {
  preprocessDistinctCodeModeInput,
  preprocessFrequencyCodeModeInput,
  preprocessTopNCodeModeInput,
} from "./topn-distinct-codemode-preprocess.js";

export {
  DISTINCT_ALIAS_MAP,
  DISTINCT_SNAKE_ALIAS_MAP,
  TOP_N_ALIAS_MAP,
  TOP_N_SNAKE_ALIAS_MAP,
  coerceSelectColumns,
  coerceStatsNumber,
  coerceTopNOrderDirection,
  splitCsvOutsideQuotes,
};

export function preprocessTopNInput(raw: unknown): unknown {
  return preprocessTopNCodeModeInput(raw);
}

export function preprocessDistinctInput(raw: unknown): unknown {
  return preprocessDistinctCodeModeInput(raw);
}

export function preprocessFrequencyInput(raw: unknown): unknown {
  return preprocessFrequencyCodeModeInput(raw);
}
