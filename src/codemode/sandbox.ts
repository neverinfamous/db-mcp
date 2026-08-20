import type ivm from "isolated-vm";
import * as acorn from "acorn";
import {
  DEFAULT_SANDBOX_OPTIONS,
  type SandboxOptions,
  type SandboxResult,
} from "./types.js";
import {
  ValidationError,
} from "../utils/errors/classes.js";
import { SandboxPool } from "./sandbox-pool.js";
import { executeNodeVm } from "./sandbox-vm.js";
import { executeIsolatedVm } from "./sandbox-ivm.js";

export { SandboxPool };

const GROUP_NAME_REGEX = /^[a-zA-Z0-9_]+$/;
const astCache = new Map<string, acorn.Node>();
const MAX_AST_CACHE_SIZE = 500;

export class CodeModeSandbox {
  private readonly options: Required<SandboxOptions>;
  private disposed = false;
  private accumulatedLogs: string[] = [];

  private constructor(options: Required<SandboxOptions>) {
    this.options = options;
  }

  static create(options?: SandboxOptions): CodeModeSandbox {
    const opts: Required<SandboxOptions> = {
      ...DEFAULT_SANDBOX_OPTIONS,
      ...options,
    };
    return new CodeModeSandbox(opts);
  }

  async execute(
    code: string,
    apiBindings: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<SandboxResult> {
    if (this.disposed) {
      return {
        success: false,
        error: "Sandbox has been disposed",
        metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
      };
    }

    for (const groupName of Object.keys(apiBindings)) {
      if (
        !GROUP_NAME_REGEX.test(groupName) ||
        groupName === "__proto__" ||
        groupName === "constructor" ||
        groupName === "prototype"
      ) {
        return {
          success: false,
          error: `Security Error: Invalid tool group name '${groupName}'`,
          metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
        };
      }
    }

    try {
      const wrappedCode = `async function __wrapper() { ${code} }`;
      if (!astCache.has(wrappedCode)) {
        const ast = acorn.parse(wrappedCode, {
          ecmaVersion: "latest",
          sourceType: "script",
        });
        const validateAst = (node: unknown): void => {
          if (node === null || node === undefined || typeof node !== "object")
            return;
          const n = node as { type?: string; object?: { type?: string; name?: string }; callee?: { name?: string }; arguments?: unknown[] };
          if (n.type === "WithStatement") {
            throw new ValidationError(
              "'with' statements are forbidden in sandbox code.",
            );
          }
          if (
            n.type === "MemberExpression" &&
            n.object !== null &&
            n.object !== undefined &&
            typeof n.object === "object" &&
            n.object?.type === "Identifier"
          ) {
            const objName = (n.object as Record<string, unknown>)[
              "name"
            ] as string;
            if (
              ["process", "require", "global", "globalThis"].includes(objName)
            ) {
              throw new ValidationError(`Access to '${objName}' is forbidden.`);
            }
          }
          for (const key in n) {
            if (key !== "loc" && key !== "start" && key !== "end") {
              validateAst(n[key as keyof typeof n]);
            }
          }
        };
        validateAst(ast);
        if (astCache.size >= MAX_AST_CACHE_SIZE) {
          const firstKey = astCache.keys().next().value;
          if (firstKey) astCache.delete(firstKey);
        }
        astCache.set(wrappedCode, ast);
      }
    } catch (e: unknown) {
      return {
        success: false,
        error:
          "Code validation failed: " +
          (e instanceof Error ? e.message : String(e)),
        metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
      };
    }

    const effectiveTimeout = timeoutMs ?? this.options.timeoutMs;
    let ivmLib: typeof ivm | null = null;
    try {
      await SandboxPool.initialize();
      ivmLib = SandboxPool.getIvmLib();
    } catch {
      // Fallback to node:vm if isolated-vm is broken/missing
    }

    let rawResult: Omit<SandboxResult, "logs"> & { logs: string[] };

    if (ivmLib === null) {
      if (this.options.strictIsolation) {
        return {
          success: false,
          error: "Security Error: isolated-vm native bindings failed to load. Code Mode strict isolation is enabled and node:vm fallback is prohibited.",
          metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
        };
      }
      rawResult = await executeNodeVm(code, apiBindings, effectiveTimeout);
    } else {
      rawResult = await executeIsolatedVm(ivmLib, code, apiBindings, effectiveTimeout, this.options.memoryLimitMb);
    }

    this.accumulatedLogs.push(...rawResult.logs);
    return {
      ...rawResult,
      logs: [...this.accumulatedLogs],
    };
  }

  getConsoleOutput(): string[] {
    return [...this.accumulatedLogs];
  }

  clearConsoleOutput(): void {
    this.accumulatedLogs = [];
  }

  isHealthy(): boolean {
    return !this.disposed;
  }

  dispose(): void {
    this.disposed = true;
    this.accumulatedLogs = [];
  }
}
