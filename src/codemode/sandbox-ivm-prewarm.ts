import type ivm from "isolated-vm";
import { buildIsolateConsoleScriptBody } from "./sandbox-ivm-console.js";
import { buildRpcBindHelperSnippet } from "./sandbox-ivm-scripts.js";

export interface PrewarmedIsolate {
  isolate: ivm.Isolate;
  context: ivm.Context;
  logRef: ivm.Reference<unknown>;
  logSink: { logs: string[] | null };
  supportsEvalClosure: boolean;
  memoryLimitMb: number;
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

function releaseSafely(releasable: { release(): void } | undefined): void {
  try {
    releasable?.release();
  } catch {
    /* ignore */
  }
}

const MAX_PREAMBLE_CACHE_SIZE = 16;
const preambleBodyCache = new Map<string, string>();

function getMemoizedPreambleBody(
  maxLogs: number,
  maxLogLength: number,
  maxRpcCalls: number,
  maxRpcArgBytes: number,
  maxTotalRpcArgBytes: number,
): string {
  const key = `${maxLogs}:${maxLogLength}:${maxRpcCalls}:${maxRpcArgBytes}:${maxTotalRpcArgBytes}`;
  const cached = preambleBodyCache.get(key);
  if (cached !== undefined) return cached;
  const body =
    buildIsolateConsoleScriptBody(maxLogs, maxLogLength) +
    buildRpcBindHelperSnippet(
      maxRpcCalls,
      maxRpcArgBytes,
      maxTotalRpcArgBytes,
    );
  if (preambleBodyCache.size >= MAX_PREAMBLE_CACHE_SIZE) {
    const oldest = preambleBodyCache.keys().next().value;
    if (oldest !== undefined) preambleBodyCache.delete(oldest);
  }
  preambleBodyCache.set(key, body);
  return body;
}

function createLogRef(
  ivmLib: typeof ivm,
  logSink: { logs: string[] | null },
  maxLogs: number,
  maxLogLength: number,
): ivm.Reference<unknown> {
  const TRUNC_SUFFIX = "... [TRUNCATED]";
  return new ivmLib.Reference((level: string, ...args: unknown[]) => {
    const logs = logSink.logs;
    if (logs === null || logs.length >= maxLogs) return;
    const msg = args.map((a) => formatConsoleArg(a)).join(" ");
    const alreadyTruncatedInIsolate =
      args.length === 1 &&
      typeof args[0] === "string" &&
      args[0].endsWith(TRUNC_SUFFIX) &&
      args[0].length <= maxLogLength + TRUNC_SUFFIX.length;
    const truncatedMsg = alreadyTruncatedInIsolate
      ? msg
      : msg.length > maxLogLength
        ? msg.substring(0, maxLogLength) + TRUNC_SUFFIX
        : msg;
    logs.push(level === "LOG" ? truncatedMsg : `[${level}] ${truncatedMsg}`);
  });
}

/**
 * Create a single-use isolated-vm Isolate + Context with console hardening
 * and prototype locks pre-evaluated.
 */
export function createPreparedIsolate(
  ivmLib: typeof ivm,
  memoryLimitMb: number,
  maxLogs: number,
  maxLogLength: number,
  maxRpcCalls = 50,
  maxRpcArgBytes = 2 * 1024 * 1024,
  maxTotalRpcArgBytes = 10 * 1024 * 1024,
): PrewarmedIsolate {
  const isolate = new ivmLib.Isolate({ memoryLimit: memoryLimitMb });
  let context: ivm.Context | undefined;
  let logRef: ivm.Reference<unknown> | undefined;
  const logSink: { logs: string[] | null } = { logs: null };

  try {
    context = isolate.createContextSync();
    const supportsEvalClosure =
      "evalClosureSync" in context && typeof context.evalClosureSync === "function";
    logRef = createLogRef(ivmLib, logSink, maxLogs, maxLogLength);
    const preambleBody = getMemoizedPreambleBody(
      maxLogs, maxLogLength, maxRpcCalls, maxRpcArgBytes, maxTotalRpcArgBytes,
    );
    if (supportsEvalClosure) {
      context.evalClosureSync(`const __logRef = $0;\n${preambleBody}`, [logRef]);
    } else {
      context.global.setSync("__ivm_logRef", logRef);
      context.evalSync(
        `(() => { const __logRef = globalThis.__ivm_logRef; delete globalThis.__ivm_logRef; ${preambleBody} })();`,
      );
    }
    return { isolate, context, logRef, logSink, supportsEvalClosure, memoryLimitMb };
  } catch (err) {
    releaseSafely(logRef);
    releaseSafely(context);
    try { isolate.dispose(); } catch { /* ignore */ }
    throw err;
  }
}

/**
 * Async variant of `createPreparedIsolate` for non-blocking background pool refills.
 */
export async function createPreparedIsolateAsync(
  ivmLib: typeof ivm,
  memoryLimitMb: number,
  maxLogs = 1000,
  maxLogLength = 1024,
  maxRpcCalls = 50,
  maxRpcArgBytes = 2 * 1024 * 1024,
  maxTotalRpcArgBytes = 10 * 1024 * 1024,
): Promise<PrewarmedIsolate> {
  const isolate = new ivmLib.Isolate({ memoryLimit: memoryLimitMb });
  let context: ivm.Context | undefined;
  let logRef: ivm.Reference<unknown> | undefined;
  const logSink: { logs: string[] | null } = { logs: null };

  try {
    context = await isolate.createContext();
    const supportsEvalClosure =
      "evalClosureSync" in context && typeof context.evalClosureSync === "function";
    logRef = createLogRef(ivmLib, logSink, maxLogs, maxLogLength);
    const preambleBody = getMemoizedPreambleBody(
      maxLogs, maxLogLength, maxRpcCalls, maxRpcArgBytes, maxTotalRpcArgBytes,
    );
    if ("evalClosure" in context && typeof context.evalClosure === "function") {
      await context.evalClosure(`const __logRef = $0;\n${preambleBody}`, [logRef]);
    } else if (supportsEvalClosure) {
      context.evalClosureSync(`const __logRef = $0;\n${preambleBody}`, [logRef]);
    } else {
      await context.global.set("__ivm_logRef", logRef);
      await context.eval(
        `(() => { const __logRef = globalThis.__ivm_logRef; delete globalThis.__ivm_logRef; ${preambleBody} })();`,
      );
    }
    return { isolate, context, logRef, logSink, supportsEvalClosure, memoryLimitMb };
  } catch (err) {
    releaseSafely(logRef);
    releaseSafely(context);
    try { isolate.dispose(); } catch { /* ignore */ }
    throw err;
  }
}

export function disposePrewarmedIsolate(slot: PrewarmedIsolate): void {
  slot.logSink.logs = null;
  releaseSafely(slot.logRef);
  releaseSafely(slot.context);
  try {
    slot.isolate.dispose();
  } catch {
    /* ignore */
  }
}
