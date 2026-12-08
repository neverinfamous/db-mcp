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

interface AdminSingleArgDispatcher {
  readonly matches: (
    methodName: string,
    scopedKey: string | undefined,
    groupName: string | undefined,
  ) => boolean;
  readonly normalize: (
    arg: unknown,
    methodName: string,
    scopedKey: string | undefined,
    groupName: string | undefined,
  ) => unknown;
}

const ADMIN_SINGLE_ARG_DISPATCHERS: readonly AdminSingleArgDispatcher[] = [
  {
    matches: (m, s, g) => isAdminBackupMethod(m, s, g),
    normalize: (arg) => normalizeAdminBackupSingleArg(arg),
  },
  {
    matches: (m, s, g) => isAdminAnalyzeMethod(m, s, g),
    normalize: (arg) => normalizeAdminAnalyzeSingleArg(arg),
  },
  {
    matches: (m, s, g) =>
      isAdminIntegrityCheckMethod(m, s, g) || isAdminOptimizeMethod(m, s, g),
    normalize: (arg, m, s) =>
      normalizeAdminIntegrityCheckOptimizeSingleArg(arg, m, s),
  },
  {
    matches: (m, s, g) =>
      isAdminRestoreMethod(m, s, g) || isAdminVerifyBackupMethod(m, s, g),
    normalize: (arg, m, s, g) =>
      normalizeAdminRestoreVerifySingleArg(arg, m, s, g),
  },
  {
    matches: (m, s, g) => isAdminPragmaDatabaseListMethod(m, s, g),
    normalize: (arg, m) => normalizeAdminPragmaDatabaseListSingleArg(arg, m),
  },
  {
    matches: (m, s, g) => isAdminIndexStatsMethod(m, s, g),
    normalize: (arg, m, s) => normalizeAdminIndexStatsSingleArg(arg, m, s),
  },
  {
    matches: (m, s, g) => isAdminPragmaOptimizeMethod(m, s, g),
    normalize: (arg, m, s) =>
      normalizeAdminPragmaOptimizeSingleArg(arg, m, s),
  },
  {
    matches: (m, s, g) => isAdminPragmaSettingsMethod(m, s, g),
    normalize: (arg) => normalizeAdminPragmaSettingsSingleArg(arg),
  },
  {
    matches: (m, s, g) => isAdminPragmaTableInfoMethod(m, s, g),
    normalize: (arg) => normalizeAdminPragmaTableInfoSingleArg(arg),
  },
  {
    matches: (m, s, g) => isAdminDbstatMethod(m, s, g),
    normalize: (arg) => normalizeAdminDbstatSingleArg(arg),
  },
  {
    matches: (m, s, g) => isAdminVacuumMethod(m, s, g),
    normalize: (arg) => normalizeAdminVacuumSingleArg(arg),
  },
  {
    matches: (m, s, g) => isAdminListVirtualTablesMethod(m, s, g),
    normalize: (arg) => normalizeAdminListVirtualTablesSingleArg(arg),
  },
  {
    matches: (m, s, g) => isAdminCreateCsvMethod(m, s, g),
    normalize: (arg) => normalizeAdminCreateCsvSingleArg(arg),
  },
  {
    matches: (m, s, g) => isAdminAnalyzeCsvMethod(m, s, g),
    normalize: (arg) => normalizeAdminAnalyzeCsvSingleArg(arg),
  },
  {
    matches: (m, s, g) => isAdminVirtualTableInfoMethod(m, s, g),
    normalize: (arg) => normalizeAdminVirtualTableInfoSingleArg(arg),
  },
  {
    matches: (m, s, g) => isAdminDropVirtualTableMethod(m, s, g),
    normalize: (arg) => normalizeAdminDropVirtualTableSingleArg(arg),
  },
  {
    matches: (m, s, g) => isAdminCreateRtreeMethod(m, s, g),
    normalize: (arg) => normalizeAdminCreateRtreeSingleArg(arg),
  },
  {
    matches: (m, s, g) => isAdminCreateSeriesMethod(m, s, g),
    normalize: (arg) => normalizeAdminCreateSeriesSingleArg(arg),
  },
  {
    matches: (m, s, g) => isAdminAttachMethod(m, s, g),
    normalize: (arg) => normalizeAdminAttachSingleArg(arg),
  },
  {
    matches: (m, s, g) => isAdminDetachMethod(m, s, g),
    normalize: (arg) => normalizeAdminDetachSingleArg(arg),
  },
  {
    matches: (m, s, g) => isAdminVacuumIntoMethod(m, s, g),
    normalize: (arg) => normalizeAdminVacuumIntoSingleArg(arg),
  },
  {
    matches: (m, s, g) => isAdminDumpMethod(m, s, g),
    normalize: (arg) => normalizeAdminDumpSingleArg(arg),
  },
  {
    matches: (m, s, g) => isAdminReindexMethod(m, s, g),
    normalize: (arg) => normalizeAdminReindexSingleArg(arg),
  },
  {
    matches: (m, s, g) => isAdminWalMethod(m, s, g),
    normalize: (arg) => normalizeAdminWalSingleArg(arg),
  },
];

const NOT_HANDLED = { handled: false } as const;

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
  if (groupName !== undefined && groupName !== "admin") {
    return NOT_HANDLED;
  }
  for (const dispatcher of ADMIN_SINGLE_ARG_DISPATCHERS) {
    if (dispatcher.matches(methodName, scopedKey, groupName)) {
      return {
        handled: true,
        value: dispatcher.normalize(arg, methodName, scopedKey, groupName),
      };
    }
  }
  return NOT_HANDLED;
}
