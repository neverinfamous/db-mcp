import type ivm from "isolated-vm";
import {
  createPreparedIsolate,
  disposePrewarmedIsolate,
  type PrewarmedIsolate,
} from "./sandbox-ivm-prewarm.js";
import {
  buildWrappedSandboxCode,
  type RpcGroupEntry,
} from "./sandbox-ivm-scripts.js";
import { runWithTrustedRpcInvocation } from "./api-binding-helpers.js";
import type { SandboxResult, ApiBindings, ApiBindingFn } from "./types.js";

const MAX_LOGS = 1000;
const MAX_LOG_LENGTH = 1024;
// Security (CWE-400): Limit host tool calls and argument copy bytes per execution
const MAX_RPC_CALLS = 50;
const MAX_RPC_ARG_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_RPC_ARG_BYTES = 10 * 1024 * 1024;
const MAX_SANDBOX_ERROR_LENGTH = 16_384;
let pendingIsolateDisposals = 0, isolateScriptSeq = 0;

export { disposePrewarmedIsolate, type PrewarmedIsolate };

export function getPendingIsolateDisposalCount(): number {
  return pendingIsolateDisposals;
}

export function prewarmIsolatedVmSlot(
  ivmLib: typeof ivm,
  memoryLimitMb: number,
): PrewarmedIsolate {
  return createPreparedIsolate(
    ivmLib,
    memoryLimitMb,
    MAX_LOGS,
    MAX_LOG_LENGTH,
    MAX_RPC_CALLS,
    MAX_RPC_ARG_BYTES,
    MAX_TOTAL_RPC_ARG_BYTES,
  );
}

interface RpcState {
  rpcCount: number;
  activeRpcCount: number;
  ended: boolean;
  onDrain: (() => void) | undefined;
}

function createDispatchReference(
  ivmLib: typeof ivm,
  lookup: (rpcId: string) => ApiBindingFn | undefined,
  rpcState: RpcState,
): ivm.Reference<unknown> {
  return new ivmLib.Reference(async (rpcId: string, args: unknown[]) => {
    if (rpcState.ended) {
      return {
        __ivmError: "Sandbox execution has ended; RPC calls are disabled.",
      };
    }
    if (++rpcState.rpcCount > MAX_RPC_CALLS) {
      await new Promise((r) => setTimeout(r, 0)); // [INVARIANT]: Yield macrotask before returning __ivmError across isolated-vm Reference boundary.
      return {
        __ivmError: `QuotaExceededError: Maximum number of host tool calls (${String(MAX_RPC_CALLS)}) exceeded (attempted call ${String(rpcState.rpcCount)}).`,
      };
    }
    const fn = lookup(rpcId);
    if (fn === undefined) {
      return {
        __ivmError: `RPC_EXECUTION_ERROR: Unknown RPC method: ${rpcId}`,
      };
    }
    rpcState.activeRpcCount++;
    try {
      const safeArgs = Array.isArray(args) ? args : [];
      return await runWithTrustedRpcInvocation(() => fn(...safeArgs));
    } catch (e) {
      await new Promise((r) => setTimeout(r, 0)); // [INVARIANT]: Yield macrotask before returning __ivmError across isolated-vm Reference boundary.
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

const rpcMetaJsonCache = new WeakMap<ApiBindings, string>();
const lazyRpcResolverCache = new WeakMap<
  ApiBindings,
  (rpcId: string) => ApiBindingFn | undefined
>();

export function attachPreparedRpcMetaJson(
  bindings: ApiBindings,
  metaJson: string,
): void {
  rpcMetaJsonCache.set(bindings, metaJson);
}

/**
 * Attach pre-serialized isolate binding metadata and a lazy per-RPC resolver so
 * injectApiBindings skips iterating and allocating unused method closures.
 */
export function attachPreparedRpcDispatcher(
  bindings: ApiBindings,
  metaJson: string,
  resolver: (rpcId: string) => ApiBindingFn | undefined,
): void {
  rpcMetaJsonCache.set(bindings, metaJson);
  lazyRpcResolverCache.set(bindings, resolver);
}

function bindDispatchToIsolate(
  context: ivm.Context,
  supportsEvalClosure: boolean,
  dispatchRef: ivm.Reference<unknown>,
  metaJson: string,
): void {
  if (supportsEvalClosure) {
    context.evalClosureSync("globalThis.__ivmBindSqlite($0, $1);", [
      dispatchRef,
      metaJson,
    ]);
    return;
  }
  context.global.setSync("__ivm_dispatchRef", dispatchRef);
  context.global.setSync("__ivm_bindMeta", metaJson);
  context.evalSync(
    "globalThis.__ivmBindSqlite(globalThis.__ivm_dispatchRef, globalThis.__ivm_bindMeta); delete globalThis.__ivm_dispatchRef; delete globalThis.__ivm_bindMeta;",
  );
}

function hasAnyOwnKey(obj: object): boolean {
  for (const k in obj) {
    if (Object.hasOwn(obj, k)) return true;
  }
  return false;
}

function resolveApiBinding(
  apiBindings: ApiBindings,
  id: string,
): ApiBindingFn | undefined {
  const dotIdx = id.indexOf(".");
  if (dotIdx === -1) {
    const fn = Object.hasOwn(apiBindings, id) ? apiBindings[id] : undefined;
    return typeof fn === "function" ? fn : undefined;
  }
  const groupName = id.slice(0, dotIdx);
  const group = Object.hasOwn(apiBindings, groupName)
    ? apiBindings[groupName]
    : undefined;
  if (typeof group !== "object" || group === null) return undefined;
  const methodName = id.slice(dotIdx + 1);
  const fn = Object.hasOwn(group, methodName) ? group[methodName] : undefined;
  return typeof fn === "function" ? fn : undefined;
}

function injectApiBindings(
  ivmLib: typeof ivm,
  context: ivm.Context,
  apiBindings: ApiBindings,
  supportsEvalClosure: boolean,
  refCleanup: ivm.Reference<unknown>[],
  rpcState: RpcState,
): void {
  const preparedResolver = lazyRpcResolverCache.get(apiBindings);
  const preparedMetaJson = rpcMetaJsonCache.get(apiBindings);
  if (preparedResolver !== undefined && preparedMetaJson !== undefined) {
    const dispatchRef = createDispatchReference(ivmLib, preparedResolver, rpcState);
    refCleanup.push(dispatchRef);
    bindDispatchToIsolate(context, supportsEvalClosure, dispatchRef, preparedMetaJson);
    return;
  }

  if (preparedMetaJson !== undefined && hasAnyOwnKey(apiBindings)) {
    const dispatchRef = createDispatchReference(
      ivmLib,
      (id) => resolveApiBinding(apiBindings, id),
      rpcState,
    );
    refCleanup.push(dispatchRef);
    bindDispatchToIsolate(context, supportsEvalClosure, dispatchRef, preparedMetaJson);
    return;
  }

  const dispatchMap = new Map<string, ApiBindingFn>();
  let metaJson = preparedMetaJson;
  const topLevelNames: string[] | null = metaJson === undefined ? [] : null;
  const groupEntries: RpcGroupEntry[] | null = metaJson === undefined ? [] : null;

  for (const [groupName, groupValue] of Object.entries(apiBindings)) {
    if (typeof groupValue === "function") {
      dispatchMap.set(groupName, groupValue);
      topLevelNames?.push(groupName);
      continue;
    }
    if (typeof groupValue !== "object" || groupValue === null) continue;
    const methodNames: string[] | null = groupEntries !== null ? [] : null;
    for (const [methodName, methodFn] of Object.entries(groupValue)) {
      if (typeof methodFn !== "function") continue;
      dispatchMap.set(`${groupName}.${methodName}`, methodFn);
      methodNames?.push(methodName);
    }
    if (groupEntries !== null && methodNames !== null) {
      groupEntries.push({ groupName, methodNames });
    }
  }

  if (dispatchMap.size === 0) {
    return;
  }

  if (metaJson === undefined) {
    metaJson = JSON.stringify({
      t: topLevelNames ?? [],
      g: groupEntries ?? [],
    });
    rpcMetaJsonCache.set(apiBindings, metaJson);
  }

  const dispatchRef = createDispatchReference(
    ivmLib,
    (id) => dispatchMap.get(id),
    rpcState,
  );
  refCleanup.push(dispatchRef);
  bindDispatchToIsolate(context, supportsEvalClosure, dispatchRef, metaJson);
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

function parseIsolateResult(rawResult: unknown): { value: unknown; bytes?: number } {
  if (typeof rawResult !== "string") {
    return { value: rawResult };
  }
  return { value: JSON.parse(rawResult) as unknown, bytes: Buffer.byteLength(rawResult, "utf8") };
}

async function finalizeIsolatedVmExecution(
  prepared: PrewarmedIsolate | undefined,
  script: ivm.Script | undefined,
  refCleanup: ivm.Reference<unknown>[],
  rpcState: RpcState,
  wallTimedOut: boolean,
): Promise<number> {
  rpcState.ended = true;
  if (prepared !== undefined) {
    prepared.logSink.logs = null;
  }
  await waitForPendingRpcs(rpcState, wallTimedOut ? 50 : 5_000);
  if (prepared === undefined) {
    return 0;
  }
  const memoryUsedMb = measureIsolateMemoryMb(prepared.isolate);
  scheduleIsolateDisposal(
    rpcState,
    wallTimedOut,
    refCleanup,
    prepared.logRef,
    script,
    prepared.context,
    prepared.isolate,
  );
  return memoryUsedMb;
}

const createRpcState = (): RpcState => ({
  rpcCount: 0,
  activeRpcCount: 0,
  ended: false,
  onDrain: undefined,
});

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
  const rpcState = createRpcState();

  const startTime = performance.now();
  let result: unknown;
  let rawResultBytes: number | undefined;
  let success = true;
  let errorMsg: string | undefined;
  let wallTimedOut = false;
  let memoryUsedMb: number;

  try {
    prepared =
      options?.prewarmed ??
      createPreparedIsolate(
        ivmLib,
        memoryLimitMb,
        MAX_LOGS,
        MAX_LOG_LENGTH,
        MAX_RPC_CALLS,
        MAX_RPC_ARG_BYTES,
        MAX_TOTAL_RPC_ARG_BYTES,
      );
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
      { filename: `code-mode-${String(++isolateScriptSeq)}.js` },
    );
    const parsed = parseIsolateResult(
      await runScriptWithWallTimeout(script, prepared.context, effectiveTimeout),
    );
    ({ value: result, bytes: rawResultBytes } = parsed);
  } catch (error: unknown) {
    success = false;
    errorMsg = formatSandboxError(error);
    wallTimedOut = errorMsg.includes("wall-clock limit");
  } finally {
    memoryUsedMb = await finalizeIsolatedVmExecution(
      prepared,
      script,
      refCleanup,
      rpcState,
      wallTimedOut,
    );
  }

  const wallTimeMs = Math.round(performance.now() - startTime);
  return {
    success,
    ...(success ? { result, ...(rawResultBytes !== undefined ? { rawResultBytes } : {}) } : { error: errorMsg }),
    logs,
    metrics: { wallTimeMs, cpuTimeMs: wallTimeMs, memoryUsedMb },
  };
}
