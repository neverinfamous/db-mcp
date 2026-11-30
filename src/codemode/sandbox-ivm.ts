import type ivm from "isolated-vm";
import {
  buildIsolateConsoleScriptBody,
  buildRpcPreambleSnippet,
  buildRpcWrapperSnippet,
  buildWrappedSandboxCode,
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

export function getPendingIsolateDisposalCount(): number {
  return pendingIsolateDisposals;
}

interface RpcState {
  rpcCount: number;
  activeRpcCount: number;
  ended: boolean;
  onDrain?: () => void;
}

function formatConsoleArg(arg: unknown): string {
  if (typeof arg !== "object" || arg === null) {
    return String(arg);
  }
  try {
    return JSON.stringify(arg);
  } catch {
    return Object.prototype.toString.call(arg);
  }
}

function setupIsolateConsole(
  ivmLib: typeof ivm,
  context: ivm.Context,
  logs: string[],
  supportsEvalClosure: boolean,
): ivm.Reference<unknown> {
  const TRUNC_SUFFIX = "... [TRUNCATED]";
  const consoleBody = buildIsolateConsoleScriptBody(MAX_LOGS, MAX_LOG_LENGTH);
  const logRef = new ivmLib.Reference((level: string, ...args: unknown[]) => {
    if (logs.length >= MAX_LOGS) return;
    const msg = args.map((a) => formatConsoleArg(a)).join(" ");
    const alreadyTruncatedInIsolate =
      args.length === 1 &&
      typeof args[0] === "string" &&
      args[0].endsWith(TRUNC_SUFFIX) &&
      args[0].length <= MAX_LOG_LENGTH + TRUNC_SUFFIX.length;
    const truncatedMsg = alreadyTruncatedInIsolate
      ? msg
      : msg.length > MAX_LOG_LENGTH
        ? msg.substring(0, MAX_LOG_LENGTH) + TRUNC_SUFFIX
        : msg;
    logs.push(level === "LOG" ? truncatedMsg : `[${level}] ${truncatedMsg}`);
  });

  if (supportsEvalClosure) {
    context.evalClosureSync(`const __logRef = $0;\n${consoleBody}`, [logRef]);
  } else {
    context.global.setSync("__ivm_logRef", logRef);
    context.evalSync(`
      (() => {
        const __logRef = globalThis.__ivm_logRef;
        delete globalThis.__ivm_logRef;
        ${consoleBody}
      })();
    `);
  }
  return logRef;
}

function createRpcReference(
  ivmLib: typeof ivm,
  fn: ApiBindingFn,
  rpcState: RpcState,
): ivm.Reference<unknown> {
  return new ivmLib.Reference(async (...args: unknown[]) => {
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
    rpcState.activeRpcCount++;
    try {
      return await fn(...args);
    } catch (e) {
      await new Promise((r) => setTimeout(r, 0));
      return {
        __ivmError: `RPC_EXECUTION_ERROR: ${e instanceof Error ? e.message : String(e)}`,
      };
    } finally {
      rpcState.activeRpcCount--;
      if (rpcState.ended && rpcState.activeRpcCount <= 0 && rpcState.onDrain) {
        const drain = rpcState.onDrain;
        delete rpcState.onDrain;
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
  // Inject apiBindings inside lexical closures so zero ivm.Reference handles remain on globalThis
  const closureRefs: ivm.Reference<unknown>[] = [];
  let batchedClosureBody = buildRpcPreambleSnippet(
    MAX_RPC_CALLS,
    MAX_RPC_ARG_BYTES,
    MAX_TOTAL_RPC_ARG_BYTES,
  );

  const registerRpc = (
    targetExpr: string,
    fn: ApiBindingFn,
    isJsonValidMethod: boolean,
  ): void => {
    const fnRef = createRpcReference(ivmLib, fn, rpcState);
    refCleanup.push(fnRef);
    const refIdx = closureRefs.length;
    closureRefs.push(fnRef);
    const refAccessor = supportsEvalClosure
      ? `$${String(refIdx)}`
      : `__refs[${String(refIdx)}]`;
    batchedClosureBody += buildRpcWrapperSnippet(
      targetExpr,
      refAccessor,
      isJsonValidMethod,
    );
  };

  for (const [groupName, groupValue] of Object.entries(apiBindings)) {
    if (typeof groupValue === "function") {
      registerRpc(
        `globalThis.sqlite[${JSON.stringify(groupName)}]`,
        groupValue,
        false,
      );
      continue;
    }
    if (typeof groupValue !== "object" || groupValue === null) continue;
    batchedClosureBody += `globalThis.sqlite[${JSON.stringify(groupName)}] = Object.create(null);\n`;
    for (const [methodName, methodFn] of Object.entries(groupValue)) {
      if (typeof methodFn !== "function") continue;
      registerRpc(
        `globalThis.sqlite[${JSON.stringify(groupName)}][${JSON.stringify(methodName)}]`,
        methodFn,
        groupName === "json" && methodName === "valid",
      );
    }
  }

  if (batchedClosureBody.length === 0) return;
  if (supportsEvalClosure) {
    context.evalClosureSync(batchedClosureBody, closureRefs);
    return;
  }
  for (let i = 0; i < closureRefs.length; i++) {
    context.global.setSync(`__ivm_ref_${String(i)}`, closureRefs[i]);
  }
  const collectScript = closureRefs
    .map(
      (_, i) =>
        `(() => { const r = globalThis.__ivm_ref_${String(i)}; delete globalThis.__ivm_ref_${String(i)}; return r; })()`,
    )
    .join(", ");
  context.evalSync(
    `(() => { const __refs = [${collectScript}];\n${batchedClosureBody}\n})();`,
  );
}

function installSnakeCaseProxy(context: ivm.Context): void {
  context.evalSync(`
    (() => {
      const LocalProxy = globalThis.Proxy;
      const call = Function.prototype.call;
      const charCodeAt = call.bind(String.prototype.charCodeAt);
      const strSlice = call.bind(String.prototype.slice);
      const fromCharCode = String.fromCharCode;
      const reflectGet = Reflect.get;
      const toCamel = (s) => {
        let out = "";
        let i = 0;
        const len = s.length;
        while (i < len) {
          const ch = charCodeAt(s, i);
          if (ch === 95 && i + 1 < len) {
            const next = charCodeAt(s, i + 1);
            if (next >= 97 && next <= 122) {
              out += fromCharCode(next - 32);
              i += 2;
              continue;
            }
          }
          out += strSlice(s, i, i + 1);
          i++;
        }
        return out;
      };
      const proxyHandler = {
        get(target, prop, receiver) {
          if (typeof prop === "string" && !(prop in target)) {
            const camelProp = toCamel(prop);
            if (camelProp in target) {
              return reflectGet(target, camelProp, receiver);
            }
          }
          return reflectGet(target, prop, receiver);
        }
      };
      if (typeof LocalProxy === "function") {
        globalThis.sqlite = new LocalProxy(globalThis.sqlite, proxyHandler);
        for (const key of Object.keys(globalThis.sqlite)) {
          if (typeof globalThis.sqlite[key] === "object" && globalThis.sqlite[key] !== null) {
            globalThis.sqlite[key] = new LocalProxy(globalThis.sqlite[key], proxyHandler);
          }
        }
        try {
          globalThis.Proxy = undefined;
        } catch {
          // ignore
        }
      }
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
  const deadline = Date.now() + maxWaitMs;
  return new Promise((resolve) => {
    const check = (): void => {
      if (rpcState.activeRpcCount <= 0 || Date.now() >= deadline) {
        resolve();
        return;
      }
      const next = setTimeout(check, 10);
      next.unref();
    };
    const initial = setTimeout(check, 10);
    initial.unref();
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
): Promise<Omit<SandboxResult, "logs"> & { logs: string[] }> {
  const isolate = new ivmLib.Isolate({ memoryLimit: memoryLimitMb });
  let context: ivm.Context | undefined;
  let logRef: ivm.Reference<unknown> | undefined;
  let script: ivm.Script | undefined;
  const refCleanup: ivm.Reference<unknown>[] = [];
  const logs: string[] = [];
  const rpcState: RpcState = { rpcCount: 0, activeRpcCount: 0, ended: false };

  const startTime = performance.now();
  let result: unknown;
  let success = true;
  let errorMsg: string | undefined;
  let wallTimedOut = false;
  let memoryUsedMb: number;

  try {
    context = isolate.createContextSync();
    const jail = context.global;
    jail.setSync("global", jail.derefInto());

    const supportsEvalClosure =
      "evalClosureSync" in context &&
      typeof context.evalClosureSync === "function";
    logRef = setupIsolateConsole(ivmLib, context, logs, supportsEvalClosure);
    injectApiBindings(
      ivmLib,
      context,
      apiBindings,
      supportsEvalClosure,
      refCleanup,
      rpcState,
    );
    installSnakeCaseProxy(context);

    script = isolate.compileScriptSync(buildWrappedSandboxCode(code), {
      filename: `code-mode-${crypto.randomUUID()}.js`,
    });
    result = parseIsolateResult(
      await runScriptWithWallTimeout(script, context, effectiveTimeout),
    );
  } catch (error: unknown) {
    success = false;
    errorMsg = formatSandboxError(error);
    wallTimedOut = errorMsg.includes("wall-clock limit");
  } finally {
    rpcState.ended = true;
    await waitForPendingRpcs(rpcState, wallTimedOut ? 50 : 5_000);
    memoryUsedMb = measureIsolateMemoryMb(isolate);
    scheduleIsolateDisposal(
      rpcState,
      wallTimedOut,
      refCleanup,
      logRef,
      script,
      context,
      isolate,
    );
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
