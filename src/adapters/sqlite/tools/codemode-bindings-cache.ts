/**
 * db-mcp - Cached Code Mode API Binding Template Builder
 *
 * Caches the static SqliteApi topology, scope filtering, alias expansion,
 * readonly guard descriptors, help() payloads, and serialized isolated-vm
 * binding metadata per `(adapter, tools, scopes, isReadonly)` while keeping
 * per-execution `(RequestContext, ExecutionAbortState)` completely isolated
 * for concurrent calls.
 */

import type { SqliteAdapter } from "../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../types/index.js";
import type { AuditInterceptor } from "../../../audit/interceptor.js";
import type { ApiBindingFn, ApiBindings } from "../../../codemode/types.js";
import { createSqliteApi } from "../../../codemode/api.js";
import {
  getCompiledSlotDescriptor,
  invokeBoundSlot,
  invokeScopeDeniedWithContext,
  type CompiledSlotDescriptor,
} from "../../../codemode/api-binding-helpers.js";
import { attachPreparedRpcDispatcher } from "../../../codemode/sandbox-ivm.js";
import { markBindingsValidated } from "../../../codemode/api-binding-helpers.js";
import { getAccessibleTools } from "../../../auth/scopes/enforcement.js";
import { buildProgressContext, sendProgress } from "../../../utils/progress-utils.js";
import { sanitizeCodeModeProgressArgs } from "../../../codemode/security-sanitize.js";
import {
  wrapSingleApiBinding,
  type ExecutionAbortState,
} from "./codemode-execution-guard.js";
import {
  createHybridReadonlyGuardFromKind,
  createReadonlyGuard,
  getReadonlyGuardDescriptor,
  wrapReadonlyGuards,
  type HybridReadonlyGuardKind,
} from "./codemode-readonly-guards.js";

type CompiledMethodTemplate =
  | { readonly mode: "report_progress" }
  | { readonly mode: "static"; readonly fn: ApiBindingFn }
  | { readonly mode: "bound"; readonly desc: CompiledSlotDescriptor }
  | { readonly mode: "denied"; readonly desc: CompiledSlotDescriptor }
  | {
      readonly mode: "hybrid";
      readonly kind: HybridReadonlyGuardKind;
      readonly invokedName: string;
      readonly groupName: string;
      readonly inner: CompiledSlotDescriptor | undefined;
    };

interface CachedBindingsTemplate {
  lastBaseTools: ToolDefinition[];
  readonly toolsSignature: string;
  readonly auditInterceptor: AuditInterceptor | null;
  readonly topLevelKeys: readonly string[];
  readonly groupKeys: readonly string[];
  readonly topLevelNames: ReadonlySet<string>;
  readonly groupMethodSets: ReadonlyMap<string, ReadonlySet<string>>;
  readonly groupMethodLists: ReadonlyMap<string, readonly string[]>;
  readonly methodsByRpcId: ReadonlyMap<string, CompiledMethodTemplate>;
  readonly metaJson: string;
}

const templateCacheByAdapter = new WeakMap<
  SqliteAdapter,
  Map<string, CachedBindingsTemplate>
>();

const MAX_TEMPLATES_PER_ADAPTER = 16;

function computeToolsSignature(tools: readonly ToolDefinition[]): string {
  const names = new Array<string>(tools.length);
  for (let i = 0; i < tools.length; i++) {
    const t = tools[i];
    names[i] = t !== undefined ? t.name : "";
  }
  return names.join("\0");
}

function classifyBindingFunction(
  name: string,
  fn: ApiBindingFn,
): CompiledMethodTemplate {
  if (name === "reportProgress") {
    return { mode: "report_progress" };
  }
  const readonlyDesc = getReadonlyGuardDescriptor(fn);
  if (readonlyDesc !== undefined) {
    if (readonlyDesc.kind === "blocked") {
      return { mode: "static", fn };
    }
    const inner =
      readonlyDesc.originalMethod !== undefined
        ? getCompiledSlotDescriptor(readonlyDesc.originalMethod)
        : undefined;
    return {
      mode: "hybrid",
      kind: readonlyDesc.kind,
      invokedName: readonlyDesc.invokedName,
      groupName: readonlyDesc.groupName,
      inner,
    };
  }
  const slotDesc = getCompiledSlotDescriptor(fn);
  if (slotDesc !== undefined) {
    return slotDesc.kind === "denied"
      ? { mode: "denied", desc: slotDesc }
      : { mode: "bound", desc: slotDesc };
  }
  return { mode: "static", fn };
}

function buildBindingsTemplate(
  adapter: SqliteAdapter,
  baseTools: ToolDefinition[],
  toolsSignature: string,
  effectiveScopes: readonly string[],
  hasAuth: boolean,
  isReadonly: boolean,
  auditInterceptor: AuditInterceptor | null,
): CachedBindingsTemplate {
  const accessibleToolNames = new Set(getAccessibleTools([...effectiveScopes]));
  const allTools = baseTools.filter((t) => {
    const bareName = t.name.startsWith("sqlite_") ? t.name.slice(7) : t.name;
    return accessibleToolNames.has(bareName) || accessibleToolNames.has(t.name);
  });

  const placeholderContext: RequestContext = {
    timestamp: new Date(0),
    requestId: "template",
    isCodeMode: true,
    ...(isReadonly ? { readonly: true } : {}),
  };

  const api = createSqliteApi(allTools, placeholderContext, {
    readonly: isReadonly,
    auditInterceptor,
    allCandidateTools: hasAuth ? baseTools : undefined,
  });

  const rawBindings = api.createSandboxBindings();
  if (isReadonly) {
    wrapReadonlyGuards(api, allTools, rawBindings, adapter);
  }

  const topLevelNamesList: string[] = [];
  const groupKeys: string[] = [];
  const topLevelNames = new Set<string>();
  const groupMethodSets = new Map<string, Set<string>>();
  const groupMethodLists = new Map<string, readonly string[]>();
  const methodsByRpcId = new Map<string, CompiledMethodTemplate>();
  const groupEntries: { groupName: string; methodNames: string[] }[] = [];

  for (const [key, val] of Object.entries(rawBindings)) {
    if (typeof val === "function") {
      topLevelNamesList.push(key);
      topLevelNames.add(key);
      methodsByRpcId.set(key, classifyBindingFunction(key, val));
      continue;
    }
    const methodNames: string[] = [];
    const methodSet = new Set<string>();
    const prefix = `${key}.`;
    for (const [mKey, mFn] of Object.entries(val)) {
      if (typeof mFn !== "function") continue;
      methodNames.push(mKey);
      methodSet.add(mKey);
      methodsByRpcId.set(`${prefix}${mKey}`, classifyBindingFunction(mKey, mFn));
    }
    groupKeys.push(key);
    groupMethodSets.set(key, methodSet);
    groupMethodLists.set(key, methodNames);
    groupEntries.push({ groupName: key, methodNames });
  }

  return {
    lastBaseTools: baseTools,
    toolsSignature,
    auditInterceptor,
    topLevelKeys: topLevelNamesList,
    groupKeys,
    topLevelNames,
    groupMethodSets,
    groupMethodLists,
    methodsByRpcId,
    metaJson: JSON.stringify({ t: topLevelNamesList, g: groupEntries }),
  };
}

function instantiateHybridMethod(
  tmpl: Extract<CompiledMethodTemplate, { readonly mode: "hybrid" }>,
  adapter: SqliteAdapter,
  context: RequestContext,
): ApiBindingFn {
  const innerDesc = tmpl.inner;
  const originalMethod: ApiBindingFn | undefined =
    innerDesc !== undefined
      ? innerDesc.kind === "denied"
        ? (...args: unknown[]) =>
            invokeScopeDeniedWithContext(
              innerDesc.tool.name,
              args,
              context,
              innerDesc.auditInterceptor,
            )
        : (...args: unknown[]) =>
            invokeBoundSlot(
              innerDesc.groupName,
              innerDesc.invokedName,
              innerDesc.tool,
              context,
              innerDesc.isReadonly,
              innerDesc.auditInterceptor,
              args,
            )
      : undefined;
  return createHybridReadonlyGuardFromKind(
    tmpl.kind,
    tmpl.invokedName,
    tmpl.groupName,
    originalMethod,
    adapter,
    createReadonlyGuard(tmpl.invokedName),
  );
}

function instantiateMethod(
  tmpl: CompiledMethodTemplate,
  adapter: SqliteAdapter,
  context: RequestContext,
  abortState: ExecutionAbortState,
): ApiBindingFn {
  let rawFn: ApiBindingFn;
  switch (tmpl.mode) {
    case "static":
      rawFn = tmpl.fn;
      break;
    case "report_progress":
      rawFn = async (
        progress: unknown,
        total?: unknown,
        message?: unknown,
      ): Promise<void> => {
        const progressCtx = buildProgressContext(context);
        if (!progressCtx) return;
        const safe = sanitizeCodeModeProgressArgs(progress, total, message);
        await sendProgress(progressCtx, safe.progress, safe.total, safe.message);
      };
      break;
    case "bound": {
      const { desc } = tmpl;
      rawFn = (...args: unknown[]) =>
        invokeBoundSlot(
          desc.groupName,
          desc.invokedName,
          desc.tool,
          context,
          desc.isReadonly,
          desc.auditInterceptor,
          args,
        );
      break;
    }
    case "denied": {
      const { desc } = tmpl;
      rawFn = (...args: unknown[]) =>
        invokeScopeDeniedWithContext(
          desc.tool.name,
          args,
          context,
          desc.auditInterceptor,
        );
      break;
    }
    case "hybrid":
      rawFn = instantiateHybridMethod(tmpl, adapter, context);
      break;
  }
  return wrapSingleApiBinding(rawFn, abortState);
}

function createLazyGroupProxy(
  groupName: string,
  methodSet: ReadonlySet<string>,
  methodList: readonly string[],
  resolveRpc: (rpcId: string) => ApiBindingFn | undefined,
): Record<string, ApiBindingFn> {
  const prefix = `${groupName}.`;
  const target: Record<string, ApiBindingFn> = {};
  return new Proxy(target, {
    get(_t, prop) {
      if (typeof prop !== "string" || !methodSet.has(prop)) return undefined;
      return resolveRpc(`${prefix}${prop}`);
    },
    has(_t, prop) {
      return typeof prop === "string" && methodSet.has(prop);
    },
    ownKeys() {
      return [...methodList];
    },
    getOwnPropertyDescriptor(_t, prop) {
      if (typeof prop !== "string" || !methodSet.has(prop)) return undefined;
      return {
        value: resolveRpc(`${prefix}${prop}`),
        writable: true,
        enumerable: true,
        configurable: true,
      };
    },
  });
}

function createLazyBindingsProxy(
  template: CachedBindingsTemplate,
  resolveRpc: (rpcId: string) => ApiBindingFn | undefined,
): ApiBindings {
  const resolvedGroups = new Map<string, Record<string, ApiBindingFn>>();
  const getGroup = (groupName: string): Record<string, ApiBindingFn> | undefined => {
    const cached = resolvedGroups.get(groupName);
    if (cached !== undefined) return cached;
    const methodSet = template.groupMethodSets.get(groupName);
    const methodList = template.groupMethodLists.get(groupName);
    if (methodSet === undefined || methodList === undefined) return undefined;
    const proxy = createLazyGroupProxy(groupName, methodSet, methodList, resolveRpc);
    resolvedGroups.set(groupName, proxy);
    return proxy;
  };
  const rootTarget: ApiBindings = {};
  const proxy: ApiBindings = new Proxy(rootTarget, {
    get(_t, prop) {
      if (typeof prop !== "string") return undefined;
      if (template.topLevelNames.has(prop)) return resolveRpc(prop);
      return getGroup(prop);
    },
    has(_t, prop) {
      return (
        typeof prop === "string" &&
        (template.topLevelNames.has(prop) || template.groupMethodSets.has(prop))
      );
    },
    ownKeys() {
      return [...template.topLevelKeys, ...template.groupKeys];
    },
    getOwnPropertyDescriptor(_t, prop) {
      if (typeof prop !== "string") return undefined;
      if (template.topLevelNames.has(prop)) {
        return {
          value: resolveRpc(prop),
          writable: true,
          enumerable: true,
          configurable: true,
        };
      }
      if (template.groupMethodSets.has(prop)) {
        return {
          value: getGroup(prop),
          writable: true,
          enumerable: true,
          configurable: true,
        };
      }
      return undefined;
    },
  });
  markBindingsValidated(proxy);
  return proxy;
}

export function buildCachedExecutionBindings(
  adapter: SqliteAdapter,
  context: RequestContext,
  isReadonly: boolean,
  abortState: ExecutionAbortState,
): ApiBindings {
  const baseTools =
    "getAvailableToolDefinitions" in adapter &&
    typeof adapter.getAvailableToolDefinitions === "function"
      ? adapter.getAvailableToolDefinitions()
      : adapter.getToolDefinitions();

  const hasAuth = context.auth !== undefined;
  const effectiveScopes = hasAuth ? (context.auth?.scopes ?? []) : ["admin"];
  const scopeKey =
    effectiveScopes.length === 1 && effectiveScopes[0] === "admin"
      ? "admin"
      : effectiveScopes.join("\0");
  const cacheKey = `${isReadonly ? "1" : "0"}:${hasAuth ? "1" : "0"}:${scopeKey}`;
  const auditInterceptor =
    "getAuditInterceptor" in adapter &&
    typeof adapter.getAuditInterceptor === "function"
      ? adapter.getAuditInterceptor()
      : null;

  let adapterMap = templateCacheByAdapter.get(adapter);
  if (adapterMap === undefined) {
    adapterMap = new Map();
    templateCacheByAdapter.set(adapter, adapterMap);
  }

  let template = adapterMap.get(cacheKey);
  if (template !== undefined) {
    if (template.auditInterceptor !== auditInterceptor) {
      template = undefined;
    } else if (template.lastBaseTools !== baseTools) {
      if (template.toolsSignature !== computeToolsSignature(baseTools)) {
        template = undefined;
      } else {
        template.lastBaseTools = baseTools;
      }
    }
  }
  if (template === undefined) {
    const toolsSig = computeToolsSignature(baseTools);
    template = buildBindingsTemplate(
      adapter,
      baseTools,
      toolsSig,
      effectiveScopes,
      hasAuth,
      isReadonly,
      auditInterceptor,
    );
    if (adapterMap.size >= MAX_TEMPLATES_PER_ADAPTER) {
      const oldestKey = adapterMap.keys().next().value;
      if (oldestKey !== undefined) adapterMap.delete(oldestKey);
    }
    adapterMap.set(cacheKey, template);
  }

  const activeTemplate = template;
  const resolvedRpcs = new Map<string, ApiBindingFn>();
  const resolveRpc = (rpcId: string): ApiBindingFn | undefined => {
    const cached = resolvedRpcs.get(rpcId);
    if (cached !== undefined) return cached;
    const tmpl = activeTemplate.methodsByRpcId.get(rpcId);
    if (tmpl === undefined) return undefined;
    const fn = instantiateMethod(tmpl, adapter, context, abortState);
    resolvedRpcs.set(rpcId, fn);
    return fn;
  };

  const out = createLazyBindingsProxy(activeTemplate, resolveRpc);
  attachPreparedRpcDispatcher(out, activeTemplate.metaJson, resolveRpc);
  return out;
}
