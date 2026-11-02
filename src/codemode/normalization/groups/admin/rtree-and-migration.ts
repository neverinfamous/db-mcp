import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";

export function normalizeAdminMigration(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (
    methodName === "migrationRollback" ||
    (methodName === "rollback" && groupName !== "transactions") ||
    methodName === "undo" ||
    scopedKey === "migration.migrationRollback" ||
    scopedKey === "migration.rollback" ||
    scopedKey === "migration.undo"
  ) {
    const isBoolLike = (v: unknown): boolean =>
      typeof v === "boolean" ||
      (typeof v === "string" &&
        ["true", "false"].includes(
          v
            .trim()
            .replace(/^["'`]+|["'`]+$/g, "")
            .trim()
            .toLowerCase(),
        ));
    if (isBoolLike(args[0]) && !isBoolLike(args[1])) {
      if (typeof args[1] === "number" || typeof args[1] === "bigint") {
        effectiveParamMapping = ["dryRun", "id", "version"];
      } else if (typeof args[1] === "string") {
        effectiveParamMapping = ["dryRun", "version", "id"];
      }
    } else if (typeof args[0] === "string") {
      if (
        typeof args[1] === "number" ||
        typeof args[1] === "bigint" ||
        ((args[1] === null || args[1] === undefined) && args.length >= 3)
      ) {
        effectiveParamMapping = ["version", "id", "dryRun"];
      } else {
        effectiveParamMapping = ["version", "dryRun"];
      }
    } else if (
      (typeof args[0] === "number" || typeof args[0] === "bigint") &&
      isBoolLike(args[1])
    ) {
      effectiveParamMapping = ["id", "dryRun"];
    }
  }
  if (
    methodName === "migrationHistory" ||
    methodName === "history" ||
    methodName === "log" ||
    scopedKey === "migration.migrationHistory" ||
    scopedKey === "migration.history" ||
    scopedKey === "migration.log"
  ) {
    const isStatusLikeStr = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const clean = v
        .trim()
        .replace(/^["'`]+|["'`]+$/g, "")
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_");
      return (
        clean === "applied" ||
        clean === "recorded" ||
        clean === "rolled_back" ||
        clean === "rolledback" ||
        clean === "failed"
      );
    };
    const dynamicMapping: string[] = [];
    const defaultRest = [
      "status",
      "sourceSystem",
      "limit",
      "offset",
      "compact",
    ];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      const isBoolLike =
        typeof arg === "boolean" ||
        (typeof arg === "string" &&
          ["true", "false"].includes(
            arg
              .trim()
              .replace(/^["'`]+|["'`]+$/g, "")
              .trim()
              .toLowerCase(),
          ));
      const isNumLike =
        typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" &&
          arg.trim() !== "" &&
          !isBoolLike &&
          /^[+-]?\d+(?:\.\d+)?$/.test(arg.trim()));
      if (isBoolLike && !dynamicMapping.includes("compact")) {
        dynamicMapping.push("compact");
      } else if (isNumLike) {
        const laterHasLimitOnly = args.slice(i + 1).some(
          (a) =>
            isRecord(a) &&
            (a["limit"] !== undefined ||
              a["maxResults"] !== undefined ||
              a["max_results"] !== undefined ||
              a["maxRows"] !== undefined ||
              a["max_rows"] !== undefined ||
              a["topK"] !== undefined ||
              a["top_k"] !== undefined ||
              a["pageSize"] !== undefined ||
              a["page_size"] !== undefined) &&
            a["offset"] === undefined &&
            a["pageOffset"] === undefined &&
            a["page_offset"] === undefined &&
            a["skip"] === undefined,
        );
        if (laterHasLimitOnly && !dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        } else if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (typeof arg === "string") {
        const laterHasStatus = args
          .slice(i + 1)
          .some(
            (a) =>
              isStatusLikeStr(a) ||
              (isRecord(a) && a["status"] !== undefined && a["status"] !== null),
          );
        if (
          !isStatusLikeStr(arg) &&
          laterHasStatus &&
          !dynamicMapping.includes("sourceSystem")
        ) {
          dynamicMapping.push("sourceSystem");
        } else if (!dynamicMapping.includes("status")) {
          dynamicMapping.push("status");
        } else if (!dynamicMapping.includes("sourceSystem")) {
          dynamicMapping.push("sourceSystem");
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

export function normalizeAdminRtreeTable(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (
    methodName === "createRtreeTable" ||
    methodName === "createRtree" ||
    methodName === "rtreeTable" ||
    methodName === "rtree" ||
    scopedKey === "admin.createRtreeTable" ||
    scopedKey === "admin.createRtree" ||
    scopedKey === "admin.rtreeTable" ||
    scopedKey === "admin.rtree"
  ) {
    const isNonNumericIdentifierArg = (v: unknown): boolean =>
      typeof v === "string" &&
      v.trim() !== "" &&
      !/^0[xbo]/i.test(v.trim()) &&
      !/^-?(?:Infinity|NaN)$/i.test(v.trim()) &&
      isNaN(Number(v.trim()));
    const isDimLike = (v: unknown): boolean =>
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" && !isNonNumericIdentifierArg(v));
    const cleanStr = (v: string): string =>
      v
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .toLowerCase();

    const lastArg = args[args.length - 1];
    const trailingOpts =
      args.length >= 2 && isRecord(lastArg) ? lastArg : undefined;
    const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;

    const hasTableKey =
      trailingOpts !== undefined &&
      ("tableName" in trailingOpts ||
        "table_name" in trailingOpts ||
        "table" in trailingOpts ||
        "name" in trailingOpts ||
        "tbl" in trailingOpts ||
        "vtable" in trailingOpts ||
        "virtualTable" in trailingOpts ||
        "virtual_table" in trailingOpts ||
        "rtree" in trailingOpts);
    const hasSchemaKey =
      trailingOpts !== undefined &&
      ("schema" in trailingOpts ||
        "schemaName" in trailingOpts ||
        "schema_name" in trailingOpts ||
        "database" in trailingOpts ||
        "db" in trailingOpts);
    const hasIdColKey =
      trailingOpts !== undefined &&
      ("idColumn" in trailingOpts ||
        "id_column" in trailingOpts ||
        "idCol" in trailingOpts ||
        "id_col" in trailingOpts ||
        "id" in trailingOpts ||
        "pk" in trailingOpts ||
        "primaryKey" in trailingOpts ||
        "primary_key" in trailingOpts ||
        "column" in trailingOpts ||
        "columnName" in trailingOpts ||
        "column_name" in trailingOpts ||
        "col" in trailingOpts ||
        "colName" in trailingOpts ||
        "col_name" in trailingOpts ||
        "field" in trailingOpts);

    if (posArgs.length === 1 && typeof posArgs[0] === "string") {
      if (trailingOpts !== undefined && hasTableKey && !hasSchemaKey) {
        effectiveParamMapping = ["schema"];
      }
    } else if (
      posArgs.length >= 2 &&
      isDimLike(posArgs[0]) &&
      typeof posArgs[1] === "string"
    ) {
      effectiveParamMapping = ["dimensions", "tableName", "idColumn", "schema"];
    } else if (
      posArgs.length >= 2 &&
      typeof posArgs[0] === "string" &&
      typeof posArgs[1] === "string" &&
      isNonNumericIdentifierArg(posArgs[1])
    ) {
      const firstLower = cleanStr(posArgs[0]);
      const secondLower = cleanStr(posArgs[1]);
      if (posArgs.length >= 3 && isDimLike(posArgs[2])) {
        if (
          (secondLower === "main" || secondLower === "temp") &&
          firstLower !== "main" &&
          firstLower !== "temp"
        ) {
          effectiveParamMapping = [
            "tableName",
            "schema",
            "dimensions",
            "idColumn",
          ];
        } else {
          effectiveParamMapping = [
            "schema",
            "tableName",
            "dimensions",
            "idColumn",
          ];
        }
      } else if (posArgs.length >= 3 && isNonNumericIdentifierArg(posArgs[2])) {
        if (
          (firstLower === "main" || firstLower === "temp") &&
          secondLower !== "main" &&
          secondLower !== "temp"
        ) {
          effectiveParamMapping = ["schema", "tableName", "idColumn"];
        } else if (
          (secondLower === "main" || secondLower === "temp") &&
          firstLower !== "main" &&
          firstLower !== "temp"
        ) {
          effectiveParamMapping = ["tableName", "schema", "idColumn"];
        } else {
          effectiveParamMapping = ["tableName", "idColumn", "schema"];
        }
      } else {
        if (
          (firstLower === "main" || firstLower === "temp") &&
          secondLower !== "main" &&
          secondLower !== "temp"
        ) {
          if (trailingOpts !== undefined && hasTableKey && !hasSchemaKey) {
            effectiveParamMapping = ["schema", "idColumn"];
          } else {
            effectiveParamMapping = ["schema", "tableName"];
          }
        } else if (
          (secondLower === "main" || secondLower === "temp") &&
          firstLower !== "main" &&
          firstLower !== "temp"
        ) {
          effectiveParamMapping = ["tableName", "schema"];
        } else if (trailingOpts !== undefined && hasIdColKey && !hasSchemaKey) {
          effectiveParamMapping = ["schema", "tableName"];
        } else {
          effectiveParamMapping = ["tableName", "idColumn", "schema"];
        }
      }
    } else if (
      posArgs.length >= 3 &&
      typeof posArgs[0] === "string" &&
      isDimLike(posArgs[1]) &&
      typeof posArgs[2] === "string"
    ) {
      const thirdLower = cleanStr(posArgs[2]);
      if (thirdLower === "main" || thirdLower === "temp") {
        effectiveParamMapping = [
          "tableName",
          "dimensions",
          "schema",
          "idColumn",
        ];
      }
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
