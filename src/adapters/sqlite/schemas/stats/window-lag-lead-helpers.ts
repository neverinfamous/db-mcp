import { appendOrderDirection } from "./helpers.js";
import { isUnsetIdent } from "./percentile-corr-coercion.js";
import { WINDOW_DIRECTION_REGEX } from "./window-row-number-direct-preprocess.js";
import { isLagLeadOrderModifier } from "./window-lag-lead-coercion.js";

export function applyLagLeadOrderModifiers(preObj: Record<string, unknown>): void {
  if (isLagLeadOrderModifier(preObj["direction"])) {
    if (isUnsetIdent(preObj["orderDirection"])) {
      preObj["orderDirection"] = preObj["direction"];
    }
    Reflect.deleteProperty(preObj, "direction");
  }
  if (isLagLeadOrderModifier(preObj["dir"])) {
    if (
      isUnsetIdent(preObj["orderDirection"]) &&
      isUnsetIdent(preObj["sortOrder"])
    ) {
      preObj["orderDirection"] = preObj["dir"];
    }
    Reflect.deleteProperty(preObj, "dir");
  }
}

export function resolveLagLeadOrderDirAndNullables(
  obj: Record<string, unknown>,
): void {
  let resolvedOrderDir: unknown;
  let invalidOrderDir: unknown;
  for (const orderDirKey of ["orderDirection", "sortOrder"] as const) {
    const dv = obj[orderDirKey];
    if (dv !== undefined && dv !== null) {
      if (typeof dv !== "string") {
        invalidOrderDir ??= dv;
      } else {
        const trimmed = dv.trim();
        const clean = trimmed.replace(/^["'`]|["'`]$/g, "").trim();
        if (trimmed !== "" && !WINDOW_DIRECTION_REGEX.test(clean)) {
          invalidOrderDir ??= trimmed;
        } else if (clean !== "") {
          resolvedOrderDir ??= clean;
        }
      }
    }
    Reflect.deleteProperty(obj, orderDirKey);
  }
  if (invalidOrderDir !== undefined) {
    obj["orderDirection"] = invalidOrderDir;
  } else if (resolvedOrderDir !== undefined) {
    if (!isUnsetIdent(obj["orderBy"])) {
      obj["orderBy"] = appendOrderDirection(obj["orderBy"], resolvedOrderDir);
    } else {
      obj["orderDirection"] = resolvedOrderDir;
    }
  }

  if (
    typeof obj["partitionBy"] === "string" &&
    obj["partitionBy"].trim() === ""
  ) {
    Reflect.deleteProperty(obj, "partitionBy");
  }
  for (const k of [
    "direction",
    "offset",
    "partitionBy",
    "selectColumns",
    "whereClause",
    "conditions",
    "limit",
    "pageOffset",
  ]) {
    if (obj[k] === null) Reflect.deleteProperty(obj, k);
  }
}
