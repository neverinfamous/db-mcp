import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";

const unwrapCsvArgs = (rawArgs: unknown[]): unknown[] => {
  let args = rawArgs.map((a): unknown => {
    if (
      a instanceof Set ||
      Object.prototype.toString.call(a) === "[object Set]"
    ) {
      const setArr = Array.from(a as Iterable<unknown>);
      return setArr.length === 1 ? setArr[0] : a;
    }
    if (Array.isArray(a) && a.length === 1) {
      return (a as unknown[])[0];
    }
    if (
      a instanceof Map ||
      Object.prototype.toString.call(a) === "[object Map]"
    ) {
      return Object.fromEntries(a as Iterable<[PropertyKey, unknown]>);
    }
    return a;
  });
  if (args.some((a) => a !== undefined && a !== null)) {
    args = args.filter((a) => a !== undefined && a !== null);
  }
  if (
    args.length >= 2 &&
    isRecord(args[0]) &&
    !isRecord(args[args.length - 1])
  ) {
    args = [...args.slice(1), args[0]];
  }
  return args;
};

export function normalizeAdminCsvAndAttach(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  if (
    methodName === "analyzeCsvSchema" ||
    methodName === "analyzeCsv" ||
    methodName === "csvSchema" ||
    scopedKey === "admin.analyzeCsvSchema" ||
    scopedKey === "admin.analyzeCsv" ||
    scopedKey === "admin.csvSchema"
  ) {
    args = unwrapCsvArgs(args);
    const unquoteLower = (s: string): string =>
      s
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim()
        .toLowerCase();
    const isSampleRowsArg = (v: unknown): boolean =>
      (typeof v === "number" && Number.isInteger(v) && v >= 1) ||
      (typeof v === "bigint" && v >= 1n) ||
      (typeof v === "string" &&
        /^[+]?\d+$/.test(unquoteLower(v)) &&
        Number(unquoteLower(v)) >= 1) ||
      (isRecord(v) &&
        ("sampleRows" in v ||
          "sample_rows" in v ||
          "sampleSize" in v ||
          "sample_size" in v ||
          "limit" in v ||
          "maxRows" in v ||
          "max_rows" in v));
    const dynamicMapping: string[] = ["filePath"];
    const defaultRest = ["header", "sampleRows", "delimiter"];
    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (i === args.length - 1 && isRecord(arg)) {
        break;
      }
      const hasLaterSampleRows =
        !dynamicMapping.includes("sampleRows") &&
        args.slice(i + 1).some((nextArg) => isSampleRowsArg(nextArg));
      const isOneVal =
        arg === 1 ||
        arg === 1n ||
        (typeof arg === "string" && unquoteLower(arg) === "1");
      const isBoolHeader =
        typeof arg === "boolean" ||
        arg === 0 ||
        arg === 0n ||
        (typeof arg === "string" &&
          ["true", "false", "0", "yes", "no", "on", "off"].includes(
            unquoteLower(arg),
          )) ||
        (isOneVal &&
          (dynamicMapping.includes("sampleRows") || hasLaterSampleRows));
      if (isBoolHeader && !dynamicMapping.includes("header")) {
        dynamicMapping.push("header");
      } else if (
        (typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" &&
            unquoteLower(arg) !== "" &&
            /^-?\d+$/.test(unquoteLower(arg)))) &&
        !dynamicMapping.includes("sampleRows")
      ) {
        dynamicMapping.push("sampleRows");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("delimiter")
      ) {
        dynamicMapping.push("delimiter");
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }
  if (
    methodName === "createCsvTable" ||
    methodName === "createCsv" ||
    methodName === "csvTable" ||
    scopedKey === "admin.createCsvTable" ||
    scopedKey === "admin.createCsv" ||
    scopedKey === "admin.csvTable"
  ) {
    args = unwrapCsvArgs(args);
    const unwrapQuotes = (s: string): string =>
      s.length >= 3 &&
      ((s.startsWith('"') && s.endsWith('"')) ||
        (s.startsWith("'") && s.endsWith("'")) ||
        (s.startsWith("`") && s.endsWith("`")))
        ? s.slice(1, -1)
        : s;
    const isLikelyPath = (val: unknown): boolean => {
      if (typeof val !== "string") return false;
      const clean = unwrapQuotes(val.trim()).trim();
      return /[\\/]/.test(clean) || /\.(csv|tsv|txt|dat)$/i.test(clean);
    };
    const hasFilePathOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("filePath" in v ||
        "file_path" in v ||
        "filepath" in v ||
        "path" in v ||
        "file" in v);
    const hasTableNameOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("tableName" in v ||
        "table_name" in v ||
        "table" in v ||
        "tbl" in v ||
        "name" in v ||
        "vtable" in v ||
        "virtualTable" in v ||
        "virtual_table" in v ||
        "target" in v);
    const hasSchemaOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("schema" in v || "database" in v || "db" in v || "alias" in v);
    const unquoteLower = (s: string): string =>
      s
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim()
        .toLowerCase();
    let dynamicMapping: string[];
    let startIdx = 2;
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      !isLikelyPath(args[0]) &&
      typeof args[1] === "string" &&
      !isLikelyPath(args[1]) &&
      isLikelyPath(args[2])
    ) {
      dynamicMapping = ["schema", "tableName", "filePath"];
      startIdx = 3;
    } else if (
      args.length === 3 &&
      typeof args[0] === "string" &&
      !isLikelyPath(args[0]) &&
      typeof args[1] === "string" &&
      !isLikelyPath(args[1]) &&
      hasFilePathOpt(args[2]) &&
      !hasSchemaOpt(args[2])
    ) {
      dynamicMapping = ["schema", "tableName"];
      startIdx = 2;
    } else if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      !isLikelyPath(args[0]) &&
      hasFilePathOpt(args[1]) &&
      hasTableNameOpt(args[1]) &&
      !hasSchemaOpt(args[1])
    ) {
      dynamicMapping = ["schema"];
      startIdx = 1;
    } else if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      ["main", "temp"].includes(unquoteLower(args[0])) &&
      isLikelyPath(args[1]) &&
      typeof args[2] === "string" &&
      !isLikelyPath(args[2]) &&
      !["main", "temp"].includes(unquoteLower(args[2])) &&
      args[2].length > 1 &&
      args[2] !== "\\t" &&
      !["true", "false", "0", "1", "yes", "no", "on", "off"].includes(
        unquoteLower(args[2]),
      )
    ) {
      dynamicMapping = ["schema", "filePath", "tableName"];
      startIdx = 3;
    } else if (
      args.length >= 2 &&
      isLikelyPath(args[0]) &&
      !isLikelyPath(args[1])
    ) {
      dynamicMapping = ["filePath", "tableName"];
    } else {
      dynamicMapping = ["tableName", "filePath"];
    }
    const defaultRest = ["header", "delimiter", "schema"];
    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (i === args.length - 1 && isRecord(arg)) {
        break;
      }
      const unquotedDelim = typeof arg === "string" ? unwrapQuotes(arg) : "";
      const isQuotedSingleDelim =
        typeof arg === "string" &&
        unquotedDelim !== arg &&
        (unquotedDelim === "\\t" ||
          (unquotedDelim.length === 1 &&
            !/^[a-zA-Z0-9_]$/.test(unquotedDelim)));
      if (
        (typeof arg === "boolean" ||
          arg === 0 ||
          arg === 1 ||
          arg === 0n ||
          arg === 1n ||
          (typeof arg === "string" &&
            ["true", "false", "0", "1", "yes", "no", "on", "off"].includes(
              unquoteLower(arg),
            ))) &&
        !dynamicMapping.includes("header")
      ) {
        dynamicMapping.push("header");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("delimiter") &&
        ((arg.length === 1 && !/^\d$/.test(arg)) ||
          arg === "\\t" ||
          arg === "" ||
          isQuotedSingleDelim ||
          /^[^a-zA-Z0-9_"'`[\].]+$/.test(arg) ||
          (i === startIdx + 1 &&
            dynamicMapping[startIdx] === "header" &&
            typeof args[i + 1] === "string"))
      ) {
        dynamicMapping.push("delimiter");
      } else if (
        typeof arg === "string" &&
        arg.length > 1 &&
        arg !== "\\t" &&
        !dynamicMapping.includes("schema")
      ) {
        dynamicMapping.push("schema");
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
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
        if (!hasAliasKey && hasFilepathKey) {
          effectiveParamMapping = ["alias", "filepath"];
        }
      }
    }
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
    if (
      (args[0] === undefined || args[0] === null) &&
      typeof args[1] === "string"
    ) {
      args = [args[1], ...args.slice(2)];
    } else if (isRecord(args[0]) && typeof args[1] === "string") {
      args = [args[1], args[0], ...args.slice(2)];
    }
    if (typeof args[0] === "string") {
      const arg0Unquoted = args[0]
        .trim()
        .replace(/^(['"`])(.*)\1$/, "$2")
        .trim();
      if (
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
          const hasSchemaKey = ["schema", "database", "db", "alias"].some(
            (k) => arg1[k] !== undefined && arg1[k] !== null,
          );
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
          ].some((k) => arg1[k] !== undefined && arg1[k] !== null);
          if (!hasSchemaKey && hasOutputPathKey) {
            effectiveParamMapping = ["schema", "outputPath"];
          }
        }
      }
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
