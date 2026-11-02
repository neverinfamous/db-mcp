/**
 * db-mcp - Code Mode Normalization Shared Types
 *
 * Shared state and function signatures for positional and named
 * parameter normalization across tool groups.
 */

export interface PositionalNormalizationState {
  args: unknown[];
  effectiveParamMapping: string[];
  result: Record<string, unknown>;
}

export type PositionalNormalizerFn = (
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
) => Record<string, unknown> | undefined;
