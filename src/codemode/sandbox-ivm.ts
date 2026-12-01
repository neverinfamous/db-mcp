import type ivm from "isolated-vm";
import { buildSnakeCaseProxySnippet } from "./sandbox-ivm-console.js";
import {
  createPreparedIsolate,
  disposePrewarmedIsolate,
  type PrewarmedIsolate,
} from "./sandbox-ivm-prewarm.js";
import {
  buildRpcBindAllSnippet,
  buildRpcPreambleSnippet,
  buildWrappedSandboxCode,
  type RpcGroupEntry,
} from "./sandbox-ivm-scripts.js";
import type { SandboxResult, ApiBindings, ApiBindingFn } from "./types.js";

const MAX_LOGS = 1000;
const MAX_LOG_LENGTH = 1024;
// Security (CWE-400): Limit host tool calls and argument copy bytes per execution
const MAX_RPC_CALLS = 50;
const MAX_RPC_ARG_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_RPC_ARG_BYTES = 10 * 1024 * 1024;
const MAX_SANDBOX_ERROR_LENGTH = 16_384;
let pendingIsolateDisposals = 0;

export { disposePrewarmedIsolate, type PrewarmedIsolate };

export function getPendingIsolateDisposalCount(): number {
  return pendingIsolateDisposals;
}

export function prewarmIsolatedVmSlot(
  ivmLib: typeof ivm,
  memoryLimitMb: number,
): PrewarmedIsolate {
  return createPreparedIsolate(ivmLib, memoryLimitMb, MAX_LOGS, MAX_LOG_LENGTH);
}

interface RpcState {
  rpcCount: number;
  activeRpcCount: number;
  ended: boolean;
  onDrain: (() => void) | undefined;
}

function createDispatchReference(
  ivmLib: typeof ivm,
  dispatchMap: Map<string, ApiBindingFn>,
  rpcState: RpcState,
): ivm.Reference<unknown> {
  return new ivmLib.Reference(async (rpcId: string, args: unknown[]) => {
    if (rpcState.ended) {
      return {
        __ivmError: "Sandbox execution has ended; RPC calls are disabled.",
      };
    }
    if (++rpcState.rpcCount > MAX_RPC_CALLS) {
      await new Promise((r) => setTimeout(r, 0));
      return {
        __ivmError: `QuotaExceededError: Maximum number of host tool calls (${String(MAX_RPC_CALLS)}) exceeded (attempted call ${String(rpcState.rpcCount)}).`,
      };
    }
    const fn = dispatchMap.get(rpcId);
    if (fn === undefined) {
      return {
        __ivmError: `RPC_EXECUTION_ERROR: Unknown RPC method: ${rpcId}`,
      };
    }
    rpcState.activeRpcCount++;
    try {
      const safeArgs = Array.isArray(args) ? args : [];
      return await fn(...safeArgs);
    } catch (e) {
      await new Promise((r) => setTimeout(r, 0));
      return {
        __ivmError: `RPC_EXECUTION_ERROR: ${e instanceof Error ? e.message : String(e)}`,
      };
    } finally {
      rpcState.activeRpcCount--;
      if (rpcState.ended && rpcState.activeRpcCount <= 0 && rpcState.onDrain) {
        const drain = rpcState.onDrain;
        rpcState.onDrain = undefined;
        drain();
      }
    }
  });
}

function injectApiBindings(
  ivmLib: typeof ivm,
  context: ivm.Context,
  apiBindings: ApiBindings,
  supportsEvalClosure: boolean,
  refCleanup: ivm.Reference<unknown>[],
  rpcState: RpcState,
): void {
  const dispatchMap = new Map<string, ApiBindingFn>();
  const topLevelNames: string[] = [];
  const groupEntries: RpcGroupEntry[] = [];

  for (const [groupName, groupValue] of Object.entries(apiBindings)) {
    if (typeof groupValue === "function") {
      dispatchMap.set(groupName, groupValue);
      topLevelNames.push(groupName);
      continue;
    }
    if (typeof groupValue !== "object" || groupValue === null) continue;
    const methodNames: string[] = [];
    for (const [methodName, methodFn] of Object.entries(groupValue)) {
      if (typeof methodFn !== "function") continue;
      dispatchMap.set(`${groupName}.${methodName}`, methodFn);
      methodNames.push(methodName);
    }
    groupEntries.push({ groupName, methodNames });
  }

  const dispatchRef = createDispatchReference(ivmLib, dispatchMap, rpcState);
  refCleanup.push(dispatchRef);

  const preamble = buildRpcPreambleSnippet(
    MAX_RPC_CALLS,
    MAX_RPC_ARG_BYTES,
    MAX_TOTAL_RPC_ARG_BYTES,
  );
  const refAccessor = supportsEvalClosure ? "$0" : "__ivmDispatch";
  const bindScript =
    preamble +
    buildRpcBindAllSnippet(topLevelNames, groupEntries, refAccessor) +
    buildSnakeCaseProxySnippet();

  if (supportsEvalClosure) {
    context.evalClosureSync(bindScript, [dispatchRef]);
    return;
  }
  context.global.setSync("__ivm_dispatchRef", dispatchRef);
  context.evalSync(`
    (() => {
      const __ivmDispatch = globalThis.__ivm_dispatchRef;
      delete globalThis.__ivm_dispatchRef;
      ${bindScript}
    })();
  `);
}

function waitForPendingRpcs(
  rpcState: RpcState,
  maxWaitMs = 5_000,
): Promise<void> {
  if (rpcState.activeRpcCount <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      resolve();
    };
    const prevOnDrain = rpcState.onDrain;
    rpcState.onDrain = () => {
      prevOnDrain?.();
      finish();
    };
    const deadlineTimer = setTimeout(() => {
      if (rpcState.onDrain !== undefined) {
        rpcState.onDrain = prevOnDrain;
      }
      finish();
    }, maxWaitMs);
    deadlineTimer.unref();
  });
}

function releaseSafely(releasable: { release(): void } | undefined): void {
  try {
    releasable?.release();
  } catch {
    /* ignore */
  }
}

async function runScriptWithWallTimeout(
  script: ivm.Script,
  context: ivm.Context,
  effectiveTimeout: number,
): Promise<unknown> {
  const runPromise: Promise<unknown> = script.run(context, {
    timeout: effectiveTimeout,
    promise: true,
    copy: true,
  });
  runPromise.catch(() => {
    /* isolate disposal / timeout suppresses post-abort rejection */
  });
  let wallTimer: ReturnType<typeof setTimeout> | undefined;
  const wallTimeoutPromise = new Promise<never>((_, reject) => {
    wallTimer = setTimeout(() => {
      reject(
        new Error(
          `Script execution timed out after ${String(effectiveTimeout)}ms (wall-clock limit)`,
        ),
      );
    }, effectiveTimeout + 50);
    wallTimer.unref();
  });
  try {
    return await Promise.race([runPromise, wallTimeoutPromise]);
  } finally {
    clearTimeout(wallTimer);
  }
}

function measureIsolateMemoryMb(isolate: ivm.Isolate): number {
  try {
    if (
      "getHeapStatisticsSync" in isolate &&
      typeof isolate.getHeapStatisticsSync === "function"
    ) {
      const stats = isolate.getHeapStatisticsSync();
      if (
        typeof stats === "object" &&
        stats !== null &&
        "used_heap_size" in stats &&
        typeof stats.used_heap_size === "number"
      ) {
        return Math.round((stats.used_heap_size / (1024 * 1024)) * 100) / 100;
      }
    }
  } catch {
    // Isolate may already be disposed on fatal OOM
  }
  return 0;
}

function scheduleIsolateDisposal(
  rpcState: RpcState,
  wallTimedOut: boolean,
  refCleanup: ivm.Reference<unknown>[],
  logRef: ivm.Reference<unknown> | undefined,
  script: ivm.Script | undefined,
  context: ivm.Context | undefined,
  isolate: ivm.Isolate,
): void {
  let cleaned = false;
  let countedPending = false;
  const cleanupIsolate = (): void => {
    if (cleaned) return;
    cleaned = true;
    if (countedPending) {
      countedPending = false;
      pendingIsolateDisposals = Math.max(0, pendingIsolateDisposals - 1);
    }
    for (const ref of refCleanup) releaseSafely(ref);
    releaseSafely(logRef);
    releaseSafely(script);
    releaseSafely(context);
    try {
      isolate.dispose();
    } catch {
      /* ignore */
    }
  };
  if (rpcState.activeRpcCount > 0) {
    countedPending = true;
    pendingIsolateDisposals++;
    const forceTimer = setTimeout(cleanupIsolate, wallTimedOut ? 5_000 : 30_000);
    forceTimer.unref();
    rpcState.onDrain = () => {
      clearTimeout(forceTimer);
      cleanupIsolate();
    };
  } else {
    cleanupIsolate();
  }
}

function formatSandboxError(error: unknown): string {
  const rawErrorMsg = error instanceof Error ? error.message : String(error);
  return rawErrorMsg.length > MAX_SANDBOX_ERROR_LENGTH
    ? `${rawErrorMsg.slice(0, MAX_SANDBOX_ERROR_LENGTH)}... [TRUNCATED]`
    : rawErrorMsg;
}

function parseIsolateResult(rawResult: unknown): unknown {
  if (typeof rawResult !== "string") {
    return rawResult;
  }
  const parsed: unknown = JSON.parse(rawResult);
  return parsed;
}

export async function executeIsolatedVm(
  ivmLib: typeof ivm,
  code: string,
  apiBindings: ApiBindings,
  effectiveTimeout: number,
  memoryLimitMb: number,
  options?: {
    prewarmed?: PrewarmedIsolate | undefined;
    preTransformed?: boolean | undefined;
  },
): Promise<Omit<SandboxResult, "logs"> & { logs: string[] }> {
  let prepared: PrewarmedIsolate | undefined;
  let script: ivm.Script | undefined;
  const refCleanup: ivm.Reference<unknown>[] = [];
  const logs: string[] = [];
  const rpcState: RpcState = {
    rpcCount: 0,
    activeRpcCount: 0,
    ended: false,
    onDrain: undefined,
  };

  const startTime = performance.now();
  let result: unknown;
  let success = true;
  let errorMsg: string | undefined;
  let wallTimedOut = false;
  let memoryUsedMb = 0;

  try {
    prepared =
      options?.prewarmed ??
      createPreparedIsolate(ivmLib, memoryLimitMb, MAX_LOGS, MAX_LOG_LENGTH);
    prepared.logSink.logs = logs;
    injectApiBindings(
      ivmLib,
      prepared.context,
      apiBindings,
      prepared.supportsEvalClosure,
      refCleanup,
      rpcState,
    );

    script = prepared.isolate.compileScriptSync(
      buildWrappedSandboxCode(
        code,
        undefined,
        options?.preTransformed ?? false,
      ),
      {
        filename: `code-mode-${crypto.randomUUID()}.js`,
      },
    );
    result = parseIsolateResult(
      await runScriptWithWallTimeout(script, prepared.context, effectiveTimeout),
    );
  } catch (error: unknown) {
    success = false;
    errorMsg = formatSandboxError(error);
    wallTimedOut = errorMsg.includes("wall-clock limit");
  } finally {
    rpcState.ended = true;
    if (prepared !== undefined) {
      prepared.logSink.logs = null;
    }
    await waitForPendingRpcs(rpcState, wallTimedOut ? 50 : 5_000);
    if (prepared !== undefined) {
      memoryUsedMb = measureIsolateMemoryMb(prepared.isolate);
      scheduleIsolateDisposal(
        rpcState,
        wallTimedOut,
        refCleanup,
        prepared.logRef,
        script,
        prepared.context,
        prepared.isolate,
      );
    }
  }

  const endTime = performance.now();
  return {
    success,
    ...(success ? { result } : { error: errorMsg }),
    logs,
    metrics: {
      wallTimeMs: Math.round(endTime - startTime),
      cpuTimeMs: Math.round(endTime - startTime),
      memoryUsedMb,
    },
  };
}
