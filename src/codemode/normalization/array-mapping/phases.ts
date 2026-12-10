/**
 * db-mcp - Positional Normalization Phase Runner
 *
 * Executes all domain group positional normalizer steps (`PRE_SPLIT_STEPS`,
 * text split/concat, `POST_SPLIT_STEPS`), filtered by group when known.
 */

import type {
  PositionalNormalizationState,
  PositionalNormalizerFn,
} from "../types.js";
import { resolveTextSplitAndConcatMapping } from "../groups/text/concat.js";
import {
  POST_SPLIT_STEPS,
  PRE_SPLIT_STEPS,
  STEPS_BY_GROUP,
} from "./phases-registry.js";

function runSteps(
  steps: readonly PositionalNormalizerFn[],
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
  posState.isListTables = isListTables;
  posState.isCreateIndex = isCreateIndex;
  posState.isListViews = isListViews;
  posState.isListVirtualTables = isListVirtualTables;

  const dotIdx = scopedKey !== undefined ? scopedKey.indexOf(".") : -1;
  const effectiveGroup =
    groupName ?? (dotIdx > 0 ? scopedKey?.slice(0, dotIdx) : undefined);
  const bucket =
    effectiveGroup !== undefined ? STEPS_BY_GROUP.get(effectiveGroup) : undefined;

  const preSteps = bucket !== undefined ? bucket.pre : PRE_SPLIT_STEPS;
  const preEarly = runSteps(
    preSteps,
    posState,
    methodName,
    scopedKey,
    groupName,
  );
  if (preEarly !== undefined) return preEarly;

  if (bucket === undefined || bucket.runSplitConcat) {
    const splitConcatMapped = resolveTextSplitAndConcatMapping(
      methodName,
      scopedKey,
      posState.args,
      posState.effectiveParamMapping,
    );
    posState.args = splitConcatMapped.args;
    posState.effectiveParamMapping = splitConcatMapped.effectiveParamMapping;
  }

  const postSteps = bucket !== undefined ? bucket.post : POST_SPLIT_STEPS;
  return runSteps(postSteps, posState, methodName, scopedKey, groupName);
}
