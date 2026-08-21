import { transformAutoReturn } from "./auto-return.js";
import type { SandboxResult, ApiBindings } from "./types.js";

export async function executeNodeVm(code: string, apiBindings: ApiBindings, effectiveTimeout: number): Promise<Omit<SandboxResult, 'logs'> & { logs: string[] }> {
    const vm = await import("node:vm");
      const logs: string[] = [];
      interface SandboxEnv {
        console: {
          log: (...args: unknown[]) => void;
          error: (...args: unknown[]) => void;
          warn: (...args: unknown[]) => void;
          info: (...args: unknown[]) => void;
          debug: (...args: unknown[]) => void;
        };
        sqlite: Record<string, unknown>;
      }

      const sandboxEnv: SandboxEnv = {
        console: {
          log: (...args: unknown[]) => logs.push(args.map(String).join(" ")),
          error: (...args: unknown[]) =>
            logs.push("[ERROR] " + args.map(String).join(" ")),
          warn: (...args: unknown[]) =>
            logs.push("[WARN] " + args.map(String).join(" ")),
          info: (...args: unknown[]) =>
            logs.push("[INFO] " + args.map(String).join(" ")),
          debug: (...args: unknown[]) =>
            logs.push("[DEBUG] " + args.map(String).join(" ")),
        },
        sqlite: {},
      };

      for (const [groupName, groupValue] of Object.entries(apiBindings)) {
        if (typeof groupValue === "object" && groupValue !== null) {
          const groupMethods: Record<string, unknown> = {};
          sandboxEnv.sqlite[groupName] = groupMethods;
          for (const [methodName, methodFn] of Object.entries(groupValue)) {
            if (typeof methodFn === "function") {
              groupMethods[methodName] = methodFn;
            }
          }
        } else if (typeof groupValue === "function") {
          sandboxEnv.sqlite[groupName] = groupValue;
        }
      }

      const context = vm.createContext(sandboxEnv);
      vm.runInContext(
        `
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
        sqlite = new Proxy(sqlite, proxyHandler);
        for (const key of Object.keys(sqlite)) {
          if (typeof sqlite[key] === "object" && sqlite[key] !== null) {
            sqlite[key] = new Proxy(sqlite[key], proxyHandler);
          }
        }
      `,
        context,
      );
      const startTime = performance.now();
      let result: unknown;
      let success = true;
      let errorMsg: string | undefined;

      try {
        const wrappedCode = `(async () => { ${transformAutoReturn(code)} })()`;
        result = await vm.runInContext(wrappedCode, context, {
          timeout: effectiveTimeout,
        });
      } catch (error: unknown) {
        success = false;
        errorMsg = error instanceof Error ? error.message : String(error);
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
