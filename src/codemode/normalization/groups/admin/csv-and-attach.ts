import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  assertNoAttachPositionalOptionsConflict,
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
  if (
    (methodName === "attachDatabase" ||
      scopedKey === "admin.attachDatabase" ||
      methodName === "attach" ||
      scopedKey === "admin.attach") &&
    args.length >= 2
  ) {
    args = args.map((a): unknown => {
      if (a instanceof Set || Object.prototype.toString.call(a) === "[object Set]") {
        const setArr = Array.from(a as Iterable<unknown>);
        return setArr.length === 1 ? setArr[0] : a;
      }
      if (Array.isArray(a) && a.length === 1) return (a as unknown[])[0];
      if (a instanceof Map || Object.prototype.toString.call(a) === "[object Map]") {
        return Object.fromEntries(a as Iterable<[PropertyKey, unknown]>);
      }
      return a;
    });
    if (
      (args[0] === undefined || args[0] === null) &&
      typeof args[1] === "string" &&
      args.length >= 3 &&
      (isRecord(args[2]) || typeof args[2] === "string")
    ) {
      args = [args[1], ...args.slice(2)];
    } else if (
      typeof args[0] === "string" &&
      (args[1] === undefined || args[1] === null) &&
      args.length >= 3 &&
      typeof args[2] === "string"
    ) {
      args = [args[0], ...args.slice(2)];
    } else if (isRecord(args[0]) && typeof args[1] === "string") {
      args = [args[1], args[0], ...args.slice(2)];
    }
    if (
      typeof args[0] === "string" &&
      /^[a-zA-Z_]\w*$/.test(
        args[0]
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim(),
      )
    ) {
      const stripArg1Quotes =
        typeof args[1] === "string"
          ? args[1]
              .trim()
              .replace(/^(['"`])(.*)\1$/, "$2")
              .trim()
          : "";
      if (
        typeof args[1] === "string" &&
        (args[1].trim() === "" ||
          stripArg1Quotes === "" ||
          stripArg1Quotes.toLowerCase() === ":memory:" ||
          args[1].includes("/") ||
          args[1].includes("\\") ||
          args[1].includes(".") ||
          args[1].includes(":"))
      ) {
        effectiveParamMapping = ["alias", "filepath"];
      } else if (isRecord(args[1])) {
        const arg1 = args[1];
        const hasAliasKey = [
          "alias",
          "schema",
          "database",
          "db",
          "name",
          "target",
        ].some(
          (k) =>
            typeof arg1[k] === "string" &&
            arg1[k]
              .trim()
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim() !== "",
        );
        const hasFilepathKey = [
          "filepath",
          "filePath",
          "file_path",
          "path",
          "file",
          "targetPath",
          "target_path",
          "sourcePath",
          "source_path",
        ].some((k) => arg1[k] !== undefined && arg1[k] !== null);
        if (hasFilepathKey) {
          effectiveParamMapping = ["alias", "filepath"];
        } else if (!hasAliasKey) {
          effectiveParamMapping = ["filepath", "alias"];
        }
      }
    }
    assertNoAttachPositionalOptionsConflict(args, effectiveParamMapping);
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
