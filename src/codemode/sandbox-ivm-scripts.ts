import { transformAutoReturn } from "./auto-return.js";

export function buildIsolateConsoleScriptBody(maxLogs: number): string {
  return `
  let __consoleSealed = false;
  let __logCount = 0;
  Object.defineProperty(globalThis, '__ivmSealConsole', { value: () => { __consoleSealed = true; }, enumerable: false, configurable: true, writable: false });
  const __safeLogArg = (a) => {
    if (typeof a === 'function') return '[Function]';
    if (typeof a === 'symbol') return String(a);
    if (typeof a === 'bigint') return String(a) + 'n';
    return a;
  };
  const __emitLog = (level, args) => {
    if (__consoleSealed || __logCount >= ${String(maxLogs)}) return;
    __logCount++;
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
}

export function buildRpcWrapperSnippet(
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

export function buildWrappedSandboxCode(code: string): string {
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
