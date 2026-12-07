import { transformAutoReturn } from "./auto-return.js";
import { buildLazySqliteProxySnippet } from "./sandbox-ivm-console.js";

function buildRpcPrimordialsSnippet(): string {
  return `
  const __rpcCall = Function.prototype.call;
  const __rpcHasOwn = Object.hasOwn;
  const __rpcObjKeys = Object.keys;
  const __rpcDefineProp = Object.defineProperty;
  const __rpcGetProto = Object.getPrototypeOf;
  const __rpcGetOwnPropDesc = Object.getOwnPropertyDescriptor;
  const __rpcIsArray = Array.isArray;
  const __rpcObjProto = Object.prototype;
  const __rpcAbProto = ArrayBuffer.prototype;
  const __rpcSabProto = typeof SharedArrayBuffer !== 'undefined' ? SharedArrayBuffer.prototype : null;
  const __rpcDateProto = Date.prototype;
  const __rpcRegExpProto = RegExp.prototype;
  const __rpcMapProto = Map.prototype;
  const __rpcSetProto = Set.prototype;
  const __rpcMap = Map;
  const __rpcMapGet = __rpcCall.bind(Map.prototype.get);
  const __rpcMapSet = __rpcCall.bind(Map.prototype.set);
  const __rpcMapForEach = __rpcCall.bind(Map.prototype.forEach);
  const __rpcMapSize = __rpcCall.bind(__rpcGetOwnPropDesc(Map.prototype, 'size').get);
  const __rpcSet = Set;
  const __rpcSetHas = __rpcCall.bind(Set.prototype.has);
  const __rpcSetAdd = __rpcCall.bind(Set.prototype.add);
  const __rpcSetDelete = __rpcCall.bind(Set.prototype.delete);
  const __rpcSetForEach = __rpcCall.bind(Set.prototype.forEach);
  const __rpcSetSize = __rpcCall.bind(__rpcGetOwnPropDesc(Set.prototype, 'size').get);
  const __rpcBuiltinProtos = new __rpcSet([
    __rpcAbProto, ...(__rpcSabProto ? [__rpcSabProto] : []),
    __rpcDateProto, __rpcRegExpProto, __rpcMapProto, __rpcSetProto,
  ]);
  const __rpcSentinel = {};
  const __rpcErrorCtor = Error;
  const __rpcStrIncludes = __rpcCall.bind(String.prototype.includes);
  const __rpcBigIntToStr = __rpcCall.bind(BigInt.prototype.toString);
  const __rpcDateCtor = Date;
  const __rpcDateGetTime = __rpcCall.bind(Date.prototype.getTime);
  const __rpcRegExpCtor = RegExp;
  const __rpcRegExpSrc = __rpcCall.bind(__rpcGetOwnPropDesc(RegExp.prototype, 'source').get);
  const __rpcRegExpFlags = __rpcCall.bind(__rpcGetOwnPropDesc(RegExp.prototype, 'flags').get);
  const __rpcIsView = typeof ArrayBuffer !== 'undefined' && typeof ArrayBuffer.isView === 'function' ? ArrayBuffer.isView : () => false;
  const __rpcAbCtor = ArrayBuffer;
  const __rpcU8Ctor = Uint8Array;
  const __rpcDvCtor = DataView;
  const __rpcAbByteLen = __rpcCall.bind(__rpcGetOwnPropDesc(ArrayBuffer.prototype, 'byteLength').get);
  const __rpcTaProto = __rpcGetProto(Uint8Array.prototype);
  const __rpcTaSet = __rpcCall.bind(__rpcTaProto.set);
  const __rpcTaTag = __rpcCall.bind(__rpcGetOwnPropDesc(__rpcTaProto, Symbol.toStringTag).get);
  const __rpcTaCtors = new __rpcMap([
    ['Int8Array', Int8Array], ['Uint8Array', Uint8Array], ['Uint8ClampedArray', Uint8ClampedArray],
    ['Int16Array', Int16Array], ['Uint16Array', Uint16Array], ['Int32Array', Int32Array],
    ['Uint32Array', Uint32Array], ['Float32Array', Float32Array], ['Float64Array', Float64Array],
    ['BigInt64Array', BigInt64Array], ['BigUint64Array', BigUint64Array],
    ...(typeof Float16Array !== 'undefined' ? [['Float16Array', Float16Array]] : []),
  ]);
  const __rpcTaBuffer = __rpcCall.bind(__rpcGetOwnPropDesc(__rpcTaProto, 'buffer').get);
  const __rpcTaByteOffset = __rpcCall.bind(__rpcGetOwnPropDesc(__rpcTaProto, 'byteOffset').get);
  const __rpcTaByteLength = __rpcCall.bind(__rpcGetOwnPropDesc(__rpcTaProto, 'byteLength').get);
  const __rpcDvBuffer = __rpcCall.bind(__rpcGetOwnPropDesc(DataView.prototype, 'buffer').get);
  const __rpcDvByteOffset = __rpcCall.bind(__rpcGetOwnPropDesc(DataView.prototype, 'byteOffset').get);
  const __rpcDvByteLength = __rpcCall.bind(__rpcGetOwnPropDesc(DataView.prototype, 'byteLength').get);
  const __rpcSabByteLen = typeof SharedArrayBuffer !== 'undefined' ? __rpcCall.bind(__rpcGetOwnPropDesc(SharedArrayBuffer.prototype, 'byteLength').get) : null;
  const __rpcCharge = (state, n) => {
    state.bytes += n;
    if (state.bytes > __MAX_RPC_ARG_BYTES) throw new __rpcErrorCtor("QuotaExceededError: RPC argument size limit exceeded.");
  };`;
}

function buildRpcViewCloneSnippet(): string {
  return `
  const __rpcMeasureView = (val, state) => {
    const tag = __rpcTaTag(val);
    const isTyped = tag !== undefined;
    const buf = isTyped ? __rpcTaBuffer(val) : __rpcDvBuffer(val);
    let backingLen;
    try { backingLen = __rpcAbByteLen(buf); } catch {
      throw new __rpcErrorCtor("QuotaExceededError: Unsupported buffer type.");
    }
    const byteOffset = isTyped ? __rpcTaByteOffset(val) : __rpcDvByteOffset(val);
    const byteLen = isTyped ? __rpcTaByteLength(val) : __rpcDvByteLength(val);
    __rpcCharge(state, (backingLen > byteLen ? backingLen : byteLen) + 8);
    const copyBuf = new __rpcAbCtor(byteLen);
    __rpcTaSet(new __rpcU8Ctor(copyBuf), new __rpcU8Ctor(buf, byteOffset, byteLen));
    const ViewCtor = isTyped ? (__rpcMapGet(__rpcTaCtors, tag) ?? __rpcU8Ctor) : __rpcDvCtor;
    return new ViewCtor(copyBuf);
  };`;
}

function buildRpcCollectionCloneSnippet(): string {
  return `${buildRpcViewCloneSnippet()}
  const __rpcCloneCollection = (val, matched, ancestors, state, depth) => {
    if (matched === __rpcMapProto || matched === __rpcSentinel) {
      let isMap = false;
      try { __rpcMapSize(val); isMap = true; } catch { /* not Map */ }
      if (isMap) {
        const m = new __rpcMap();
        __rpcCharge(state, 8);
        __rpcSetAdd(ancestors, val);
        try {
          __rpcMapForEach(val, (v, k) => {
            __rpcMapSet(m, __rpcCloneAndMeasure(k, ancestors, state, depth + 1), __rpcCloneAndMeasure(v, ancestors, state, depth + 1));
          });
        } finally { __rpcSetDelete(ancestors, val); }
        return m;
      }
    }
    if (matched === __rpcSetProto || matched === __rpcSentinel) {
      let isSet = false;
      try { __rpcSetSize(val); isSet = true; } catch { /* not Set */ }
      if (isSet) {
        const s = new __rpcSet();
        __rpcCharge(state, 8);
        __rpcSetAdd(ancestors, val);
        try {
          __rpcSetForEach(val, (v) => {
            __rpcSetAdd(s, __rpcCloneAndMeasure(v, ancestors, state, depth + 1));
          });
        } finally { __rpcSetDelete(ancestors, val); }
        return s;
      }
    }
    return __rpcSentinel;
  };
  const __rpcCloneSpecial = (val, matched, ancestors, state, depth) => {
    if (matched === __rpcAbProto || matched === __rpcSentinel) {
      let abLen = -1;
      try { abLen = __rpcAbByteLen(val); } catch { /* not ArrayBuffer */ }
      if (abLen >= 0) {
        __rpcCharge(state, abLen + 8);
        const abCopy = new __rpcAbCtor(abLen);
        __rpcTaSet(new __rpcU8Ctor(abCopy), new __rpcU8Ctor(val, 0, abLen));
        return abCopy;
      }
    }
    if (__rpcSabByteLen && (matched === __rpcSabProto || matched === __rpcSentinel)) {
      let sabLen = -1;
      try { sabLen = __rpcSabByteLen(val); } catch { /* not SharedArrayBuffer */ }
      if (sabLen >= 0) throw new __rpcErrorCtor("QuotaExceededError: SharedArrayBuffer is not permitted in RPC arguments.");
    }
    if (matched === __rpcDateProto || matched === __rpcSentinel) {
      try { const ts = __rpcDateGetTime(val); __rpcCharge(state, 8); return new __rpcDateCtor(ts); } catch { /* not Date */ }
    }
    if (matched === __rpcRegExpProto || matched === __rpcSentinel) {
      try {
        const src = __rpcRegExpSrc(val);
        const fl = __rpcRegExpFlags(val);
        __rpcCharge(state, src.length + fl.length + 8);
        return new __rpcRegExpCtor(src, fl);
      } catch { /* not RegExp */ }
    }
    return __rpcCloneCollection(val, matched, ancestors, state, depth);
  };`;
}

function buildRpcCloneSnippet(): string {
  return `${buildRpcCollectionCloneSnippet()}
  const __rpcFindBuiltinProto = (val) => {
    let p = __rpcGetProto(val);
    let steps = 0;
    while (p !== null && p !== __rpcObjProto) {
      if (__rpcSetHas(__rpcBuiltinProtos, p)) return p;
      if (++steps >= 32) return __rpcSentinel;
      p = __rpcGetProto(p);
    }
    return null;
  };
  const __rpcCloneAndMeasure = (val, ancestors, state, depth) => {
    if (typeof val === 'string') { __rpcCharge(state, val.length + 8); return val; }
    if (typeof val === 'bigint') { __rpcCharge(state, ((__rpcBigIntToStr(val, 16).length + 1) >> 1) + 8); return val; }
    if (val === null || typeof val !== 'object') { __rpcCharge(state, 8); return val; }
    if (depth > 64) throw new __rpcErrorCtor("Maximum call stack size exceeded");
    if (__rpcSetHas(ancestors, val)) throw new __rpcErrorCtor("Converting circular structure to JSON");
    if (++state.nodes > 50000) throw new __rpcErrorCtor("QuotaExceededError: RPC argument node limit exceeded.");
    if (__rpcIsArray(val)) {
      if (val.length > 50000) throw new __rpcErrorCtor("QuotaExceededError: RPC argument array length limit exceeded.");
      const arr = [];
      __rpcSetAdd(ancestors, val);
      try {
        for (let i = 0; i < val.length; i++) {
          const item = val[i];
          const clonedItem = __rpcCloneAndMeasure(item, ancestors, state, depth + 1);
          __rpcDefineProp(arr, i, { value: clonedItem, enumerable: true, writable: true, configurable: true });
        }
      } finally { __rpcSetDelete(ancestors, val); }
      return arr;
    }
    if (__rpcIsView(val)) return __rpcMeasureView(val, state);
    const matched = __rpcFindBuiltinProto(val);
    if (matched !== null) {
      const special = __rpcCloneSpecial(val, matched, ancestors, state, depth);
      if (special !== __rpcSentinel) return special;
    }
    const out = {};
    __rpcSetAdd(ancestors, val);
    try {
      const keys = __rpcObjKeys(val);
      if (keys.length > 50000) throw new __rpcErrorCtor("QuotaExceededError: RPC argument key limit exceeded.");
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        __rpcCharge(state, k.length + 8);
        const rawVal = val[k];
        const clonedVal = __rpcCloneAndMeasure(rawVal, ancestors, state, depth + 1);
        __rpcDefineProp(out, k, { value: clonedVal, enumerable: true, writable: true, configurable: true });
      }
    } finally { __rpcSetDelete(ancestors, val); }
    return out;
  };`;
}

export interface RpcGroupEntry {
  readonly groupName: string;
  readonly methodNames: readonly string[];
}

function buildMakeRpcSnippet(): string {
  return `
  const __makeRpc = (__dispatchRef, rpcId, isJsonValid) => async (...args) => {
    if (__rpcSealed) {
      throw new __rpcErrorCtor("Sandbox execution has ended; RPC calls are disabled during result serialization");
    }
    __rpcCallCount++;
    if (__rpcCallCount > __MAX_RPC_CALLS) {
      throw new __rpcErrorCtor("QuotaExceededError: Maximum number of host tool calls (" + __MAX_RPC_CALLS + ") exceeded (attempted call " + __rpcCallCount + ").");
    }
    const __argState = { bytes: 0, nodes: 0 };
    try {
      const __safeArgs = __rpcCloneAndMeasure(args, new __rpcSet(), __argState, 0);
      if ((__rpcTotalArgBytes + __argState.bytes) > __MAX_TOTAL_RPC_ARG_BYTES) {
        throw new __rpcErrorCtor("QuotaExceededError: RPC argument size limit exceeded.");
      }
      __rpcTotalArgBytes += __argState.bytes;
      const res = await __dispatchRef.apply(undefined, [rpcId, __safeArgs], { arguments: { copy: true }, result: { promise: true, copy: true } });
      if (res && typeof res === 'object' && __rpcHasOwn(res, '__ivmError')) throw new __rpcErrorCtor(res.__ivmError);
      return res;
    } catch(e) {
      if (e && typeof e.message === 'string' && (__rpcStrIncludes(e.message, 'Maximum call stack') || __rpcStrIncludes(e.message, 'circular structure') || __rpcStrIncludes(e.message, 'could not be cloned'))) {
        if (isJsonValid) {
          return { success: true, valid: false, message: "Invalid JSON: " + e.message };
        }
        return {
          success: false,
          error: __rpcStrIncludes(e.message, 'could not be cloned')
            ? "Invalid JSON: " + e.message
            : "The JSON data provided is malformed, circular, or too deeply nested. Ensure the input is valid JSON and not excessively deep.",
          code: "MALFORMED_JSON",
          category: "validation",
          suggestion: __rpcStrIncludes(e.message, 'could not be cloned')
            ? "Ensure all input values are valid JSON-serializable types."
            : "Reduce the nesting depth or remove circular references.",
          recoverable: false
        };
      }
      throw e;
    }
  };`;
}

export function buildRpcBindHelperSnippet(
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
  ${buildRpcPrimordialsSnippet()}
  const __rpcJsonParse = JSON.parse;
  ${buildRpcCloneSnippet()}
  Object.defineProperty(globalThis, '__ivmSealRpc', { value: () => { __rpcSealed = true; }, enumerable: false, configurable: true, writable: false });
  ${buildMakeRpcSnippet()}
  ${buildLazySqliteProxySnippet()}
  Object.defineProperty(globalThis, '__ivmBindSqlite', {
    value: (__dispatchRef, metaJson) => {
      delete globalThis.__ivmBindSqlite;
      const __meta = __rpcJsonParse(metaJson);
      const __topNames = __meta.t;
      const __groups = __meta.g;

      if (typeof __localProxy === "function") {
        globalThis.sqlite = __createLazySqliteProxy(
          __dispatchRef,
          __topNames,
          __groups,
          __makeRpc,
          __rpcHasOwn,
        );
        return;
      }

      const __sqliteObj = Object.create(null);
      for (let __ti = 0; __ti < __topNames.length; __ti++) {
        const __tName = __topNames[__ti];
        __sqliteObj[__tName] = __makeRpc(__dispatchRef, __tName, false);
      }
      for (let __gi = 0; __gi < __groups.length; __gi++) {
        const __g = __groups[__gi];
        const __gObj = Object.create(null);
        const __methods = __g.methodNames;
        const __prefix = __g.groupName + ".";
        const __isJsonGroup = __g.groupName === "json";
        for (let __mi = 0; __mi < __methods.length; __mi++) {
          const __m = __methods[__mi];
          __gObj[__m] = __makeRpc(__dispatchRef, __prefix + __m, __isJsonGroup && __m === "valid");
        }
        __sqliteObj[__g.groupName] = __gObj;
      }
      globalThis.sqlite = __wrapSnakeCaseProxies(__sqliteObj);
    },
    enumerable: false,
    configurable: true,
    writable: false,
  });
`;
}

function buildBoundedErrorCatchSnippet(): string {
  return `
    } catch (__ivm_err) {
      let __msg = "Unknown sandbox error";
      try {
        __msg = (typeof __ivm_err === "object" && __ivm_err !== null && "message" in __ivm_err)
          ? __ivmString(__ivm_err.message)
          : __ivmString(__ivm_err);
      } catch {
        __msg = "Unserializable sandbox error";
      }
      if (__msg.length > 16384) {
        __msg = __ivmStrSlice(__msg, 0, 16384) + "... [TRUNCATED]";
      }
      const __wrappedErr = new __ivmError(__msg);
      try {
        __ivmDefineProp(__wrappedErr, "stack", { value: "", writable: false, enumerable: false, configurable: false });
      } catch { /* ignore */ }
      let __safeName = "Error";
      try {
        const __errName = typeof __ivm_err === "object" && __ivm_err !== null ? __ivm_err.name : undefined;
        if (typeof __errName === "string" && __errName.length <= 128) __safeName = __errName;
      } catch { /* fallback to Error */ }
      try {
        __ivmDefineProp(__wrappedErr, "name", { value: __safeName, writable: true, enumerable: false, configurable: true });
      } catch { /* ignore */ }
      throw __wrappedErr;
    }`;
}

export function buildWrappedSandboxCode(
  code: string,
  maxResultSize = 10 * 1024 * 1024,
  preTransformed = false,
): string {
  const transformedCode = preTransformed ? code : transformAutoReturn(code);
  return `"use strict";
(async () => {
    const __ivmSealRpc = globalThis.__ivmSealRpc;
    const __ivmSealConsole = globalThis.__ivmSealConsole;
    delete globalThis.__ivmSealRpc;
    delete globalThis.__ivmSealConsole;
    delete globalThis.__ivmBindSqlite;
    const __ivmJsonStringify = JSON.stringify;
    const __ivmStrSlice = Function.prototype.call.bind(String.prototype.slice);
    const __ivmStrCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
    const __ivmNumToStr = Function.prototype.call.bind(Number.prototype.toString);
    const __ivmDefineProp = Object.defineProperty;
    const __ivmError = Error;
    const __ivmString = String;
    for (const __g of [
      'WebAssembly',
      'SharedArrayBuffer',
      'Atomics',
      'WeakRef',
      'FinalizationRegistry',
      'eval',
      'Function',
      'Reflect',
      'global',
    ]) {
      try {
        __ivmDefineProp(globalThis, __g, { value: undefined, writable: false, configurable: false });
      } catch { /* ignore non-configurable */ }
    }
    const __ivmEscapeJsonStr = (s) => {
      let out = '"';
      for (let i = 0; i < s.length; i++) {
        const c = __ivmStrCodeAt(s, i);
        if (c === 34) out += '\\\\"';
        else if (c === 92) out += '\\\\\\\\';
        else if (c === 8) out += '\\\\b';
        else if (c === 12) out += '\\\\f';
        else if (c === 10) out += '\\\\n';
        else if (c === 13) out += '\\\\r';
        else if (c === 9) out += '\\\\t';
        else if (c < 32) {
          const hx = __ivmNumToStr(c, 16);
          out += hx.length === 1 ? '\\\\u000' + hx : '\\\\u00' + hx;
        } else out += __ivmStrSlice(s, i, i + 1);
      }
      return out + '"';
    };
    try {
      let __ivm_res;
      try {
        __ivm_res = await (async () => {\n${transformedCode}\n})();
      } finally {
        if (typeof __ivmSealRpc === "function") __ivmSealRpc();
        if (typeof __ivmSealConsole === "function") __ivmSealConsole();
      }
      // Return primitive JSON string (or undefined) so Object.prototype.then cannot hijack outer async resolution
      if (__ivm_res === undefined) return undefined;
      const __ivm_json = __ivmJsonStringify(__ivm_res, (_k, v) => {
        if (typeof v === "bigint") return v.toString();
        if (v instanceof __ivmError) return { name: v.name, message: v.message, stack: v.stack };
        if (v !== null && (typeof v === "object" || typeof v === "function") && typeof v.then === "function") {
          return "[Unresolved Promise — use await]";
        }
        return v;
      });
      if (__ivm_json === undefined) return undefined;
      if (__ivm_json.length > ${String(maxResultSize)}) {
        const __previewLen = ${String(maxResultSize)} < 1000 ? ${String(maxResultSize)} : 1000;
        const __previewStr = __ivmStrSlice(__ivm_json, 0, __previewLen) + "...";
        return '{"_truncated":true,"_originalSize":' + __ivm_json.length + ',"_maxSize":${String(maxResultSize)},"preview":' + __ivmEscapeJsonStr(__previewStr) + '}';
      }
      return __ivm_json;${buildBoundedErrorCatchSnippet()}
  })()`;
}
