import { transformAutoReturn } from "./auto-return.js";

function buildIsolateLogFormatterSnippet(): string {
  return `
  const __formatLogArg = (a, maxChars) => {
    let str;
    if (typeof a === 'string') {
      str = a;
    } else if (typeof a === 'function') {
      str = '[Function]';
    } else if (typeof a === 'symbol') {
      str = String(a);
    } else if (typeof a === 'bigint') {
      str = String(a) + 'n';
    } else if (typeof a === 'object' && a !== null) {
      try {
        str = JSON.stringify(a);
        if (str === undefined) str = Object.prototype.toString.call(a);
      } catch {
        try {
          str = Object.prototype.toString.call(a);
        } catch {
          str = '[Unserializable]';
        }
      }
    } else {
      try {
        str = String(a);
      } catch {
        str = '[Unserializable]';
      }
    }
    return str.length > maxChars ? str.slice(0, maxChars) : str;
  };`;
}

export function buildIsolateConsoleScriptBody(
  maxLogs: number,
  maxLogLength = 1024,
): string {
  return `
  let __consoleSealed = false;
  let __logCount = 0;
  Object.defineProperty(globalThis, '__ivmSealConsole', { value: () => { __consoleSealed = true; }, enumerable: false, configurable: true, writable: false });
  const __MAX_LOG_ARGS = 32;
  const __MAX_LOG_LEN = ${String(maxLogLength)};
  const __TRUNC_SUFFIX = '... [TRUNCATED]';
  ${buildIsolateLogFormatterSnippet()}
  const __emitLog = (level, args) => {
    if (__consoleSealed || __logCount >= ${String(maxLogs)}) return;
    __logCount++;
    const argCap = args.length < __MAX_LOG_ARGS ? args.length : __MAX_LOG_ARGS;
    let out = '';
    let truncated = args.length > __MAX_LOG_ARGS;
    for (let i = 0; i < argCap; i++) {
      const remaining = __MAX_LOG_LEN - out.length;
      if (remaining <= 0) { truncated = true; break; }
      const sep = i === 0 ? '' : ' ';
      if (remaining <= sep.length) { truncated = true; break; }
      out += sep + __formatLogArg(args[i], remaining - sep.length + 1);
      if (out.length > __MAX_LOG_LEN) {
        out = out.slice(0, __MAX_LOG_LEN);
        truncated = true;
        break;
      }
    }
    if (truncated) out += __TRUNC_SUFFIX;
    __logRef.applyIgnored(undefined, [level, out], { arguments: { copy: true } });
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
