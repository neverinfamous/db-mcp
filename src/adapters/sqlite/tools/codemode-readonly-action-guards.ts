/**
 * db-mcp - Code Mode Specialized Readonly Action Guards
 *
 * Post-normalization + Dual-Schema Zod readonly guards for hybrid tools that
 * accept both read-only and mutating actions (`sqlite_wal`,
 * `sqlite_spatialite_index`, `sqlite_migration_rollback`).
 *
 * [INVARIANT] Guards MUST normalize positional/container arguments via the
 * exact `normalizeParams()` pipeline and validate with the handler's own Zod
 * `*ValidationSchema` so parameter smuggling (Map/Set/1-item tuples, positional
 * + trailing option overrides, alias precedence) can never diverge between the
 * readonly check and handler execution (eliminating pre-normalization TOCTOU).
 */

import { normalizeParams } from "../../../codemode/normalization/index.js";
import { isTrustedRpcInvocation } from "../../../codemode/api-binding-helpers.js";
import { PreNormalizedInvocation } from "../../../codemode/pre-normalized.js";
import { createReadonlyViolationResponse } from "../../../codemode/readonly-context.js";
import { unquoteIdentifier } from "../../../utils/identifiers.js";
import { isRecord } from "../../../utils/type-guards.js";
import { WalCodeModeValidationSchema } from "../schemas/admin.js";
import {
  isMapValue,
  isSetValue,
} from "../schemas/admin/backup-analyze-preprocess.js";
import { extractSafeAdminRecord } from "../schemas/admin/reindex-wal-preprocess.js";
import { MigrationRollbackCodeModeValidationSchema } from "../schemas/migration.js";
import { SpatialIndexCodeModeValidationSchema } from "../../sqlite-native/tools/spatialite/schemas.js";

export function createWalReadonlyGuard(
  methodName: string,
  originalMethod: ((...args: unknown[]) => Promise<unknown>) | undefined,
  fallbackGuard: (...args: unknown[]) => Promise<unknown>,
  groupName = "admin",
): (...args: unknown[]) => Promise<unknown> {
  return (...rawArgs: unknown[]) => {
    const isRpcTrusted = isTrustedRpcInvocation();
    let normalizedParams: unknown;
    try {
      normalizedParams = normalizeParams(methodName, rawArgs, groupName) ?? {};
    } catch {
      return Promise.resolve(createReadonlyViolationResponse(methodName));
    }

    const safeCandidate =
      isMapValue(normalizedParams) ||
      (isRecord(normalizedParams) &&
        !Array.isArray(normalizedParams) &&
        !isSetValue(normalizedParams))
        ? extractSafeAdminRecord(normalizedParams)
        : normalizedParams;

    const parsed = WalCodeModeValidationSchema.safeParse(safeCandidate);
    if (!parsed.success || parsed.data.action !== "status") {
      return Promise.resolve(createReadonlyViolationResponse(methodName));
    }

    if (originalMethod !== undefined) {
      return originalMethod(
        new PreNormalizedInvocation(normalizedParams, isRpcTrusted),
      );
    }
    return Promise.resolve(fallbackGuard(...rawArgs));
  };
}

export function createSpatialiteIndexReadonlyGuard(
  methodName: string,
  originalMethod: ((...args: unknown[]) => Promise<unknown>) | undefined,
  fallbackGuard: (...args: unknown[]) => Promise<unknown>,
  groupName = "geo",
): (...args: unknown[]) => Promise<unknown> {
  return (...rawArgs: unknown[]) => {
    const isRpcTrusted = isTrustedRpcInvocation();
    let normalizedParams: unknown;
    try {
      normalizedParams = normalizeParams(methodName, rawArgs, groupName) ?? {};
    } catch {
      return Promise.resolve(createReadonlyViolationResponse(methodName));
    }

    const parsed = SpatialIndexCodeModeValidationSchema.safeParse(normalizedParams);
    if (!parsed.success) {
      return Promise.resolve(createReadonlyViolationResponse(methodName));
    }

    const rawAction = parsed.data.action ?? "create";
    const normalizedAction = unquoteIdentifier(rawAction.trim())
      .trim()
      .toLowerCase();
    if (normalizedAction !== "check") {
      return Promise.resolve(createReadonlyViolationResponse(methodName));
    }

    if (originalMethod !== undefined) {
      return originalMethod(
        new PreNormalizedInvocation(normalizedParams, isRpcTrusted),
      );
    }
    return Promise.resolve(fallbackGuard(...rawArgs));
  };
}

export function createMigrationRollbackReadonlyGuard(
  methodName: string,
  originalMethod: ((...args: unknown[]) => Promise<unknown>) | undefined,
  fallbackGuard: (...args: unknown[]) => Promise<unknown>,
  groupName = "migration",
): (...args: unknown[]) => Promise<unknown> {
  return (...rawArgs: unknown[]) => {
    const isRpcTrusted = isTrustedRpcInvocation();
    let normalizedParams: unknown;
    try {
      normalizedParams = normalizeParams(methodName, rawArgs, groupName) ?? {};
    } catch {
      return Promise.resolve(createReadonlyViolationResponse(methodName));
    }

    const parsed =
      MigrationRollbackCodeModeValidationSchema.safeParse(normalizedParams);
    if (!parsed.success || parsed.data.dryRun !== true) {
      return Promise.resolve(createReadonlyViolationResponse(methodName));
    }

    if (originalMethod !== undefined) {
      return originalMethod(
        new PreNormalizedInvocation(normalizedParams, isRpcTrusted),
      );
    }
    return Promise.resolve(fallbackGuard(...rawArgs));
  };
}
