/**
 * db-mcp - Pre-Normalized Readonly Guard Carrier & Intent WeakMap
 *
 * Allows Code Mode hybrid readonly guards to pass already-normalized parameters
 * and pre-resolved PRAGMA settings intent directly into the inner bound method
 * and handler without double normalization, double schema parsing, or duplicate
 * `PRAGMA database_list` queries.
 */

import type { ResolvedPragmaSettingsIntent } from "../adapters/sqlite/tools/admin/pragma-intent.js";

export class PreNormalizedInvocation {
  constructor(
    readonly normalizedParams: unknown,
    readonly isRpcTrusted: boolean,
    readonly pragmaIntent?: ResolvedPragmaSettingsIntent,
  ) {}
}

const preResolvedPragmaIntentByParams = new WeakMap<
  object,
  ResolvedPragmaSettingsIntent
>();

export function attachPreResolvedPragmaIntent(
  params: unknown,
  intent: ResolvedPragmaSettingsIntent,
): void {
  if (typeof params === "object" && params !== null) {
    preResolvedPragmaIntentByParams.set(params, intent);
  }
}

export function consumePreResolvedPragmaIntent(
  params: unknown,
): ResolvedPragmaSettingsIntent | undefined {
  if (typeof params !== "object" || params === null) {
    return undefined;
  }
  const intent = preResolvedPragmaIntentByParams.get(params);
  if (intent !== undefined) {
    preResolvedPragmaIntentByParams.delete(params);
  }
  return intent;
}
