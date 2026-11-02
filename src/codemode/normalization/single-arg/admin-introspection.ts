/**
 * db-mcp - Single-Argument Normalization: Admin, Introspection, and Performance
 *
 * Extracted from normalizeArgs single-arg branch (L1048–1464).
 */

export function normalizeSingleArgAdminIntrospection(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
): Record<string, unknown> | undefined {
  if (
    (methodName === "vacuum" || scopedKey === "admin.vacuum") &&
    (typeof arg === "boolean" ||
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      (typeof arg === "string" &&
        ["true", "false", "1", "0"].includes(
          arg
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        )))
  ) {
    return { analyze: arg };
  }
  if (
    methodName === "listTriggers" ||
    methodName === "triggers" ||
    scopedKey === "schema.listTriggers" ||
    scopedKey === "schema.triggers" ||
    scopedKey === "core.listTriggers" ||
    scopedKey === "core.triggers"
  ) {
    if (
      typeof arg === "boolean" ||
      arg === 1 ||
      arg === 0 ||
      arg === 1n ||
      arg === 0n ||
      (typeof arg === "string" &&
        ["true", "false", "1", "0"].includes(
          arg
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ))
    ) {
      return { excludeSystemTriggers: arg };
    }
    if (
      typeof arg === "string" &&
      ["main", "temp"].includes(
        arg
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase(),
      )
    ) {
      return { schema: arg };
    }
  }
  if (
    methodName === "indexStats" ||
    scopedKey === "admin.indexStats" ||
    methodName === "indexHitRate" ||
    methodName === "hitRate" ||
    scopedKey === "performance.indexHitRate" ||
    scopedKey === "performance.hitRate" ||
    methodName === "getIndexes" ||
    methodName === "listIndexes" ||
    scopedKey === "schema.getIndexes" ||
    scopedKey === "schema.indexes" ||
    scopedKey === "schema.listIndexes" ||
    scopedKey === "core.getIndexes" ||
    scopedKey === "core.indexes" ||
    scopedKey === "core.listIndexes"
  ) {
    if (
      typeof arg === "boolean" ||
      arg === 1 ||
      arg === 0 ||
      arg === 1n ||
      arg === 0n
    ) {
      return { excludeSystemIndexes: arg };
    }
    if (
      typeof arg === "string" &&
      ["true", "false", "1", "0"].includes(
        arg
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim()
          .toLowerCase(),
      )
    ) {
      const lower = arg
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim()
        .toLowerCase();
      return {
        excludeSystemIndexes: lower === "true" || lower === "1",
      };
    }
    if (
      typeof arg === "string" &&
      ["main", "temp"].includes(
        arg
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase(),
      )
    ) {
      return { schema: arg };
    }
  }
  if (
    methodName === "integrityCheck" ||
    methodName === "check" ||
    scopedKey === "admin.integrityCheck" ||
    scopedKey === "admin.check"
  ) {
    if (
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      (typeof arg === "string" &&
        arg.trim() !== "" &&
        /^-?\d+$/.test(arg.trim().replace(/^["'`]|["'`]$/g, "").trim()))
    ) {
      return { maxErrors: arg };
    }
    if (
      typeof arg === "string" &&
      ["main", "temp"].includes(
        arg
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase(),
      )
    ) {
      return { schema: arg };
    }
  }
  if (methodName === "optimize" || scopedKey === "admin.optimize") {
    if (
      typeof arg === "boolean" ||
      arg === 1 ||
      arg === 0 ||
      arg === 1n ||
      arg === 0n ||
      (typeof arg === "string" &&
        ["true", "false", "1", "0"].includes(
          arg
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ))
    ) {
      return { reindex: arg };
    }
    if (
      typeof arg === "string" &&
      ["main", "temp"].includes(
        arg
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase(),
      )
    ) {
      return { schema: arg };
    }
  }
  if (methodName === "dbstat" || scopedKey === "admin.dbstat") {
    if (
      typeof arg === "boolean" ||
      (typeof arg === "string" &&
        ["true", "false"].includes(
          arg
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ))
    ) {
      return { summarize: arg };
    }
    if (
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      (typeof arg === "string" &&
        arg.trim() !== "" &&
        /^-?\d+$/.test(arg.trim().replace(/^["'`]|["'`]$/g, "").trim()))
    ) {
      return { limit: arg };
    }
    if (
      typeof arg === "string" &&
      ["main", "temp"].includes(
        arg
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase(),
      )
    ) {
      return { schema: arg };
    }
  }
  if (
    (methodName === "pragmaOptimize" ||
      scopedKey === "admin.pragmaOptimize") &&
    typeof arg === "string" &&
    arg.trim() !== "" &&
    !/^-?\d+(?:\.\d+)?$/.test(arg.trim()) &&
    !/^0[xbo]/i.test(arg.trim())
  ) {
    return { schema: arg };
  }
  if (
    methodName === "schemaSnapshot" ||
    methodName === "snapshot" ||
    scopedKey === "introspection.schemaSnapshot" ||
    scopedKey === "introspection.snapshot"
  ) {
    if (
      typeof arg === "boolean" ||
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      (typeof arg === "string" &&
        ["true", "false", "1", "0"].includes(
          arg
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ))
    ) {
      return { compact: arg };
    }
    if (
      typeof arg === "string" &&
      arg
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase() === "main"
    ) {
      return { schema: arg };
    }
  }
  if (
    methodName === "dependencyGraph" ||
    methodName === "deps" ||
    scopedKey === "introspection.dependencyGraph" ||
    scopedKey === "introspection.deps"
  ) {
    if (
      typeof arg === "boolean" ||
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      (typeof arg === "string" &&
        ["true", "false", "1", "0"].includes(
          arg
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ))
    ) {
      return { includeRowCounts: arg };
    }
    if (
      typeof arg === "string" &&
      arg
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase() === "main"
    ) {
      return { schema: arg };
    }
  }
  if (
    methodName === "topologicalSort" ||
    methodName === "toposort" ||
    scopedKey === "introspection.topologicalSort" ||
    scopedKey === "introspection.toposort"
  ) {
    if (
      typeof arg === "boolean" ||
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      (typeof arg === "string" &&
        ["true", "false", "1", "0"].includes(
          arg
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ))
    ) {
      return { excludeSystemTables: arg };
    }
    if (
      typeof arg === "string" &&
      arg
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase() === "main"
    ) {
      return { schema: arg };
    }
  }
  if (
    methodName === "constraintAnalysis" ||
    (methodName === "constraints" &&
      groupName !== "schema" &&
      groupName !== "core") ||
    scopedKey === "introspection.constraintAnalysis" ||
    scopedKey === "introspection.constraints"
  ) {
    if (
      typeof arg === "boolean" ||
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      (typeof arg === "string" &&
        ["true", "false", "1", "0"].includes(
          arg
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ))
    ) {
      return { excludeSystemTables: arg };
    }
    if (Array.isArray(arg)) {
      return { checks: arg };
    }
    if (
      typeof arg === "string" &&
      arg
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase() === "main"
    ) {
      return { schema: arg };
    }
  }
  if (
    (methodName === "storageAnalysis" ||
      methodName === "storage" ||
      scopedKey === "introspection.storageAnalysis" ||
      scopedKey === "introspection.storage") &&
    (typeof arg === "boolean" ||
      (typeof arg === "string" &&
        ["true", "false"].includes(
          arg
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        )))
  ) {
    return { includeTableDetails: arg };
  }
  if (
    (methodName === "detectSchemaRisks" ||
      methodName === "schemaRisks" ||
      methodName === "risks" ||
      methodName === "detectBloatRisk" ||
      methodName === "bloatRisk" ||
      methodName === "bloat" ||
      methodName === "detectBloat" ||
      methodName === "statsDetectBloat" ||
      methodName === "statsDetectSchemaRisks" ||
      scopedKey === "performance.detectSchemaRisks" ||
      scopedKey === "performance.schemaRisks" ||
      scopedKey === "performance.risks" ||
      scopedKey === "performance.detectBloatRisk" ||
      scopedKey === "performance.bloatRisk" ||
      scopedKey === "performance.bloat" ||
      scopedKey === "performance.detectBloat") &&
    (typeof arg === "boolean" ||
      (typeof arg === "string" &&
        ["true", "false"].includes(
          arg
            .trim()
            .replace(/^([`"'])(.*)\1$/, "$2")
            .trim()
            .toLowerCase(),
        )))
  ) {
    return { includeZeroRisk: arg };
  }
  if (
    methodName === "indexAudit" ||
    methodName === "audit" ||
    scopedKey === "introspection.indexAudit" ||
    scopedKey === "introspection.audit" ||
    scopedKey === "introspection.indexes"
  ) {
    if (
      typeof arg === "boolean" ||
      arg === 1 ||
      arg === 0 ||
      arg === 1n ||
      arg === 0n ||
      (typeof arg === "string" &&
        ["true", "false", "1", "0"].includes(
          arg
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ))
    ) {
      return { excludeSystemTables: arg };
    }
    if (Array.isArray(arg)) {
      return { recommendComposite: true, queriesToAnalyze: arg };
    }
    if (
      typeof arg === "string" &&
      ["main", "temp"].includes(
        arg
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase(),
      )
    ) {
      return { schema: arg };
    }
  }
  return undefined;
}
