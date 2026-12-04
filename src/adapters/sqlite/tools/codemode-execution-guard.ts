import type { ApiBindingFn, ApiBindings, SandboxResult } from "../../../codemode/types.js";
import type { CodeModeSecurityManager } from "../../../codemode/security.js";
import type { SqliteAdapter } from "../sqlite-adapter.js";
import { getNativeDatabase, rollbackNativeTransaction } from "../native-db.js";
import { logger } from "../../../utils/logger/index.js";
import { redactString } from "../../../utils/redaction.js";
import { ErrorCategory, TimeoutError, formatHandlerError } from "../../../utils/errors/index.js";

export function tryGetTransactionState(adapter: SqliteAdapter): boolean {
  try {
    return getNativeDatabase(adapter)?.inTransaction ?? false;
  } catch {
    return false;
  }
}

export function rollbackLeakedTransaction(
  adapter: SqliteAdapter,
  wasInTransaction: boolean,
  warningMessage: string,
): void {
  try {
    const nativeDb = getNativeDatabase(adapter);
    if (nativeDb && !wasInTransaction && nativeDb.inTransaction) {
      logger.warn(warningMessage, {
        module: "CODEMODE" as const,
        operation: "executeCode",
      });
      rollbackNativeTransaction(adapter);
    }
  } catch (err: unknown) {
    logger.error("Failed to rollback leaked transaction", {
      module: "CODEMODE" as const,
      operation: "executeCode",
      error: new Error(redactString(err instanceof Error ? err.message : String(err))),
    });
  }
}

export function scheduleLateDrainRollback(
  adapter: SqliteAdapter,
  abortState: ExecutionAbortState,
  wasInTransaction: boolean,
): void {
  if (abortState.inFlight > 0 && !wasInTransaction) {
    abortState.onDrain = () => {
      rollbackLeakedTransaction(
        adapter,
        wasInTransaction,
        "Code Mode drained late RPC with leaked transaction. Automatically rolling back.",
      );
    };
  }
}

export interface ExecutionAbortState {
  aborted: boolean;
  inFlight: number;
  onDrain?: (() => void) | undefined;
}

export function wrapSingleApiBinding(
  origFn: ApiBindingFn,
  abortState: ExecutionAbortState,
): ApiBindingFn {
  return (...args: unknown[]): Promise<unknown> => {
    if (abortState.aborted) {
      return Promise.resolve(
        formatHandlerError(
          new TimeoutError("Code execution timed out", "CODEMODE_TIMEOUT"),
        ),
      );
    }
    abortState.inFlight++;
    // Invoke origFn synchronously so runWithTrustedRpcInvocation()'s stack depth
    // stays active on entry, avoiding microtask bypass of hasForbiddenKeyFast.
    let resultPromise: Promise<unknown>;
    try {
      resultPromise = Promise.resolve(origFn(...args));
    } catch (err: unknown) {
      resultPromise = Promise.reject(
        err instanceof Error ? err : new Error(String(err)),
      );
    }
    return resultPromise.finally(() => {
      abortState.inFlight--;
      if (abortState.aborted && abortState.inFlight === 0 && abortState.onDrain) {
        const cb = abortState.onDrain;
        abortState.onDrain = undefined;
        cb();
      }
    });
  };
}

/**
 * Wrap every Code Mode host API method with an execution-lifetime abort guard
 * so queued/late RPC callbacks cannot run after timeout or completion.
 */
export function wrapBindingsWithExecutionAbort(
  bindings: ApiBindings,
  abortState: ExecutionAbortState,
): ApiBindings {
  const out: ApiBindings = {};
  for (const [groupKey, groupVal] of Object.entries(bindings)) {
    if (typeof groupVal === "function") {
      out[groupKey] = wrapSingleApiBinding(groupVal, abortState);
      continue;
    }
    const wrappedGroup: Record<string, ApiBindingFn> = {};
    for (const [methodKey, methodFn] of Object.entries(groupVal)) {
      if (typeof methodFn === "function") {
        wrappedGroup[methodKey] = wrapSingleApiBinding(methodFn, abortState);
      }
    }
    out[groupKey] = wrappedGroup;
  }
  return out;
}

export function estimateResultTokens(sanitizedResult: unknown): number {
  if (sanitizedResult === undefined) {
    return 0;
  }
  try {
    const json = JSON.stringify(sanitizedResult);
    return Math.ceil(Buffer.byteLength(json, "utf8") / 4);
  } catch {
    return 0;
  }
}

export function formatExecuteCodeOutcome(
  sec: CodeModeSecurityManager,
  result: SandboxResult,
  sanitizedResult: unknown,
  tokenEstimate: number,
): Record<string, unknown> {
  return {
    success: result.success,
    result: sanitizedResult,
    error: result.error ? sec.sanitizeErrorText(result.error) : undefined,
    ...(result.success
      ? {}
      : {
          code: "CODEMODE_EXECUTION_ERROR",
          category: ErrorCategory.INTERNAL,
          recoverable: false,
          suggestion:
            "Check your code for syntax errors, infinite loops, or invalid operations.",
        }),
    consoleOutput:
      result.logs === undefined
        ? undefined
        : result.logs.length === 0
          ? []
          : sec.sanitizeLogList(result.logs),
    metrics: {
      ...result.metrics,
      tokenEstimate,
    },
  };
}
