import type ivm from "isolated-vm";
import { transformAutoReturn } from "./auto-return.js";
import type { SandboxResult, ApiBindings } from "./types.js";

export async function executeIsolatedVm(
  ivmLib: typeof ivm,
  code: string,
  apiBindings: ApiBindings,
  effectiveTimeout: number,
  memoryLimitMb: number,
): Promise<Omit<SandboxResult, "logs"> & { logs: string[] }> {
  const isolate = new ivmLib.Isolate({
    memoryLimit: memoryLimitMb,
  });

  let context: ivm.Context | undefined;
  let logRef: ivm.Reference<unknown> | undefined;
  let script: ivm.Script | undefined;
  const refCleanup: ivm.Reference<unknown>[] = [];
  const logs: string[] = [];

  const startTime = performance.now();
  let result: unknown;
  let success = true;
  let errorMsg: string | undefined;
  let activeRpcCount = 0;

  try {
    context = isolate.createContextSync();
    const jail = context.global;
    jail.setSync("global", jail.derefInto());

    const MAX_LOGS = 1000;
    const MAX_LOG_LENGTH = 1024;
    logRef = new ivmLib.Reference((level: string, ...args: unknown[]) => {
      if (logs.length >= MAX_LOGS) return;
      const msg = args
        .map((a) =>
          typeof a === "object" && a !== null ? JSON.stringify(a) : String(a),
        )
        .join(" ");
      const truncatedMsg =
        msg.length > MAX_LOG_LENGTH
          ? msg.substring(0, MAX_LOG_LENGTH) + "... [TRUNCATED]"
          : msg;
      logs.push(level === "LOG" ? truncatedMsg : `[${level}] ${truncatedMsg}`);
    });

    const supportsEvalClosure =
      "evalClosureSync" in context &&
      typeof context.evalClosureSync === "function";

    if (supportsEvalClosure) {
      context.evalClosureSync(
        `
        const __logRef = $0;
        globalThis.console = {
          log: (...args) => __logRef.applyIgnored(undefined, ['LOG', ...args], { arguments: { copy: true } }),
          error: (...args) => __logRef.applyIgnored(undefined, ['ERROR', ...args], { arguments: { copy: true } }),
          warn: (...args) => __logRef.applyIgnored(undefined, ['WARN', ...args], { arguments: { copy: true } }),
          info: (...args) => __logRef.applyIgnored(undefined, ['INFO', ...args], { arguments: { copy: true } }),
          debug: (...args) => __logRef.applyIgnored(undefined, ['DEBUG', ...args], { arguments: { copy: true } })
        };
        globalThis.sqlite = Object.create(null);
        `,
        [logRef],
      );
    } else {
      context.global.setSync("__ivm_logRef", logRef);
      context.evalSync(`
        (() => {
          const __logRef = globalThis.__ivm_logRef;
          delete globalThis.__ivm_logRef;
          globalThis.console = {
            log: (...args) => __logRef.applyIgnored(undefined, ['LOG', ...args], { arguments: { copy: true } }),
            error: (...args) => __logRef.applyIgnored(undefined, ['ERROR', ...args], { arguments: { copy: true } }),
            warn: (...args) => __logRef.applyIgnored(undefined, ['WARN', ...args], { arguments: { copy: true } }),
            info: (...args) => __logRef.applyIgnored(undefined, ['INFO', ...args], { arguments: { copy: true } }),
            debug: (...args) => __logRef.applyIgnored(undefined, ['DEBUG', ...args], { arguments: { copy: true } })
          };
          globalThis.sqlite = Object.create(null);
        })();
      `);
    }

    let rpcCount = 0;
    // Security (CWE-400): Limit host tool calls per execution to prevent
    // malicious code from flooding the host via rapid RPC requests.
    const MAX_RPC_CALLS = 50;

    // Inject apiBindings inside lexical closures so zero ivm.Reference handles remain on globalThis
    const closureRefs: ivm.Reference<unknown>[] = [];
    let batchedClosureBody = "";

    for (const [groupName, groupValue] of Object.entries(apiBindings)) {
      if (typeof groupValue === "object" && groupValue !== null) {
        batchedClosureBody += `globalThis.sqlite[${JSON.stringify(groupName)}] = Object.create(null);\n`;
        for (const [methodName, methodFn] of Object.entries(groupValue)) {
          if (typeof methodFn === "function") {
            const fnRef = new ivmLib.Reference(async (...args: unknown[]) => {
              if (++rpcCount > MAX_RPC_CALLS) {
                await new Promise((r) => setTimeout(r, 0));
                return {
                  __ivmError: `QuotaExceededError: Maximum number of host tool calls (${String(MAX_RPC_CALLS)}) exceeded (attempted call ${String(rpcCount)}).`,
                };
              }
              activeRpcCount++;
              try {
                return await methodFn(...args);
              } catch (e) {
                await new Promise((r) => setTimeout(r, 0));
                return {
                  __ivmError: `RPC_EXECUTION_ERROR: ${e instanceof Error ? e.message : String(e)}`,
                };
              } finally {
                activeRpcCount--;
              }
            });
            refCleanup.push(fnRef);
            const refIdx = closureRefs.length;
            closureRefs.push(fnRef);
            const isJsonValidMethod =
              groupName === "json" && methodName === "valid";
            const refAccessor = supportsEvalClosure
              ? `$${String(refIdx)}`
              : `__refs[${String(refIdx)}]`;

            batchedClosureBody += `{
              const __fnRef = ${refAccessor};
              globalThis.sqlite[${JSON.stringify(groupName)}][${JSON.stringify(methodName)}] = async (...args) => {
                try {
                  const res = await __fnRef.apply(undefined, args, { arguments: { copy: true }, result: { promise: true, copy: true } });
                  if (res && typeof res === 'object' && Object.hasOwn(res, '__ivmError')) throw new Error(res.__ivmError);
                  return res;
                } catch(e) {
                  if (e && e.message && (e.message.includes('Maximum call stack') || e.message.includes('circular structure') || e.message.includes('could not be cloned'))) {
                    if (${String(isJsonValidMethod)}) {
                      return {
                        success: true,
                        valid: false,
                        message: "Invalid JSON: " + e.message
                      };
                    }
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
        }
      } else if (typeof groupValue === "function") {
        const fnRef = new ivmLib.Reference(async (...args: unknown[]) => {
          if (++rpcCount > MAX_RPC_CALLS) {
            await new Promise((r) => setTimeout(r, 0));
            return {
              __ivmError: `QuotaExceededError: Maximum number of host tool calls (${String(MAX_RPC_CALLS)}) exceeded (attempted call ${String(rpcCount)}).`,
            };
          }
          activeRpcCount++;
          try {
            return await groupValue(...args);
          } catch (e) {
            await new Promise((r) => setTimeout(r, 0));
            return {
              __ivmError: `RPC_EXECUTION_ERROR: ${e instanceof Error ? e.message : String(e)}`,
            };
          } finally {
            activeRpcCount--;
          }
        });
        refCleanup.push(fnRef);
        const refIdx = closureRefs.length;
        closureRefs.push(fnRef);
        const refAccessor = supportsEvalClosure
          ? `$${String(refIdx)}`
          : `__refs[${String(refIdx)}]`;

        batchedClosureBody += `{
          const __fnRef = ${refAccessor};
          globalThis.sqlite[${JSON.stringify(groupName)}] = async (...args) => {
            try {
              const res = await __fnRef.apply(undefined, args, { arguments: { copy: true }, result: { promise: true, copy: true } });
              if (res && typeof res === 'object' && Object.hasOwn(res, '__ivmError')) throw new Error(res.__ivmError);
              return res;
            } catch(e) {
              if (e && e.message && (e.message.includes('Maximum call stack') || e.message.includes('circular structure') || e.message.includes('could not be cloned'))) {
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
    }

    if (batchedClosureBody.length > 0) {
      if (supportsEvalClosure) {
        context.evalClosureSync(batchedClosureBody, closureRefs);
      } else {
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
    }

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

    const wrappedCode = `(async () => {
      "use strict";
      const __ivm_res = await (async () => { ${transformAutoReturn(code)} })();
      // Sanitize the result to prevent isolated-vm structured clone crashes on Error objects
      if (__ivm_res === undefined) return undefined;
      return JSON.parse(JSON.stringify(__ivm_res, (_k, v) => {
        if (v instanceof Error) return { name: v.name, message: v.message, stack: v.stack };
        if (v !== null && (typeof v === "object" || typeof v === "function") && typeof v.then === "function") {
          return "[Unresolved Promise — use await]";
        }
        return v;
      }));
    })()`;
    script = isolate.compileScriptSync(wrappedCode, {
      filename: `code-mode-${crypto.randomUUID()}.js`,
    });
    result = await script.run(context, {
      timeout: effectiveTimeout,
      promise: true,
      copy: true,
    });
  } catch (error: unknown) {
    success = false;
    errorMsg = error instanceof Error ? error.message : String(error);
  } finally {
    // Wait for all active RPCs to finish to prevent isolated-vm from crashing the process
    // if an isolate is disposed while host promises are still pending.
    while (activeRpcCount > 0) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    for (const ref of refCleanup) {
      try {
        ref.release();
      } catch {
        /* ignore */
      }
    }
    try {
      logRef?.release();
    } catch {
      /* ignore */
    }
    try {
      script?.release();
    } catch {
      /* ignore */
    }
    try {
      context?.release();
    } catch {
      /* ignore */
    }
    try {
      isolate.dispose();
    } catch {
      /* ignore */
    }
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
