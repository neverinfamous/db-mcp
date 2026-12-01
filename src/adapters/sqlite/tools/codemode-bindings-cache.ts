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
import { attachPreparedRpcMetaJson } from "../../../codemode/sandbox-ivm.js";
import { getAccessibleTools } from "../../../auth/scopes/enforcement.js";
import { buildProgressContext, sendProgress } from "../../../utils/progress-utils.js";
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

interface CompiledGroupTemplate {
  readonly groupName: string;
  readonly methods: readonly { readonly name: string; readonly tmpl: CompiledMethodTemplate }[];
}

interface CachedBindingsTemplate {
  readonly lastBaseTools: ToolDefinition[];
  readonly toolsSignature: string;
  readonly auditInterceptor: AuditInterceptor | null;
  readonly topLevelMethods: readonly {
    readonly name: string;
    readonly tmpl: CompiledMethodTemplate;
  }[];
  readonly groups: readonly CompiledGroupTemplate[];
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

  const topLevelMethods: { name: string; tmpl: CompiledMethodTemplate }[] = [];
  const groups: CompiledGroupTemplate[] = [];
  const topLevelNames: string[] = [];
  const groupEntries: { groupName: string; methodNames: string[] }[] = [];

  for (const [key, val] of Object.entries(rawBindings)) {
    if (typeof val === "function") {
      topLevelNames.push(key);
      topLevelMethods.push({ name: key, tmpl: classifyBindingFunction(key, val) });
      continue;
    }
    const methods: { name: string; tmpl: CompiledMethodTemplate }[] = [];
    const methodNames: string[] = [];
    for (const [mKey, mFn] of Object.entries(val)) {
      if (typeof mFn !== "function") continue;
      methodNames.push(mKey);
      methods.push({ name: mKey, tmpl: classifyBindingFunction(mKey, mFn) });
    }
    groups.push({ groupName: key, methods });
    groupEntries.push({ groupName: key, methodNames });
  }

  return {
    lastBaseTools: baseTools,
    toolsSignature,
    auditInterceptor,
    topLevelMethods,
    groups,
    metaJson: JSON.stringify({ t: topLevelNames, g: groupEntries }),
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
        await sendProgress(
          progressCtx,
          typeof progress === "number" ? progress : 0,
          typeof total === "number" ? total : undefined,
          typeof message === "string" ? message : undefined,
        );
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
  if (
    template !== undefined &&
    (template.auditInterceptor !== auditInterceptor ||
      (template.lastBaseTools !== baseTools &&
        template.toolsSignature !== computeToolsSignature(baseTools)))
  ) {
    template = undefined;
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

  const out: ApiBindings = {};
  for (const { name, tmpl } of template.topLevelMethods) {
    out[name] = instantiateMethod(tmpl, adapter, context, abortState);
  }
  for (const group of template.groups) {
    const groupObj: Record<string, ApiBindingFn> = {};
    for (const { name, tmpl } of group.methods) {
      groupObj[name] = instantiateMethod(tmpl, adapter, context, abortState);
    }
    out[group.groupName] = groupObj;
  }

  attachPreparedRpcMetaJson(out, template.metaJson);
  return out;
}
