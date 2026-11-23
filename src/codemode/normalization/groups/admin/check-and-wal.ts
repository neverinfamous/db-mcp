import type { PositionalNormalizationState } from "../../types.js";
import {
  isAdminIntegrityCheckMethod,
  isAdminOptimizeMethod,
  normalizeAdminIntegrityCheckArgs,
  normalizeAdminOptimizeArgs,
} from "./integrity-optimize-helpers.js";
import { normalizeAdminWalArgs } from "./reindex-wal-helpers.js";
import { isAdminWalMethod } from "./reindex-wal-single-helpers.js";
import {
  isAdminRestoreMethod,
  normalizeAdminRestoreArgs,
} from "./restore-verify-helpers.js";
import { isAdminVacuumMethod, normalizeAdminVacuumArgs } from "./vacuum-helpers.js";

export function normalizeAdminCheckAndWal(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  if (isAdminIntegrityCheckMethod(methodName, scopedKey, _groupName)) {
    return normalizeAdminIntegrityCheckArgs(args);
  }
  if (isAdminOptimizeMethod(methodName, scopedKey, _groupName)) {
    return normalizeAdminOptimizeArgs(args);
  }
  if (isAdminWalMethod(methodName, scopedKey, _groupName)) {
    return normalizeAdminWalArgs(args);
  }
  return undefined;
}

export function normalizeAdminRestore(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  const { args, effectiveParamMapping } = state;

  if (isAdminVacuumMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminVacuumArgs(args);
  }

  if (isAdminRestoreMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminRestoreArgs(args);
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
