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
import {
  applyAutoReturnAt,
  extractLastExpressionStartFromAst,
} from "./auto-return.js";
import type { PrewarmedIsolate } from "./sandbox-ivm-prewarm.js";
import { SandboxPool } from "./sandbox-pool.js";
import {
  disposePrewarmedIsolate,
  executeIsolatedVm,
} from "./sandbox-ivm.js";

export { SandboxPool };

const GROUP_NAME_REGEX = /^[a-zA-Z0-9_]+$/;
import { isBindingsValidated } from "./api-binding-helpers.js";

const astCache = new Map<string, string>();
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
  "Atomics",
  "WeakRef",
  "FinalizationRegistry",
]);

const FORBIDDEN_MEMBER_PROPS = new Set([
  "constructor",
  "__proto__",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);

function evalTemplateLiteralString(
  expr: object,
  depth: number,
): string | undefined {
  const quasis: unknown = Reflect.get(expr, "quasis");
  const expressions: unknown = Reflect.get(expr, "expressions");
  if (!Array.isArray(quasis) || !Array.isArray(expressions)) {
    return undefined;
  }
  let combined = "";
  for (let i = 0; i < quasis.length; i++) {
    const quasi: unknown = quasis[i];
    if (typeof quasi !== "object" || quasi === null) return undefined;
    const valObj: unknown = Reflect.get(quasi, "value");
    if (typeof valObj !== "object" || valObj === null) return undefined;
    const cooked: unknown = Reflect.get(valObj, "cooked");
    const raw: unknown = Reflect.get(valObj, "raw");
    const part =
      typeof cooked === "string"
        ? cooked
        : typeof raw === "string"
          ? raw
          : undefined;
    if (part === undefined) return undefined;
    combined += part;
    if (i < expressions.length) {
      const sub = tryEvalStaticString(expressions[i], depth + 1);
      if (sub === undefined) return undefined;
      combined += sub;
    }
  }
  return combined;
}

function tryEvalConcatCall(expr: object, depth: number): string | undefined {
  const callee: unknown = Reflect.get(expr, "callee");
  if (
    typeof callee !== "object" ||
    callee === null ||
    Reflect.get(callee, "type") !== "MemberExpression" ||
    Reflect.get(callee, "computed") !== false
  ) {
    return undefined;
  }
  const calleeProp: unknown = Reflect.get(callee, "property");
  if (
    typeof calleeProp !== "object" ||
    calleeProp === null ||
    Reflect.get(calleeProp, "type") !== "Identifier" ||
    Reflect.get(calleeProp, "name") !== "concat"
  ) {
    return undefined;
  }
  const base = tryEvalStaticString(Reflect.get(callee, "object"), depth + 1);
  const callArgs: unknown = Reflect.get(expr, "arguments");
  if (base === undefined || !Array.isArray(callArgs)) return undefined;
  let out = base;
  for (const arg of callArgs) {
    const piece = tryEvalStaticString(arg, depth + 1);
    if (piece === undefined) return undefined;
    out += piece;
  }
  return out;
}

function tryEvalStaticString(expr: unknown, depth = 0): string | undefined {
  if (depth > 16 || typeof expr !== "object" || expr === null) {
    return undefined;
  }
  const nodeType: unknown = Reflect.get(expr, "type");
  if (nodeType === "Literal") {
    const val: unknown = Reflect.get(expr, "value");
    return typeof val === "string" ? val : undefined;
  }
  if (nodeType === "TemplateLiteral") {
    return evalTemplateLiteralString(expr, depth);
  }
  if (nodeType === "BinaryExpression" && Reflect.get(expr, "operator") === "+") {
    const left = tryEvalStaticString(Reflect.get(expr, "left"), depth + 1);
    const right = tryEvalStaticString(Reflect.get(expr, "right"), depth + 1);
    return left !== undefined && right !== undefined ? left + right : undefined;
  }
  if (nodeType === "CallExpression") {
    return tryEvalConcatCall(expr, depth);
  }
  return undefined;
}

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
  if (computed) {
    const staticKey = tryEvalStaticString(prop);
    if (staticKey !== undefined && FORBIDDEN_MEMBER_PROPS.has(staticKey)) {
      throw new ValidationError(`Property access to '${staticKey}' is forbidden.`);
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
  if (!computed) {
    if (
      "type" in key &&
      key.type === "Literal" &&
      "value" in key &&
      typeof key.value === "string" &&
      FORBIDDEN_MEMBER_PROPS.has(key.value)
    ) {
      throw new ValidationError(`Destructuring property '${key.value}' is forbidden.`);
    }
    return;
  }
  const staticKey = tryEvalStaticString(key);
  if (staticKey === undefined || FORBIDDEN_MEMBER_PROPS.has(staticKey)) {
    throw new ValidationError(
      staticKey !== undefined
        ? `Destructuring property '${staticKey}' is forbidden.`
        : "Computed destructuring property keys are not allowed.",
    );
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
  if (nodeType === "ImportExpression" || nodeType === "MetaProperty") {
    throw new ValidationError(`'${nodeType}' is forbidden in sandbox code.`);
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
  for (const key in node) {
    if (
      !Object.hasOwn(node, key) ||
      key === "loc" ||
      key === "start" ||
      key === "end"
    ) {
      continue;
    }
    const value: unknown = Reflect.get(node, key);
    if (value === null || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== null && typeof item === "object") {
          validateAst(item, nodeType, key, isComputed);
        }
      }
    } else {
      validateAst(value, nodeType, key, isComputed);
    }
  }
}

export function validateGroupNames(apiBindings: ApiBindings): string | undefined {
  if (isBindingsValidated(apiBindings)) {
    return undefined;
  }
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

export function validateAndTransformSandboxCode(
  code: string,
): { error?: string; transformedCode?: string } {
  const cached = astCache.get(code);
  if (cached !== undefined) {
    astCache.delete(code);
    astCache.set(code, cached);
    return { transformedCode: cached };
  }
  try {
    const trimmed = code.trimEnd();
    const wrappedCode = `async function __wrapper() {\n${trimmed}\n}`;
    const ast = acorn.parse(wrappedCode, {
      ecmaVersion: "latest",
      sourceType: "script",
    });
    if (
      ast.body.length !== 1 ||
      ast.body[0]?.type !== "FunctionDeclaration"
    ) {
      throw new Error("Unbalanced braces or top-level wrapper breakout detected");
    }
    validateAst(ast);
    const exprStart = trimmed ? extractLastExpressionStartFromAst(ast) : null;
    const transformedCode = trimmed
      ? applyAutoReturnAt(code, trimmed, exprStart)
      : code;
    if (astCache.size >= MAX_AST_CACHE_SIZE) {
      const firstKey = astCache.keys().next().value;
      if (firstKey !== undefined) astCache.delete(firstKey);
    }
    astCache.set(code, transformedCode);
    return { transformedCode };
  } catch (e: unknown) {
    return {
      error:
        "Code validation failed: " + (e instanceof Error ? e.message : String(e)),
    };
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
    prewarmed?: PrewarmedIsolate,
    preTransformed = false,
  ): Promise<SandboxResult> {
    if (this.disposed) {
      if (prewarmed !== undefined) disposePrewarmedIsolate(prewarmed);
      return {
        success: false,
        error: "Sandbox has been disposed",
        metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
      };
    }

    if (!preTransformed) {
      const groupError = validateGroupNames(apiBindings);
      if (groupError !== undefined) {
        if (prewarmed !== undefined) disposePrewarmedIsolate(prewarmed);
        return {
          success: false,
          error: groupError,
          metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
        };
      }
    }

    let transformedCode: string | undefined;
    if (preTransformed) {
      transformedCode = code;
    } else {
      const validation = validateAndTransformSandboxCode(code);
      if (validation.error !== undefined || validation.transformedCode === undefined) {
        if (prewarmed !== undefined) disposePrewarmedIsolate(prewarmed);
        return {
          success: false,
          error: validation.error ?? "Code validation failed",
          metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
        };
      }
      transformedCode = validation.transformedCode;
    }

    const effectiveTimeout = timeoutMs ?? this.options.timeoutMs;
    const ivmLib = await loadIvmLibrary();
    if (ivmLib === null) {
      if (prewarmed !== undefined) disposePrewarmedIsolate(prewarmed);
      return {
        success: false,
        error:
          "Security Error: isolated-vm native bindings failed to load. Code Mode requires isolated-vm for secure execution.",
        metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
      };
    }

    const rawResult = await executeIsolatedVm(
      ivmLib,
      transformedCode,
      apiBindings,
      effectiveTimeout,
      this.options.memoryLimitMb,
      { prewarmed, preTransformed: true },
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
