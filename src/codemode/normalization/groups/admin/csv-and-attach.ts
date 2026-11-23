import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  isAdminAttachMethod,
  normalizeAdminAttachArgs,
} from "./attach-detach-helpers.js";
import {
  assertNoVacuumDumpPositionalOptionsConflict,
  unwrapCsvArgs,
} from "./csv-attach-helpers.js";
import {
  isAdminAnalyzeCsvMethod,
  isAdminCreateCsvMethod,
  normalizeAdminAnalyzeCsvArgs,
  normalizeAdminCreateCsvArgs,
} from "./csv-helpers.js";

export function normalizeAdminCsvAndAttach(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  if (isAdminAnalyzeCsvMethod(methodName, scopedKey)) {
    return normalizeAdminAnalyzeCsvArgs(args);
  }
  if (isAdminCreateCsvMethod(methodName, scopedKey)) {
    return normalizeAdminCreateCsvArgs(args);
  }
  if (isAdminAttachMethod(methodName, scopedKey)) {
    return normalizeAdminAttachArgs(args);
  }
  if (
    (methodName === "vacuumInto" ||
      scopedKey === "admin.vacuumInto" ||
      methodName === "compact" ||
      scopedKey === "admin.compact" ||
      methodName === "dump" ||
      scopedKey === "admin.dump" ||
      methodName === "sqlDump" ||
      scopedKey === "admin.sqlDump" ||
      methodName === "exportSql" ||
      scopedKey === "admin.exportSql" ||
      methodName === "exportDump" ||
      scopedKey === "admin.exportDump") &&
    args.length >= 2
  ) {
    args = unwrapCsvArgs(args);
    if (typeof args[0] === "string" && args.length >= 2) {
      const arg0Unquoted = args[0]
        .trim()
        .replace(/^(['"`])(.*)\1$/, "$2")
        .trim();
      if (
        arg0Unquoted !== "" &&
        !arg0Unquoted.includes("/") &&
        !arg0Unquoted.includes("\\") &&
        !/\.(db|sqlite|sqlite3|sql)$/i.test(arg0Unquoted)
      ) {
        if (typeof args[1] === "string") {
          const arg1Unquoted = args[1]
            .trim()
            .replace(/^(['"`])(.*)\1$/, "$2")
            .trim();
          if (
            arg1Unquoted.includes("/") ||
            arg1Unquoted.includes("\\") ||
            /\.(db|sqlite|sqlite3|sql)$/i.test(arg1Unquoted) ||
            (!arg0Unquoted.includes(".") && arg1Unquoted.includes("."))
          ) {
            effectiveParamMapping = ["schema", "outputPath"];
          }
        } else if (isRecord(args[1])) {
          const arg1 = args[1];
          const isNonBlankStr = (v: unknown): boolean =>
            typeof v === "string" &&
            v
              .trim()
              .replace(/^(['"`])(.*)\1$/, "$2")
              .trim() !== "";
          const hasOutputPathKey = [
            "outputPath",
            "output_path",
            "targetPath",
            "target_path",
            "backupPath",
            "backup_path",
            "dumpPath",
            "dump_path",
            "sqlPath",
            "sql_path",
            "exportPath",
            "export_path",
            "filePath",
            "file_path",
            "filepath",
            "path",
            "file",
            "destination",
            "dest",
          ].some((k) => isNonBlankStr(arg1[k]));
          if (hasOutputPathKey) {
            effectiveParamMapping = ["schema", "outputPath"];
          }
        }
      }
    }
    assertNoVacuumDumpPositionalOptionsConflict(args, effectiveParamMapping);
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
