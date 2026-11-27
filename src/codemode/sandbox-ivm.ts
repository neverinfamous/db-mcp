import type ivm from "isolated-vm";
import { transformAutoReturn } from "./auto-return.js";
import type { SandboxResult, ApiBindings, ApiBindingFn } from "./types.js";

const MAX_LOGS = 1000;
const MAX_LOG_LENGTH = 1024;
// Security (CWE-400): Limit host tool calls per execution to prevent
// malicious code from flooding the host via rapid RPC requests.
const MAX_RPC_CALLS = 50;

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

const ISOLATE_CONSOLE_SCRIPT_BODY = `
  let __consoleSealed = false;
  Object.defineProperty(globalThis, '__ivmSealConsole', { value: () => { __consoleSealed = true; }, enumerable: false, configurable: true, writable: false });
  const __safeLogArg = (a) => {
    if (typeof a === 'function') return '[Function]';
    if (typeof a === 'symbol') return String(a);
    if (typeof a === 'bigint') return String(a) + 'n';
    return a;
  };
  const __emitLog = (level, args) => {
    if (__consoleSealed) return;
    try {
      __logRef.applyIgnored(undefined, [level, ...args.map(__safeLogArg)], { arguments: { copy: true } });
    } catch {
      __logRef.applyIgnored(undefined, [level, ...args.map((a) => { try { return String(a); } catch { return '[Unserializable]'; } })], { arguments: { copy: true } });
    }
  };
  globalThis.console = {
    log: (...args) => __emitLog('LOG', args),
    error: (...args) => __emitLog('ERROR', args),
    warn: (...args) => __emitLog('WARN', args),
    info: (...args) => __emitLog('INFO', args),
    debug: (...args) => __emitLog('DEBUG', args)
  };
  globalThis.sqlite = Object.create(null);
  for (const __proto of [
    Function.prototype,
    Object.getPrototypeOf(async function () {}),
    Object.getPrototypeOf(function* () {}),
    Object.getPrototypeOf(async function* () {}),
  ]) {
    try {
      Object.defineProperty(__proto, 'constructor', {
        value: undefined,
        writable: false,
        configurable: false,
      });
    } catch {
      // Ignore non-configurable prototypes
    }
  }
`;

function setupIsolateConsole(
  ivmLib: typeof ivm,
  context: ivm.Context,
  logs: string[],
  supportsEvalClosure: boolean,
): ivm.Reference<unknown> {
  const logRef = new ivmLib.Reference((level: string, ...args: unknown[]) => {
    if (logs.length >= MAX_LOGS) return;
    const msg = args.map((a) => formatConsoleArg(a)).join(" ");
    const truncatedMsg =
      msg.length > MAX_LOG_LENGTH
        ? msg.substring(0, MAX_LOG_LENGTH) + "... [TRUNCATED]"
        : msg;
    logs.push(level === "LOG" ? truncatedMsg : `[${level}] ${truncatedMsg}`);
  });

  if (supportsEvalClosure) {
    context.evalClosureSync(
      `const __logRef = $0;\n${ISOLATE_CONSOLE_SCRIPT_BODY}`,
      [logRef],
    );
  } else {
    context.global.setSync("__ivm_logRef", logRef);
    context.evalSync(`
      (() => {
        const __logRef = globalThis.__ivm_logRef;
        delete globalThis.__ivm_logRef;
        ${ISOLATE_CONSOLE_SCRIPT_BODY}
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

function buildRpcWrapperSnippet(
  targetExpr: string,
  refAccessor: string,
  isJsonValidMethod: boolean,
): string {
  const jsonValidFallback = isJsonValidMethod
    ? `return { success: true, valid: false, message: "Invalid JSON: " + e.message };`
    : "";
  return `{
    const __fnRef = ${refAccessor};
    ${targetExpr} = async (...args) => {
      if (__rpcSealed) {
        throw new Error("Sandbox execution has ended; RPC calls are disabled during result serialization");
      }
      try {
        const res = await __fnRef.apply(undefined, args, { arguments: { copy: true }, result: { promise: true, copy: true } });
        if (res && typeof res === 'object' && Object.hasOwn(res, '__ivmError')) throw new Error(res.__ivmError);
        return res;
      } catch(e) {
        if (e && e.message && (e.message.includes('Maximum call stack') || e.message.includes('circular structure') || e.message.includes('could not be cloned'))) {
          ${jsonValidFallback}
          return {
            success: false,
            error: e.message.includes('could not be cloned')
              ? "Invalid JSON: " + e.message
              : "The JSON data provided is malformed, circular, or too deeply nested. Ensure the input is valid JSON and not excessively deep.",
            code: "MALFORMED_JSON",
            category: "validation",
            suggestion: e.message.includes('could not be cloned')
              ? "Ensure all input values are valid JSON-serializable types."
              : "Reduce the nesting depth or remove circular references.",
            recoverable: false
          };
        }
        throw e;
      }
    };
  }\n`;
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
  let batchedClosureBody =
    "let __rpcSealed = false;\n" +
    "Object.defineProperty(globalThis, '__ivmSealRpc', { value: () => { __rpcSealed = true; }, enumerable: false, configurable: true, writable: false });\n";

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
      const proxyHandler = {
        get(target, prop, receiver) {
          if (typeof prop === "string" && !(prop in target)) {
            const camelProp = prop.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
            if (camelProp in target) {
              return Reflect.get(target, camelProp, receiver);
            }
          }
          return Reflect.get(target, prop, receiver);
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

function buildWrappedSandboxCode(code: string): string {
  return `"use strict";
(async () => {
    const __ivmSealRpc = globalThis.__ivmSealRpc;
    const __ivmSealConsole = globalThis.__ivmSealConsole;
    delete globalThis.__ivmSealRpc;
    delete globalThis.__ivmSealConsole;
    const __ivmJsonStringify = JSON.stringify;
    const __ivmJsonParse = JSON.parse;
    let __ivm_res;
    try {
      __ivm_res = await (async () => {\n${transformAutoReturn(code)}\n})();
    } finally {
      if (typeof __ivmSealRpc === "function") {
        __ivmSealRpc();
      }
      if (typeof __ivmSealConsole === "function") {
        __ivmSealConsole();
      }
    }
    // Sanitize the result to prevent isolated-vm structured clone crashes on Error objects
    if (__ivm_res === undefined) return undefined;
    const __ivm_json = __ivmJsonStringify(__ivm_res, (_k, v) => {
      if (typeof v === "bigint") return v.toString();
      if (v instanceof Error) return { name: v.name, message: v.message, stack: v.stack };
      if (v !== null && (typeof v === "object" || typeof v === "function") && typeof v.then === "function") {
        return "[Unresolved Promise — use await]";
      }
      return v;
    });
    if (__ivm_json === undefined) return undefined;
    return __ivmJsonParse(__ivm_json);
  })()`;
}

async function runScriptWithWallTimeout(
  script: ivm.Script,
  context: ivm.Context,
  effectiveTimeout: number,
): Promise<{ result: unknown; wallTimedOut: boolean }> {
  const runPromise: Promise<unknown> = script.run(context, {
    timeout: effectiveTimeout,
    promise: true,
    copy: true,
  });
  runPromise.catch(() => {
    /* isolate disposal / timeout suppresses post-abort rejection */
  });
  let wallTimer: ReturnType<typeof setTimeout> | undefined;
  const wallTimedOut = false;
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
    const result = await Promise.race([runPromise, wallTimeoutPromise]);
    return { result, wallTimedOut };
  } finally {
    clearTimeout(wallTimer);
  }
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
  const cleanupIsolate = (): void => {
    if (cleaned) return;
    cleaned = true;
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
    const runOut = await runScriptWithWallTimeout(
      script,
      context,
      effectiveTimeout,
    );
    result = runOut.result;
  } catch (error: unknown) {
    success = false;
    errorMsg = error instanceof Error ? error.message : String(error);
    wallTimedOut = errorMsg.includes("wall-clock limit");
  } finally {
    rpcState.ended = true;
    await waitForPendingRpcs(rpcState, wallTimedOut ? 50 : 5_000);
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
      memoryUsedMb: 0,
    },
  };
}
