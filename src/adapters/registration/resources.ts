import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ResourceDefinition, RequestContext } from "../../types/index.js";
import { metrics } from "../../observability/metrics.js";
import { getAuthContext } from "../../auth/auth-context.js";
import { InsufficientScopeError } from "../../auth/errors.js";
import { sanitizePromptInjection } from "../../utils/index.js";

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
  const hasAdmin = scopes.includes("admin") || scopes.includes("full");
  const hasRead =
    scopes.includes("read") || scopes.includes("write") || hasAdmin;

  const isAdminRes = uri === "sqlite://audit";
  if (isAdminRes && !hasAdmin) {
    throw new InsufficientScopeError("admin", scopes);
  }
  if (!isAdminRes && !hasRead) {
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
  const content = await resource.handler(uriStr, context);
  const sanitizedContent = sanitizePromptInjection(content);
  return {
    contents: [
      {
        uri: uriStr,
        mimeType: resource.mimeType ?? "application/json",
        text:
          typeof sanitizedContent === "string"
            ? sanitizedContent
            : JSON.stringify(sanitizedContent, null, 2),
      },
    ],
  };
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
