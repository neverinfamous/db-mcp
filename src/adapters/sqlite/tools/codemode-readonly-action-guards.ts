/**
 * db-mcp - Code Mode Specialized Readonly Action Guards
 *
 * Readonly action-based guard builders for tools that accept both read-only
 * and mutating actions (`sqlite_wal`, `sqlite_spatialite_index`, `sqlite_migration_rollback`).
 */

export function createWalReadonlyGuard(
  methodName: string,
  originalMethod: ((...args: unknown[]) => Promise<unknown>) | undefined,
  fallbackGuard: (...args: unknown[]) => Promise<unknown>,
): (...args: unknown[]) => Promise<unknown> {
  const unwrapSingleVal = (val: unknown): unknown => {
    if (
      val instanceof Set ||
      Object.prototype.toString.call(val) === "[object Set]"
    ) {
      const arr = Array.from(val as Iterable<unknown>);
      return arr.length === 1 ? arr[0] : arr;
    }
    return Array.isArray(val) && val.length === 1 ? (val as unknown[])[0] : val;
  };

  const toRecordIfMap = (val: unknown): unknown => {
    if (
      val instanceof Map ||
      Object.prototype.toString.call(val) === "[object Map]"
    ) {
      return Object.fromEntries(val as Iterable<[unknown, unknown]>);
    }
    return val;
  };

  const extractWalActionFromObj = (rawObj: object): unknown => {
    const obj = toRecordIfMap(rawObj) as Record<string, unknown>;
    const rawAction =
      "action" in obj ? unwrapSingleVal(obj["action"]) : undefined;
    const rawOp =
      "operation" in obj ? unwrapSingleVal(obj["operation"]) : undefined;
    if (
      rawAction !== undefined &&
      rawAction !== null &&
      !(
        typeof rawAction === "string" &&
        rawAction.trim() === "" &&
        rawOp !== undefined &&
        rawOp !== null
      )
    ) {
      return rawAction;
    }
    if (rawOp !== undefined && rawOp !== null) {
      return rawOp;
    }
    return rawAction;
  };

  const normalizeWalActionStr = (val: unknown): string => {
    const unwrapped = unwrapSingleVal(val);
    return typeof unwrapped === "string"
      ? unwrapped
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase()
      : "";
  };

  const isRecognizedWalAction = (val: unknown): boolean =>
    ["status", "enable", "disable", "checkpoint"].includes(
      normalizeWalActionStr(val),
    );

  return (...rawArgs: unknown[]) => {
    const args: unknown[] = [];
    for (const rawArg of rawArgs) {
      const mapped = toRecordIfMap(rawArg);
      const unwrapped = unwrapSingleVal(mapped);
      if (Array.isArray(unwrapped)) {
        args.push(...(unwrapped as unknown[]));
      } else {
        args.push(unwrapped);
      }
    }
    let action: unknown = undefined;
    const matchedPosAction = args.find((a) => isRecognizedWalAction(a));
    if (matchedPosAction !== undefined) {
      action = matchedPosAction;
    } else {
      for (const arg of args) {
        if (typeof arg === "object" && arg !== null && !Array.isArray(arg)) {
          const extracted = extractWalActionFromObj(arg);
          if (extracted !== undefined && extracted !== null) {
            action = extracted;
            break;
          }
        }
      }
      if (action === undefined) {
        action = args.find((a) => typeof a === "string" && a.trim() !== "");
      }
    }
    const normalizedAction = normalizeWalActionStr(action);
    const isWrite = normalizedAction !== "status";
    if (isWrite) {
      return Promise.resolve({
        success: false,
        error: `Method '${methodName}' is not available in readonly mode. Set readonly: false to use write operations.`,
        code: "CODEMODE_READONLY_VIOLATION",
        category: "permission",
        suggestion:
          "Remove readonly: true or set readonly: false to access write operations.",
        recoverable: false,
      });
    }
    if (originalMethod !== undefined) {
      return originalMethod(...rawArgs);
    }
    return Promise.resolve(fallbackGuard(...rawArgs));
  };
}

export function createSpatialiteIndexReadonlyGuard(
  methodName: string,
  originalMethod: ((...args: unknown[]) => Promise<unknown>) | undefined,
  fallbackGuard: (...args: unknown[]) => Promise<unknown>,
): (...args: unknown[]) => Promise<unknown> {
  const extractActionProp = (obj: object): unknown => {
    const keys = [
      "action",
      "operation",
      "op",
      "act",
      "mode",
      "type",
    ] as const;
    let fallback: unknown = undefined;
    for (const k of keys) {
      if (k in obj) {
        const val: unknown = Reflect.get(obj, k);
        if (val !== undefined && val !== null) {
          if (typeof val !== "string" || val.trim() !== "") {
            return val;
          }
          if (fallback === undefined) fallback = val;
        }
      }
    }
    return fallback;
  };

  const normalizeActionStr = (val: unknown): string | undefined => {
    if (typeof val !== "string") return undefined;
    return val
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim()
      .toLowerCase();
  };

  const isRecognizedIndexAction = (val: unknown): boolean => {
    const norm = normalizeActionStr(val);
    return norm !== undefined && ["create", "drop", "check"].includes(norm);
  };

  return (...args: unknown[]) => {
    let action: unknown = undefined;
    if (args.length > 0) {
      const arg0 = args[0];
      const lastArg = args[args.length - 1];
      if (typeof arg0 === "object" && arg0 !== null && !Array.isArray(arg0)) {
        action = extractActionProp(arg0);
      } else {
        if (
          args.length >= 2 &&
          typeof lastArg === "object" &&
          lastArg !== null &&
          !Array.isArray(lastArg)
        ) {
          action = extractActionProp(lastArg);
        }
        if (action === undefined) {
          const matchedPosAction = args.find((a) => isRecognizedIndexAction(a));
          if (matchedPosAction !== undefined) {
            action = matchedPosAction;
          } else if (args.length >= 3 && typeof args[2] === "string") {
            action = args[2];
          }
        }
      }
    }
    const isWrite = normalizeActionStr(action) !== "check";
    if (isWrite) {
      return Promise.resolve({
        success: false,
        error: `Method '${methodName}' is not available in readonly mode. Set readonly: false to use write operations.`,
        code: "CODEMODE_READONLY_VIOLATION",
        category: "permission",
        suggestion:
          "Remove readonly: true or set readonly: false to access write operations.",
        recoverable: false,
      });
    }
    if (originalMethod !== undefined) {
      return originalMethod(...args);
    }
    return Promise.resolve(fallbackGuard(...args));
  };
}

export function createMigrationRollbackReadonlyGuard(
  methodName: string,
  originalMethod: unknown,
  fallbackGuard: (...args: unknown[]) => Promise<unknown>,
): (...args: unknown[]) => Promise<unknown> {
  const isTruthyDryRun = (val: unknown): boolean =>
    val === true ||
    (typeof val === "string" &&
      val
        .trim()
        .replace(/^["'`]+|["'`]+$/g, "")
        .trim()
        .toLowerCase() === "true");

  const extractDryRunProp = (obj: object): unknown => {
    if ("dryRun" in obj && obj.dryRun !== undefined) return obj.dryRun;
    if ("dry_run" in obj && obj.dry_run !== undefined) return obj.dry_run;
    return undefined;
  };

  return (...args: unknown[]) => {
    let dryRun: unknown = undefined;
    if (args.length > 0) {
      const arg0 = args[0];
      const lastArg = args[args.length - 1];
      if (typeof arg0 === "object" && arg0 !== null && !Array.isArray(arg0)) {
        dryRun = extractDryRunProp(arg0);
      } else if (args.length === 1 && isTruthyDryRun(arg0)) {
        dryRun = arg0;
      } else if (
        args.length >= 2 &&
        typeof lastArg === "object" &&
        lastArg !== null &&
        !Array.isArray(lastArg)
      ) {
        dryRun = extractDryRunProp(lastArg);
        if (dryRun === undefined) {
          dryRun = isTruthyDryRun(args[1])
            ? args[1]
            : isTruthyDryRun(arg0)
              ? arg0
              : undefined;
        }
      } else if (args.length === 2) {
        dryRun = isTruthyDryRun(args[1])
          ? args[1]
          : isTruthyDryRun(arg0)
            ? arg0
            : undefined;
      } else if (args.length >= 3) {
        dryRun = isTruthyDryRun(args[2])
          ? args[2]
          : isTruthyDryRun(args[1])
            ? args[1]
            : isTruthyDryRun(arg0)
              ? arg0
              : undefined;
      }
    }
    if (!isTruthyDryRun(dryRun)) {
      return Promise.resolve({
        success: false,
        error: `Method '${methodName}' is not available in readonly mode. Set readonly: false to use write operations.`,
        code: "CODEMODE_READONLY_VIOLATION",
        category: "permission",
        suggestion:
          "Remove readonly: true or set readonly: false to access write operations.",
        recoverable: false,
      });
    }
    if (typeof originalMethod === "function") {
      return (originalMethod as (...fnArgs: unknown[]) => Promise<unknown>)(
        ...args,
      );
    }
    return Promise.resolve(fallbackGuard(...args));
  };
}
