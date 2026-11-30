import { transformAutoReturn } from "./auto-return.js";

function buildIsolateLogFormatterSnippet(): string {
  return `
  const __call = Function.prototype.call;
  const __strSlice = __call.bind(String.prototype.slice);
  const __objToStr = __call.bind(Object.prototype.toString);
  const __jsonStringify = JSON.stringify;
  const __String = String;
  const __formatLogArg = (a, maxChars) => {
    let str;
    if (typeof a === 'string') {
      str = a;
    } else if (typeof a === 'function') {
      str = '[Function]';
    } else if (typeof a === 'symbol') {
      str = __String(a);
    } else if (typeof a === 'bigint') {
      str = __String(a) + 'n';
    } else if (typeof a === 'object' && a !== null) {
      try {
        str = __jsonStringify(a);
        if (str === undefined) str = __objToStr(a);
      } catch {
        try {
          str = __objToStr(a);
        } catch {
          str = '[Unserializable]';
        }
      }
    } else {
      try {
        str = __String(a);
      } catch {
        str = '[Unserializable]';
      }
    }
    return str.length > maxChars ? __strSlice(str, 0, maxChars) : str;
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
        out = __strSlice(out, 0, __MAX_LOG_LEN);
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

export function buildRpcPreambleSnippet(
  maxCalls: number,
  maxArgBytes: number,
  maxTotalBytes: number,
): string {
  return `
  let __rpcSealed = false;
  let __rpcCallCount = 0;
  let __rpcTotalArgBytes = 0;
  const __MAX_RPC_CALLS = ${String(maxCalls)};
  const __MAX_RPC_ARG_BYTES = ${String(maxArgBytes)};
  const __MAX_TOTAL_RPC_ARG_BYTES = ${String(maxTotalBytes)};
  const __rpcHasOwn = Object.hasOwn;
  const __rpcObjKeys = Object.keys;
  const __rpcIsArray = Array.isArray;
  const __rpcSet = Set;
  const __rpcErrorCtor = Error;
  const __rpcIsView = typeof ArrayBuffer !== 'undefined' && typeof ArrayBuffer.isView === 'function' ? ArrayBuffer.isView : () => false;
  const __rpcSetAdd = Function.prototype.call.bind(Set.prototype.add);
  const __rpcSetHas = Function.prototype.call.bind(Set.prototype.has);
  const __rpcMeasureValue = (val, seen, state) => {
    if (typeof val === 'string') { state.bytes += val.length; return state.bytes > __MAX_RPC_ARG_BYTES; }
    if (val === null || typeof val !== 'object') { state.bytes += 8; return state.bytes > __MAX_RPC_ARG_BYTES; }
    if (__rpcSetHas(seen, val)) return false;
    if (++state.nodes > 50000) return true;
    __rpcSetAdd(seen, val);
    if (val instanceof ArrayBuffer || __rpcIsView(val)) { state.bytes += val.byteLength; return state.bytes > __MAX_RPC_ARG_BYTES; }
    if (__rpcIsArray(val)) {
      for (let i = 0; i < val.length; i++) {
        if (__rpcMeasureValue(val[i], seen, state)) return true;
      }
      return false;
    }
    const keys = __rpcObjKeys(val);
    for (let i = 0; i < keys.length; i++) {
      state.bytes += keys[i].length;
      if (state.bytes > __MAX_RPC_ARG_BYTES || __rpcMeasureValue(val[keys[i]], seen, state)) return true;
    }
    return false;
  };
  Object.defineProperty(globalThis, '__ivmSealRpc', { value: () => { __rpcSealed = true; }, enumerable: false, configurable: true, writable: false });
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
        throw new __rpcErrorCtor("Sandbox execution has ended; RPC calls are disabled during result serialization");
      }
      __rpcCallCount++;
      if (__rpcCallCount > __MAX_RPC_CALLS) {
        throw new __rpcErrorCtor("QuotaExceededError: Maximum number of host tool calls (" + __MAX_RPC_CALLS + ") exceeded (attempted call " + __rpcCallCount + ").");
      }
      const __argState = { bytes: 0, nodes: 0 };
      if (__rpcMeasureValue(args, new __rpcSet(), __argState) || (__rpcTotalArgBytes + __argState.bytes) > __MAX_TOTAL_RPC_ARG_BYTES) {
        throw new __rpcErrorCtor("QuotaExceededError: RPC argument size limit exceeded.");
      }
      __rpcTotalArgBytes += __argState.bytes;
      try {
        const res = await __fnRef.apply(undefined, args, { arguments: { copy: true }, result: { promise: true, copy: true } });
        if (res && typeof res === 'object' && __rpcHasOwn(res, '__ivmError')) throw new __rpcErrorCtor(res.__ivmError);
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

export function buildWrappedSandboxCode(
  code: string,
  maxResultSize = 10 * 1024 * 1024,
): string {
  return `"use strict";
(async () => {
    const __ivmSealRpc = globalThis.__ivmSealRpc;
    const __ivmSealConsole = globalThis.__ivmSealConsole;
    delete globalThis.__ivmSealRpc;
    delete globalThis.__ivmSealConsole;
    const __ivmJsonStringify = JSON.stringify;
    const __ivmJsonParse = JSON.parse;
    const __ivmStrSlice = Function.prototype.call.bind(String.prototype.slice);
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
    if (__ivm_json.length > ${String(maxResultSize)}) {
      const __previewLen = ${String(maxResultSize)} < 1000 ? ${String(maxResultSize)} : 1000;
      return {
        _truncated: true,
        _originalSize: __ivm_json.length,
        _maxSize: ${String(maxResultSize)},
        preview: __ivmStrSlice(__ivm_json, 0, __previewLen) + "...",
      };
    }
    return __ivmJsonParse(__ivm_json);
  })()`;
}
