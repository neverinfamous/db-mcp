import type { PositionalNormalizationState } from "../../types.js";
import {
  normalizeCascadePositionals,
  normalizeDependencyGraphPositionals,
  normalizeTopologicalSortPositionals,
} from "./graph-and-cascade-helpers.js";

export function normalizeIntrospectionCascade(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  if (
    methodName === "cascadeSimulator" ||
    methodName === "cascade" ||
    scopedKey === "introspection.cascadeSimulator" ||
    scopedKey === "introspection.cascade"
  ) {
    const resolved = normalizeCascadePositionals(args, effectiveParamMapping);
    args = resolved.args;
    effectiveParamMapping = resolved.effectiveParamMapping;
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

export function normalizeIntrospectionGraph(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  if (
    methodName === "dependencyGraph" ||
    methodName === "deps" ||
    scopedKey === "introspection.dependencyGraph" ||
    scopedKey === "introspection.deps"
  ) {
    const resolved = normalizeDependencyGraphPositionals(
      args,
      effectiveParamMapping,
    );
    args = resolved.args;
    effectiveParamMapping = resolved.effectiveParamMapping;
  } else if (
    methodName === "topologicalSort" ||
    methodName === "toposort" ||
    scopedKey === "introspection.topologicalSort" ||
    scopedKey === "introspection.toposort"
  ) {
    effectiveParamMapping = normalizeTopologicalSortPositionals(
      args,
      effectiveParamMapping,
    );
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
