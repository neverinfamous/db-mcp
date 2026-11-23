import type { PositionalNormalizationState } from "../../types.js";
import {
  isAdminCreateSeriesMethod,
  normalizeAdminCreateSeriesArgs,
} from "./rtree-series-helpers.js";
import {
  isAdminListVirtualTablesMethod,
  normalizeAdminListVirtualTablesArgs,
} from "./virtual-tables-helpers.js";
import {
  isAdminDropVirtualTableMethod,
  isAdminVirtualTableInfoMethod,
  normalizeAdminDropVirtualTableArgs,
  normalizeAdminVirtualTableInfoArgs,
} from "./vtable-info-drop-helpers.js";

export function normalizeAdminVirtualTables(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName: string | undefined,
  isListVirtualTables: boolean,
): Record<string, unknown> | undefined {
  if (
    isAdminListVirtualTablesMethod(methodName, scopedKey, _groupName) ||
    (isListVirtualTables &&
      (_groupName === undefined || _groupName === "admin") &&
      (scopedKey === undefined || scopedKey.startsWith("admin.")))
  ) {
    return normalizeAdminListVirtualTablesArgs(state.args);
  }
  if (isAdminVirtualTableInfoMethod(methodName, scopedKey, _groupName)) {
    return normalizeAdminVirtualTableInfoArgs(state.args);
  }
  if (isAdminDropVirtualTableMethod(methodName, scopedKey, _groupName)) {
    return normalizeAdminDropVirtualTableArgs(state.args);
  }
  return undefined;
}

export function normalizeAdminSeriesTable(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  if (isAdminCreateSeriesMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminCreateSeriesArgs(state.args);
  }
  return undefined;
}
