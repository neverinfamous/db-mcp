/**
 * JSON Operations Dotted Parameter Shift Helpers
 *
 * Shifts positional arguments into canonical parameter keys after resolving a
 * dotted `table.column` reference.
 */

import type { RawColPayloadClassification, PathsTargetKey } from "./helpers-payload-classify.js";

function isNumericShiftedVal(val: unknown): boolean {
  return (
    typeof val === "number" ||
    typeof val === "bigint" ||
    (typeof val === "string" && /^\s*-?\d+\s*$/.test(val))
  );
}

function shiftSetsPayloadParam(
  params: Record<string, unknown>,
  nextParams: Record<string, unknown>,
  rawCol: unknown,
): void {
  if (params["sets"] !== undefined) return;
  nextParams["sets"] = rawCol;
  if (params["path"] === undefined) return;
  if (params["conditions"] === undefined) {
    nextParams["conditions"] = params["path"];
  } else if (params["expectedVersion"] === undefined) {
    nextParams["expectedVersion"] = params["conditions"];
    nextParams["conditions"] = params["path"];
  }
  delete nextParams["path"];
}

function shiftDollarPathsTarget(
  params: Record<string, unknown>,
  nextParams: Record<string, unknown>,
  rawCol: string,
): void {
  if (typeof params["path"] === "string" && params["path"].trim().startsWith("$")) {
    nextParams["paths"] = [rawCol, params["path"]];
    delete nextParams["path"];
    return;
  }
  if (Array.isArray(params["paths"])) {
    nextParams["paths"] = [rawCol, ...(params["paths"] as unknown[])];
    return;
  }
  if (params["paths"] === undefined && params["path"] === undefined) {
    nextParams["paths"] = rawCol;
    return;
  }
  if (params["path"] !== undefined) {
    nextParams["path"] = rawCol;
    if (params["conditions"] === undefined) {
      nextParams["conditions"] = params["path"];
    } else if (params["expectedVersion"] === undefined) {
      nextParams["expectedVersion"] = params["conditions"];
      nextParams["conditions"] = params["path"];
    }
  }
}

function shiftDollarJsonPathParam(
  params: Record<string, unknown>,
  nextParams: Record<string, unknown>,
  rawCol: string,
  pathsTargetKey: PathsTargetKey,
): void {
  if (pathsTargetKey === "paths") {
    shiftDollarPathsTarget(params, nextParams, rawCol);
    return;
  }
  if (pathsTargetKey === "selectPaths" && params["selectPaths"] === undefined) {
    nextParams["selectPaths"] = rawCol;
    return;
  }
  if (params["path1"] !== undefined && params["path2"] === undefined) {
    nextParams["path1"] = rawCol;
    nextParams["path2"] = params["path1"];
    return;
  }
  if (params["path1"] === undefined && params["path2"] !== undefined) {
    nextParams["path1"] = rawCol;
    return;
  }
  if (params["path"] === undefined) {
    nextParams["path"] = rawCol;
    return;
  }
  nextParams["path"] = rawCol;
  nextParams["value"] = params["path"];
  if (params["value"] === undefined) return;
  if (isNumericShiftedVal(params["value"])) {
    if (params["expectedVersion"] === undefined) {
      nextParams["expectedVersion"] = params["value"];
    }
  } else if (params["conditions"] === undefined) {
    nextParams["conditions"] = params["value"];
  } else if (params["expectedVersion"] === undefined) {
    nextParams["expectedVersion"] = params["conditions"];
    nextParams["conditions"] = params["value"];
  }
}

function shiftTrailingArgAfterValueOrMerge(
  params: Record<string, unknown>,
  nextParams: Record<string, unknown>,
  shiftedArg: unknown,
  allowDeepBoolean: boolean,
): void {
  if (shiftedArg === undefined) return;
  if (allowDeepBoolean && typeof shiftedArg === "boolean") {
    if (params["deep"] === undefined) {
      nextParams["deep"] = shiftedArg;
    }
    return;
  }
  if (isNumericShiftedVal(shiftedArg)) {
    if (params["expectedVersion"] === undefined) {
      nextParams["expectedVersion"] = shiftedArg;
    }
    return;
  }
  if (params["conditions"] === undefined && params["whereClause"] === undefined) {
    nextParams["conditions"] = shiftedArg;
  } else if (params["expectedVersion"] === undefined) {
    nextParams["expectedVersion"] = params["conditions"];
    nextParams["conditions"] = shiftedArg;
  }
}

function shiftFallbackTypedParam(
  params: Record<string, unknown>,
  nextParams: Record<string, unknown>,
  rawCol: unknown,
  classification: RawColPayloadClassification,
  pathsTargetKey: PathsTargetKey,
): void {
  if (classification.isRawColPathsLike) {
    const targetKey =
      pathsTargetKey === "selectPaths"
        ? "selectPaths"
        : pathsTargetKey === "path"
          ? "path"
          : "paths";
    if (params[targetKey] === undefined) nextParams[targetKey] = rawCol;
    return;
  }
  if (classification.isRawColWhereCondition || classification.isRawColCondArray) {
    if (params["conditions"] === undefined) nextParams["conditions"] = rawCol;
    return;
  }
  if (classification.isRawColFilterOrCondObj) {
    if (pathsTargetKey === "selectPaths" && params["filterPaths"] === undefined) {
      nextParams["filterPaths"] = rawCol;
    } else if (params["conditions"] === undefined) {
      nextParams["conditions"] = rawCol;
    }
    return;
  }
  if (classification.isRawColWhereClauseStr) {
    if (params["whereClause"] === undefined) nextParams["whereClause"] = rawCol;
    return;
  }
  if (classification.isRawColOutputFormatStr) {
    if (params["outputFormat"] === undefined) nextParams["outputFormat"] = rawCol;
    return;
  }
  const isIntOrNonString =
    rawCol !== undefined &&
    rawCol !== null &&
    (typeof rawCol !== "string" ||
      /^-?\d+$/.test(rawCol.trim().replace(/^["'`]|["'`]$/g, "").trim()));
  if (!isIntOrNonString) return;

  if (pathsTargetKey === "sampleSize") {
    if (params["sampleSize"] === undefined) nextParams["sampleSize"] = rawCol;
  } else if (
    pathsTargetKey === "expectedVersion" ||
    pathsTargetKey === "outputFormat"
  ) {
    if (params["expectedVersion"] === undefined) {
      nextParams["expectedVersion"] = rawCol;
    }
  } else if (params["limit"] === undefined) {
    nextParams["limit"] = rawCol;
  } else if (params["offset"] === undefined) {
    nextParams["offset"] = params["limit"];
    nextParams["limit"] = rawCol;
  }
}

export function applyDottedColumnShift(
  params: Record<string, unknown>,
  nextParams: Record<string, unknown>,
  rawCol: unknown,
  classification: RawColPayloadClassification,
  pathsTargetKey: PathsTargetKey,
): void {
  if (classification.isRawColSetsPayload) {
    shiftSetsPayloadParam(params, nextParams, rawCol);
    return;
  }
  if (typeof rawCol === "string" && rawCol.trim().startsWith("$")) {
    shiftDollarJsonPathParam(params, nextParams, rawCol, pathsTargetKey);
    return;
  }
  if (pathsTargetKey === "value" && rawCol !== undefined) {
    const shiftedAfterVal =
      params["value"] !== undefined ? params["value"] : params["path"];
    nextParams["value"] = rawCol;
    if (params["path"] !== undefined && params["value"] === undefined) {
      delete nextParams["path"];
    }
    shiftTrailingArgAfterValueOrMerge(params, nextParams, shiftedAfterVal, false);
    return;
  }
  if (pathsTargetKey === "mergeData" && rawCol !== undefined) {
    const shiftedAfterMerge = params["mergeData"];
    nextParams["mergeData"] = rawCol;
    shiftTrailingArgAfterValueOrMerge(params, nextParams, shiftedAfterMerge, true);
    return;
  }
  shiftFallbackTypedParam(params, nextParams, rawCol, classification, pathsTargetKey);
}
