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

const FORBIDDEN_IDENTIFIERS = new Set([
  "process",
  "require",
  "global",
  "globalThis",
  "eval",
  "Function",
  "Reflect",
  "WebAssembly",
  "SharedArrayBuffer",
]);

const FORBIDDEN_MEMBER_PROPS = new Set([
  "constructor",
  "__proto__",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);

function validateMemberExpression(node: object): void {
  if (!("property" in node) || typeof node.property !== "object" || node.property === null) {
    return;
  }
  const computed = "computed" in node && node.computed === true;
  const prop = node.property;
  if (
    !computed &&
    "type" in prop &&
    prop.type === "Identifier" &&
    "name" in prop &&
    typeof prop.name === "string" &&
    FORBIDDEN_MEMBER_PROPS.has(prop.name)
  ) {
    throw new ValidationError(`Property access to '${prop.name}' is forbidden.`);
  }
  if (
    computed &&
    "type" in prop &&
    prop.type === "Literal" &&
    "value" in prop &&
    typeof prop.value === "string" &&
    FORBIDDEN_MEMBER_PROPS.has(prop.value)
  ) {
    throw new ValidationError(`Property access to '${prop.value}' is forbidden.`);
  }
  if (
    computed &&
    "type" in prop &&
    prop.type === "TemplateLiteral" &&
    "expressions" in prop &&
    Array.isArray(prop.expressions) &&
    prop.expressions.length === 0 &&
    "quasis" in prop &&
    Array.isArray(prop.quasis) &&
    prop.quasis.length === 1
  ) {
    const quasi: unknown = prop.quasis[0];
    if (
      typeof quasi === "object" &&
      quasi !== null &&
      "value" in quasi &&
      typeof quasi.value === "object" &&
      quasi.value !== null
    ) {
      const valueObj = quasi.value as { cooked?: unknown; raw?: unknown };
      const templateKey =
        typeof valueObj.cooked === "string"
          ? valueObj.cooked
          : typeof valueObj.raw === "string"
            ? valueObj.raw
            : undefined;
      if (templateKey !== undefined && FORBIDDEN_MEMBER_PROPS.has(templateKey)) {
        throw new ValidationError(`Property access to '${templateKey}' is forbidden.`);
      }
    }
  }
}

function validateObjectPatternProperty(node: object): void {
  if (!("key" in node) || typeof node.key !== "object" || node.key === null) {
    return;
  }
  const key = node.key;
  const computed = "computed" in node && node.computed === true;
  if (
    !computed &&
    "type" in key &&
    key.type === "Identifier" &&
    "name" in key &&
    typeof key.name === "string" &&
    FORBIDDEN_MEMBER_PROPS.has(key.name)
  ) {
    throw new ValidationError(`Destructuring property '${key.name}' is forbidden.`);
  }
  if (
    "type" in key &&
    key.type === "Literal" &&
    "value" in key &&
    typeof key.value === "string" &&
    FORBIDDEN_MEMBER_PROPS.has(key.value)
  ) {
    throw new ValidationError(`Destructuring property '${key.value}' is forbidden.`);
  }
}

function validateAst(
  node: unknown,
  parentType?: string,
  parentKey?: string,
  parentComputed = false,
): void {
  if (node === null || node === undefined || typeof node !== "object") return;
  const nodeType =
    "type" in node && typeof node.type === "string" ? node.type : "";
  if (nodeType === "WithStatement") {
    throw new ValidationError("'with' statements are forbidden in sandbox code.");
  }
  if (nodeType === "MemberExpression") {
    validateMemberExpression(node);
  }
  if (parentType === "ObjectPattern" && nodeType === "Property") {
    validateObjectPatternProperty(node);
  }
  const isComputed = "computed" in node && node.computed === true;
  const isNonComputedPropertyKey =
    !parentComputed &&
    ((parentType === "MemberExpression" && parentKey === "property") ||
      (parentType === "Property" && parentKey === "key") ||
      (parentType === "MethodDefinition" && parentKey === "key"));
  if (
    nodeType === "Identifier" &&
    !isNonComputedPropertyKey &&
    "name" in node &&
    typeof node.name === "string" &&
    FORBIDDEN_IDENTIFIERS.has(node.name)
  ) {
    throw new ValidationError(`Access to '${node.name}' is forbidden.`);
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === "loc" || key === "start" || key === "end") continue;
    if (Array.isArray(value)) {
      for (const item of value) validateAst(item, nodeType, key, isComputed);
    } else {
      validateAst(value, nodeType, key, isComputed);
    }
  }
}

function validateGroupNames(apiBindings: ApiBindings): string | undefined {
  for (const groupName of Object.keys(apiBindings)) {
    if (
      !GROUP_NAME_REGEX.test(groupName) ||
      groupName === "__proto__" ||
      groupName === "constructor" ||
      groupName === "prototype"
    ) {
      return `Security Error: Invalid tool group name '${groupName}'`;
    }
  }
  return undefined;
}

function validateSandboxCode(code: string): string | undefined {
  try {
    const wrappedCode = `async function __wrapper() { ${code} }`;
    if (astCache.has(wrappedCode)) return undefined;
    const ast = acorn.parse(wrappedCode, {
      ecmaVersion: "latest",
      sourceType: "script",
    });
    validateAst(ast);
    if (astCache.size >= MAX_AST_CACHE_SIZE) {
      const firstKey = astCache.keys().next().value;
      if (firstKey) astCache.delete(firstKey);
    }
    astCache.set(wrappedCode, ast);
    return undefined;
  } catch (e: unknown) {
    return (
      "Code validation failed: " + (e instanceof Error ? e.message : String(e))
    );
  }
}

async function loadIvmLibrary(): Promise<typeof ivm | null> {
  try {
    await SandboxPool.initialize();
    return SandboxPool.getIvmLib();
  } catch {
    return null;
  }
}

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

    const groupError = validateGroupNames(apiBindings);
    if (groupError !== undefined) {
      return {
        success: false,
        error: groupError,
        metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
      };
    }

    const validationError = validateSandboxCode(code);
    if (validationError !== undefined) {
      return {
        success: false,
        error: validationError,
        metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
      };
    }

    const effectiveTimeout = timeoutMs ?? this.options.timeoutMs;
    const ivmLib = await loadIvmLibrary();
    if (ivmLib === null) {
      return {
        success: false,
        error:
          "Security Error: isolated-vm native bindings failed to load. Code Mode requires isolated-vm for secure execution.",
        metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
      };
    }

    const rawResult = await executeIsolatedVm(
      ivmLib,
      code,
      apiBindings,
      effectiveTimeout,
      this.options.memoryLimitMb,
    );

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
