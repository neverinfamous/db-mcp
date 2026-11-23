/**
 * Shared Single-Argument Admin Dispatch Helper
 *
 * Keeps `single-arg/index.ts` concise while routing dedicated admin methods
 * to their strict container, prototype, Symbol, and `snake_case` normalizers.
 */

import {
  isAdminIntegrityCheckMethod,
  isAdminOptimizeMethod,
  normalizeAdminIntegrityCheckOptimizeSingleArg,
} from "./integrity-optimize-helpers.js";
import {
  isAdminRestoreMethod,
  isAdminVerifyBackupMethod,
  normalizeAdminRestoreVerifySingleArg,
} from "./restore-verify-helpers.js";
import {
  isAdminIndexStatsMethod,
  isAdminPragmaDatabaseListMethod,
  normalizeAdminIndexStatsSingleArg,
  normalizeAdminPragmaDatabaseListSingleArg,
} from "./index-stats-helpers.js";
import {
  isAdminPragmaOptimizeMethod,
  normalizeAdminPragmaOptimizeSingleArg,
} from "./pragma-optimize-helpers.js";
import {
  isAdminPragmaSettingsMethod,
  normalizeAdminPragmaSettingsSingleArg,
} from "./pragma-settings-helpers.js";
import {
  isAdminPragmaTableInfoMethod,
  normalizeAdminPragmaTableInfoSingleArg,
} from "./pragma-table-info-helpers.js";
import {
  isAdminDbstatMethod,
  normalizeAdminDbstatSingleArg,
} from "./dbstat-helpers.js";
import {
  isAdminVacuumMethod,
  normalizeAdminVacuumSingleArg,
} from "./vacuum-helpers.js";
import {
  isAdminListVirtualTablesMethod,
  normalizeAdminListVirtualTablesSingleArg,
} from "./virtual-tables-helpers.js";
import {
  isAdminAnalyzeCsvMethod,
  isAdminCreateCsvMethod,
  normalizeAdminAnalyzeCsvSingleArg,
  normalizeAdminCreateCsvSingleArg,
} from "./csv-helpers.js";
import {
  isAdminCreateRtreeMethod,
  isAdminCreateSeriesMethod,
  normalizeAdminCreateRtreeSingleArg,
  normalizeAdminCreateSeriesSingleArg,
} from "./rtree-series-helpers.js";
import {
  isAdminDropVirtualTableMethod,
  isAdminVirtualTableInfoMethod,
  normalizeAdminDropVirtualTableSingleArg,
  normalizeAdminVirtualTableInfoSingleArg,
} from "./vtable-info-drop-helpers.js";
import {
  isAdminAttachMethod,
  isAdminDetachMethod,
  normalizeAdminAttachSingleArg,
  normalizeAdminDetachSingleArg,
} from "./attach-detach-helpers.js";
import {
  isAdminDumpMethod,
  isAdminVacuumIntoMethod,
  normalizeAdminDumpSingleArg,
  normalizeAdminVacuumIntoSingleArg,
} from "./vacuum-into-dump-helpers.js";
import {
  isAdminReindexMethod,
  isAdminWalMethod,
  normalizeAdminReindexSingleArg,
  normalizeAdminWalSingleArg,
} from "./reindex-wal-single-helpers.js";
import {
  isAdminAnalyzeMethod,
  isAdminBackupMethod,
  normalizeAdminAnalyzeSingleArg,
  normalizeAdminBackupSingleArg,
} from "./backup-analyze-helpers.js";

/**
 * Dispatch dedicated admin methods that bypass generic single-arg container
 * stripping and `snake_case` collapsing. Returns `handled: false` otherwise.
 */
export function tryNormalizeAdminSingleArg(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): { handled: true; value: unknown } | { handled: false } {
  if (isAdminBackupMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminBackupSingleArg(arg),
    };
  }
  if (isAdminAnalyzeMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminAnalyzeSingleArg(arg),
    };
  }
  if (
    isAdminIntegrityCheckMethod(methodName, scopedKey, groupName) ||
    isAdminOptimizeMethod(methodName, scopedKey, groupName)
  ) {
    return {
      handled: true,
      value: normalizeAdminIntegrityCheckOptimizeSingleArg(
        arg,
        methodName,
        scopedKey,
      ),
    };
  }
  if (
    isAdminRestoreMethod(methodName, scopedKey, groupName) ||
    isAdminVerifyBackupMethod(methodName, scopedKey, groupName)
  ) {
    return {
      handled: true,
      value: normalizeAdminRestoreVerifySingleArg(
        arg,
        methodName,
        scopedKey,
        groupName,
      ),
    };
  }
  if (isAdminPragmaDatabaseListMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminPragmaDatabaseListSingleArg(arg, methodName),
    };
  }
  if (isAdminIndexStatsMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminIndexStatsSingleArg(arg, methodName, scopedKey),
    };
  }
  if (isAdminPragmaOptimizeMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminPragmaOptimizeSingleArg(arg, methodName, scopedKey),
    };
  }
  if (isAdminPragmaSettingsMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminPragmaSettingsSingleArg(arg),
    };
  }
  if (isAdminPragmaTableInfoMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminPragmaTableInfoSingleArg(arg),
    };
  }
  if (isAdminDbstatMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminDbstatSingleArg(arg),
    };
  }
  if (isAdminVacuumMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminVacuumSingleArg(arg),
    };
  }
  if (isAdminListVirtualTablesMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminListVirtualTablesSingleArg(arg),
    };
  }
  if (isAdminCreateCsvMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminCreateCsvSingleArg(arg),
    };
  }
  if (isAdminAnalyzeCsvMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminAnalyzeCsvSingleArg(arg),
    };
  }
  if (isAdminVirtualTableInfoMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminVirtualTableInfoSingleArg(arg),
    };
  }
  if (isAdminDropVirtualTableMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminDropVirtualTableSingleArg(arg),
    };
  }
  if (isAdminCreateRtreeMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminCreateRtreeSingleArg(arg),
    };
  }
  if (isAdminCreateSeriesMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminCreateSeriesSingleArg(arg),
    };
  }
  if (isAdminAttachMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminAttachSingleArg(arg),
    };
  }
  if (isAdminDetachMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminDetachSingleArg(arg),
    };
  }
  if (isAdminVacuumIntoMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminVacuumIntoSingleArg(arg),
    };
  }
  if (isAdminDumpMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminDumpSingleArg(arg),
    };
  }
  if (isAdminReindexMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminReindexSingleArg(arg),
    };
  }
  if (isAdminWalMethod(methodName, scopedKey, groupName)) {
    return {
      handled: true,
      value: normalizeAdminWalSingleArg(arg),
    };
  }
  return { handled: false };
}
