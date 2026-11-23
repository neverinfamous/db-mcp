import type { PositionalNormalizationState } from "../../types.js";
import {
  isAdminAttachMethod,
  normalizeAdminAttachArgs,
} from "./attach-detach-helpers.js";
import {
  isAdminAnalyzeCsvMethod,
  isAdminCreateCsvMethod,
  normalizeAdminAnalyzeCsvArgs,
  normalizeAdminCreateCsvArgs,
} from "./csv-helpers.js";
import {
  isAdminDumpMethod,
  isAdminVacuumIntoMethod,
  normalizeAdminDumpArgs,
  normalizeAdminVacuumIntoArgs,
} from "./vacuum-into-dump-helpers.js";

export function normalizeAdminCsvAndAttach(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  const { args, effectiveParamMapping } = state;
  if (isAdminAnalyzeCsvMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminAnalyzeCsvArgs(args);
  }
  if (isAdminCreateCsvMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminCreateCsvArgs(args);
  }
  if (isAdminAttachMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminAttachArgs(args);
  }
  if (isAdminVacuumIntoMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminVacuumIntoArgs(args);
  }
  if (isAdminDumpMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminDumpArgs(args);
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
