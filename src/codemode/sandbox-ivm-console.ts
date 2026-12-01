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

function buildSnakeCaseProxyHelpersSnippet(): string {
  return `
  const __localProxy = globalThis.Proxy;
  try {
    globalThis.Proxy = undefined;
  } catch {
    // ignore
  }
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
  const __wrapSnakeCaseProxies = (sqliteObj) => {
    if (typeof __localProxy !== "function") return sqliteObj;
    const __keys = Object.keys(sqliteObj);
    for (let __ki = 0; __ki < __keys.length; __ki++) {
      const __k = __keys[__ki];
      const __v = sqliteObj[__k];
      if (typeof __v === "object" && __v !== null) {
        sqliteObj[__k] = new __localProxy(__v, __proxyHandler);
      }
    }
    return new __localProxy(sqliteObj, __proxyHandler);
  };
`;
}

function buildLazyGroupProxySnippet(): string {
  return `
    const __getGroupProxy = (__dispatchRef, __spec, __makeRpcFn, __hasOwnFn) => {
      if (__spec.proxy !== null) return __spec.proxy;
      const __known = Object.create(null);
      const __names = __spec.names;
      for (let __mi = 0; __mi < __names.length; __mi++) {
        __known[__names[__mi]] = true;
      }
      const __cache = __spec.cache;
      const __getMethod = (__key) => {
        let __fn = __cache[__key];
        if (__fn === undefined) {
          __fn = __makeRpcFn(__dispatchRef, __spec.prefix + __key, __spec.isJson && __key === "valid");
          __cache[__key] = __fn;
        }
        return __fn;
      };
      __spec.proxy = new __localProxy(Object.create(null), {
        get(_t, prop) {
          if (typeof prop !== "string") return undefined;
          const __k = __hasOwnFn(__known, prop) ? prop : (prop.indexOf("_") !== -1 ? __toCamel(prop) : prop);
          return __hasOwnFn(__known, __k) ? __getMethod(__k) : undefined;
        },
        has(_t, prop) {
          if (typeof prop !== "string") return false;
          if (__hasOwnFn(__known, prop)) return true;
          return prop.indexOf("_") !== -1 && __hasOwnFn(__known, __toCamel(prop));
        },
        ownKeys() {
          return __names.slice();
        },
        getOwnPropertyDescriptor(_t, prop) {
          if (typeof prop === "string" && __hasOwnFn(__known, prop)) {
            return { value: __getMethod(prop), writable: true, enumerable: true, configurable: true };
          }
          return undefined;
        },
      });
      return __spec.proxy;
    };`;
}

/**
 * Emit lazy isolate Proxy builders so `__ivmBindSqlite` avoids instantiating
 * hundreds of unused `__makeRpc` closures per execution while keeping
 * `Object.create(null)` isolation and snake_case property lookup.
 */
export function buildLazySqliteProxySnippet(): string {
  return `
  const __createLazySqliteProxy = (__dispatchRef, __topNames, __groups, __makeRpcFn, __hasOwnFn) => {
    const __topKnown = Object.create(null);
    for (let __ti = 0; __ti < __topNames.length; __ti++) {
      __topKnown[__topNames[__ti]] = true;
    }
    const __groupSpecs = Object.create(null);
    const __groupNames = [];
    for (let __gi = 0; __gi < __groups.length; __gi++) {
      const __g = __groups[__gi];
      __groupNames.push(__g.groupName);
      __groupSpecs[__g.groupName] = {
        prefix: __g.groupName + ".",
        isJson: __g.groupName === "json",
        names: __g.methodNames,
        cache: Object.create(null),
        proxy: null,
      };
    }
    ${buildLazyGroupProxySnippet()}
    const __topCache = Object.create(null);
    const __getTop = (__key) => {
      let __fn = __topCache[__key];
      if (__fn === undefined) {
        __fn = __makeRpcFn(__dispatchRef, __key, false);
        __topCache[__key] = __fn;
      }
      return __fn;
    };
    const __rootOwnKeys = __topNames.concat(__groupNames);
    return new __localProxy(Object.create(null), {
      get(_t, prop) {
        if (typeof prop !== "string") return undefined;
        const __k = __hasOwnFn(__topKnown, prop) || __hasOwnFn(__groupSpecs, prop)
          ? prop
          : (prop.indexOf("_") !== -1 ? __toCamel(prop) : prop);
        if (__hasOwnFn(__groupSpecs, __k)) return __getGroupProxy(__dispatchRef, __groupSpecs[__k], __makeRpcFn, __hasOwnFn);
        if (__hasOwnFn(__topKnown, __k)) return __getTop(__k);
        return undefined;
      },
      has(_t, prop) {
        if (typeof prop !== "string") return false;
        if (__hasOwnFn(__topKnown, prop) || __hasOwnFn(__groupSpecs, prop)) return true;
        if (prop.indexOf("_") === -1) return false;
        const __c = __toCamel(prop);
        return __hasOwnFn(__topKnown, __c) || __hasOwnFn(__groupSpecs, __c);
      },
      ownKeys() {
        return __rootOwnKeys.slice();
      },
      getOwnPropertyDescriptor(_t, prop) {
        if (typeof prop !== "string") return undefined;
        if (__hasOwnFn(__groupSpecs, prop)) {
          return { value: __getGroupProxy(__dispatchRef, __groupSpecs[prop], __makeRpcFn, __hasOwnFn), writable: true, enumerable: true, configurable: true };
        }
        if (__hasOwnFn(__topKnown, prop)) {
          return { value: __getTop(prop), writable: true, enumerable: true, configurable: true };
        }
        return undefined;
      },
    });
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
  ${buildSnakeCaseProxyHelpersSnippet()}
`;
}
