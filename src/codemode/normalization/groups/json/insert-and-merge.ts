/**
 * db-mcp - JSON Insert and Merge Positional Normalizers
 */

import type { PositionalNormalizationState } from "../../types.js";
import {
  normalizeJsonInsertPositionals,
  normalizeJsonMergePositionals,
} from "./json-insert-merge-helpers.js";

export function normalizeJsonInsertAndMerge(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    ((groupName === "json" || groupName === undefined) &&
      (methodName === "insert" || methodName === "add")) ||
    scopedKey === "json.insert" ||
    scopedKey === "json.add"
  ) {
    const resolved = normalizeJsonInsertPositionals(
      args,
      effectiveParamMapping,
    );
    args = resolved.args;
    effectiveParamMapping = resolved.effectiveParamMapping;
  }

  if (
    methodName === "merge" ||
    methodName === "patch" ||
    scopedKey === "json.merge" ||
    scopedKey === "json.patch"
  ) {
    const resolved = normalizeJsonMergePositionals(args);
    args = resolved.args;
    effectiveParamMapping = resolved.effectiveParamMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
