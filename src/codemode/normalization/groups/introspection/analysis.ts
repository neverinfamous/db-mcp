import type { PositionalNormalizationState } from "../../types.js";
import {
  buildLimitAndTwoBoolsMapping,
  normalizeConstraintAnalysisArgs,
  normalizeSchemaDiffArgs,
  normalizeSchemaSnapshotArgs,
} from "./analysis-helpers.js";

const applyAnalysisLimitAndBools = (
  args: unknown[],
  effectiveParamMapping: string[],
  boolKeys: [string, string],
): { args: unknown[]; effectiveParamMapping: string[] } => {
  const { normalizedArgs, dynamicMapping } = buildLimitAndTwoBoolsMapping(
    args,
    boolKeys,
  );
  return {
    args: normalizedArgs,
    effectiveParamMapping:
      dynamicMapping.length > 0 ? dynamicMapping : effectiveParamMapping,
  };
};

const isRiskOrBloatMethod = (
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean =>
  methodName === "detectSchemaRisks" ||
  methodName === "schemaRisks" ||
  (methodName === "risks" && groupName === "performance") ||
  methodName === "detectBloatRisk" ||
  methodName === "bloatRisk" ||
  methodName === "bloat" ||
  methodName === "detectBloat" ||
  scopedKey === "performance.detectSchemaRisks" ||
  scopedKey === "performance.schemaRisks" ||
  scopedKey === "performance.risks" ||
  scopedKey === "performance.detectBloatRisk" ||
  scopedKey === "performance.bloatRisk" ||
  scopedKey === "performance.bloat" ||
  scopedKey === "performance.detectBloat";

export function normalizeIntrospectionAnalysis(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  if (
    methodName === "schemaSnapshot" ||
    methodName === "snapshot" ||
    scopedKey === "introspection.schemaSnapshot" ||
    scopedKey === "introspection.snapshot"
  ) {
    return normalizeSchemaSnapshotArgs(args);
  }
  if (
    (methodName === "schemaDiff" ||
      (methodName === "diff" && groupName !== "json") ||
      scopedKey === "introspection.schemaDiff" ||
      scopedKey === "introspection.diff") &&
    args.length >= 3
  ) {
    return normalizeSchemaDiffArgs(args);
  }
  if (
    methodName === "constraintAnalysis" ||
    (methodName === "constraints" &&
      groupName !== "schema" &&
      groupName !== "core") ||
    scopedKey === "introspection.constraintAnalysis" ||
    scopedKey === "introspection.constraints"
  ) {
    const resolved = normalizeConstraintAnalysisArgs(
      args,
      effectiveParamMapping,
    );
    args = resolved.args;
    effectiveParamMapping = resolved.effectiveParamMapping;
  }
  if (
    methodName === "storageAnalysis" ||
    methodName === "storage" ||
    scopedKey === "introspection.storageAnalysis" ||
    scopedKey === "introspection.storage"
  ) {
    const resolved = applyAnalysisLimitAndBools(args, effectiveParamMapping, [
      "includeTableDetails",
      "excludeSystemTables",
    ]);
    args = resolved.args;
    effectiveParamMapping = resolved.effectiveParamMapping;
  }
  if (isRiskOrBloatMethod(methodName, scopedKey, groupName)) {
    const resolved = applyAnalysisLimitAndBools(args, effectiveParamMapping, [
      "includeZeroRisk",
      "excludeSystemTables",
    ]);
    args = resolved.args;
    effectiveParamMapping = resolved.effectiveParamMapping;
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
