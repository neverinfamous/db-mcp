import { ProtocolError } from "@modelcontextprotocol/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { ResourceTemplate } from "@modelcontextprotocol/server";
import type { ResourceDefinition, RequestContext } from "../../types/index.js";
import { metrics } from "../../observability/metrics.js";
import { getAuthContext } from "../../auth/auth-context.js";
import { InsufficientScopeError } from "../../auth/errors.js";
import { hasAdminScope, hasReadScope, isAuditResourceUri } from "../../auth/scopes/index.js";
import { sanitizePromptInjection } from "../../utils/index.js";
import { sanitizeErrorMessage } from "../../utils/errors/format.js";
import { redactString } from "../../utils/redaction.js";

// Interface for adapter methods needed by resource registration
export interface ResourceRegistrationAdapter {
  createContext(
    requestId?: string,
    server?: unknown,
    progressToken?: string | number,
  ): RequestContext;
}

function enforceResourceScope(uri: string): void {
  const authCtx = getAuthContext();
  if (!authCtx) return;

  const scopes = authCtx.scopes;
  const isAdminRes = isAuditResourceUri(uri);
  if (isAdminRes && !hasAdminScope(scopes)) {
    throw new InsufficientScopeError("admin", scopes);
  }
  if (!isAdminRes && !hasReadScope(scopes)) {
    throw new InsufficientScopeError("read", scopes);
  }
}

async function readAndSanitizeResource(
  adapter: ResourceRegistrationAdapter,
  resource: ResourceDefinition,
  resourceUri: URL,
): Promise<{
  contents: { uri: string; mimeType: string; text: string }[];
}> {
  const uriStr = resourceUri.toString();
  enforceResourceScope(uriStr);
  metrics.recordResourceRead(resource.uri);
  const context = adapter.createContext();
  try {
    const content = await resource.handler(uriStr, context);
    const sanitizedContent = sanitizePromptInjection(content);
    const serializedText =
      typeof sanitizedContent === "string"
        ? sanitizedContent
        : JSON.stringify(sanitizedContent, null, 2);
    metrics.recordResourceReadBytes(
      resource.uri,
      Buffer.byteLength(serializedText, "utf8"),
    );
    return {
      contents: [
        {
          uri: uriStr,
          mimeType: resource.mimeType ?? "application/json",
          text: serializedText,
        },
      ],
    };
  } catch (error: unknown) {
    if (error instanceof ProtocolError || error instanceof InsufficientScopeError) {
      throw error;
    }
    const rawMsg = error instanceof Error ? error.message : String(error);
    const cleaned = sanitizeErrorMessage(redactString(rawMsg));
    const injected = sanitizePromptInjection(cleaned);
    throw new ProtocolError(
      -32603,
      typeof injected === "string" ? injected : cleaned,
    );
  }
}

export function registerResourceImpl(
  adapter: ResourceRegistrationAdapter,
  server: McpServer,
  resource: ResourceDefinition,
): void {
  const isTemplate = /\{[^}]+\}/.test(resource.uri);
  const metadata = {
    mimeType: resource.mimeType ?? "application/json",
    description: resource.description,
    ...(resource.annotations ? { annotations: resource.annotations } : {}),
    ...(resource.icons ? { icons: resource.icons } : {}),
  };

  if (isTemplate) {
    const template = new ResourceTemplate(resource.uri, { list: undefined });
    server.registerResource(
      resource.name,
      template,
      metadata,
      async (
        resourceUri: URL,
        _variables: Record<string, string | string[]>,
      ) => readAndSanitizeResource(adapter, resource, resourceUri),
    );
  } else {
    server.registerResource(
      resource.name,
      resource.uri,
      metadata,
      async (resourceUri: URL) =>
        readAndSanitizeResource(adapter, resource, resourceUri),
    );
  }
}
