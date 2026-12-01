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
  try { Object.defineProperty(Error, 'prepareStackTrace', { value: undefined, writable: false, configurable: false }); } catch { /* ignore */ }
  try { Object.defineProperty(Error, 'stackTraceLimit', { value: 10, writable: false, configurable: false }); } catch { /* ignore */ }
  try {
    const __protoDesc = Object.getOwnPropertyDescriptor(Object.prototype, '__proto__');
    if (__protoDesc && typeof __protoDesc.get === 'function') {
      Object.defineProperty(Object.prototype, '__proto__', {
        get: __protoDesc.get,
        set: () => { throw new TypeError('__proto__ mutation is disabled in sandbox'); },
        enumerable: false,
        configurable: false,
      });
    }
  } catch { /* ignore */ }
  try { Object.defineProperty(Object, 'setPrototypeOf', { value: () => { throw new TypeError('setPrototypeOf is disabled in sandbox'); }, writable: false, configurable: false }); } catch { /* ignore */ }
  try { Object.defineProperty(Reflect, 'setPrototypeOf', { value: () => false, writable: false, configurable: false }); } catch { /* ignore */ }
`;
}

export function buildSnakeCaseProxySnippet(): string {
  return `
  const __localProxy = globalThis.Proxy;
  const __proxyStrCall = Function.prototype.call;
  const __proxyCharCodeAt = __proxyStrCall.bind(String.prototype.charCodeAt);
  const __proxyStrSlice = __proxyStrCall.bind(String.prototype.slice);
  const __proxyFromCharCode = String.fromCharCode;
  const __proxyReflectGet = Reflect.get;
  const __toCamel = (s) => {
    let out = "";
    let i = 0;
    const len = s.length;
    while (i < len) {
      const ch = __proxyCharCodeAt(s, i);
      if (ch === 95 && i + 1 < len) {
        const next = __proxyCharCodeAt(s, i + 1);
        if (next >= 97 && next <= 122) {
          out += __proxyFromCharCode(next - 32);
          i += 2;
          continue;
        }
      }
      out += __proxyStrSlice(s, i, i + 1);
      i++;
    }
    return out;
  };
  const __proxyHandler = {
    get(target, prop, receiver) {
      if (typeof prop === "string" && !(prop in target)) {
        const camelProp = __toCamel(prop);
        if (camelProp in target) {
          return __proxyReflectGet(target, camelProp, receiver);
        }
      }
      return __proxyReflectGet(target, prop, receiver);
    }
  };
  if (typeof __localProxy === "function") {
    const __rawSqlite = globalThis.sqlite;
    const __keys = Object.keys(__rawSqlite);
    for (let __ki = 0; __ki < __keys.length; __ki++) {
      const __k = __keys[__ki];
      const __v = __rawSqlite[__k];
      if (typeof __v === "object" && __v !== null) {
        __rawSqlite[__k] = new __localProxy(__v, __proxyHandler);
      }
    }
    globalThis.sqlite = new __localProxy(__rawSqlite, __proxyHandler);
    try {
      globalThis.Proxy = undefined;
    } catch {
      // ignore
    }
  }
`;
}
