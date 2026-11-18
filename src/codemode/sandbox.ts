import type ivm from "isolated-vm";
import * as acorn from "acorn";
import {
  DEFAULT_SANDBOX_OPTIONS,
  type SandboxOptions,
  type SandboxResult,
  type ApiBindings,
} from "./types.js";
import {
  ValidationError,
} from "../utils/errors/classes.js";
import { SandboxPool } from "./sandbox-pool.js";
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
    apiBindings: ApiBindings,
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
        const FORBIDDEN_IDENTIFIERS = new Set([
          "process",
          "require",
          "global",
          "globalThis",
          "eval",
          "Function",
        ]);
        const FORBIDDEN_MEMBER_PROPS = new Set([
          "constructor",
          "__proto__",
          "__defineGetter__",
          "__defineSetter__",
          "__lookupGetter__",
          "__lookupSetter__",
        ]);
        const validateAst = (
          node: unknown,
          parentType?: string,
          parentKey?: string,
        ): void => {
          if (node === null || node === undefined || typeof node !== "object")
            return;
          const nodeType =
            "type" in node && typeof node.type === "string" ? node.type : "";
          if (nodeType === "WithStatement") {
            throw new ValidationError(
              "'with' statements are forbidden in sandbox code.",
            );
          }
          if (
            nodeType === "MemberExpression" &&
            "property" in node &&
            typeof node.property === "object" &&
            node.property !== null
          ) {
            const computed =
              "computed" in node && node.computed === true;
            const prop = node.property;
            if (
              !computed &&
              "type" in prop &&
              prop.type === "Identifier" &&
              "name" in prop &&
              typeof prop.name === "string" &&
              FORBIDDEN_MEMBER_PROPS.has(prop.name)
            ) {
              throw new ValidationError(
                `Property access to '${prop.name}' is forbidden.`,
              );
            }
            if (
              computed &&
              "type" in prop &&
              prop.type === "Literal" &&
              "value" in prop &&
              typeof prop.value === "string" &&
              FORBIDDEN_MEMBER_PROPS.has(prop.value)
            ) {
              throw new ValidationError(
                `Property access to '${prop.value}' is forbidden.`,
              );
            }
          }
          const isNonComputedPropertyKey =
            (parentType === "MemberExpression" && parentKey === "property") ||
            (parentType === "Property" && parentKey === "key") ||
            (parentType === "MethodDefinition" && parentKey === "key");
          if (
            nodeType === "Identifier" &&
            !isNonComputedPropertyKey &&
            "name" in node &&
            typeof node.name === "string"
          ) {
            if (FORBIDDEN_IDENTIFIERS.has(node.name)) {
              throw new ValidationError(`Access to '${node.name}' is forbidden.`);
            }
          }
          for (const [key, value] of Object.entries(node)) {
            if (key !== "loc" && key !== "start" && key !== "end") {
              if (Array.isArray(value)) {
                for (const item of value) {
                  validateAst(item, nodeType, key);
                }
              } else {
                validateAst(value, nodeType, key);
              }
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
      // isolated-vm is missing
    }

    if (ivmLib === null) {
      return {
        success: false,
        error: "Security Error: isolated-vm native bindings failed to load. Code Mode requires isolated-vm for secure execution.",
        metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
      };
    }

    const rawResult = await executeIsolatedVm(ivmLib, code, apiBindings, effectiveTimeout, this.options.memoryLimitMb);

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
