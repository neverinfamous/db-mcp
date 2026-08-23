import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ResourceDefinition, RequestContext } from "../../types/index.js";
import { metrics } from "../../observability/metrics.js";
import { getAuthContext } from "../../auth/auth-context.js";
import { InsufficientScopeError } from "../../auth/errors.js";

// Interface for adapter methods needed by resource registration
export interface ResourceRegistrationAdapter {
  createContext(
    requestId?: string,
    server?: unknown,
    progressToken?: string | number,
  ): RequestContext;
}

export function registerResourceImpl(
  adapter: ResourceRegistrationAdapter,
  server: McpServer,
  resource: ResourceDefinition,
): void {
  const isTemplate = /\{[^}]+\}/.test(resource.uri);

  const enforceScope = (uri: string): void => {
    const authCtx = getAuthContext();
    if (authCtx) {
      const scopes = authCtx.scopes;
      const hasAdmin = scopes.includes("admin") || scopes.includes("full");
      const hasRead = scopes.includes("read") || scopes.includes("write") || hasAdmin;
      
      const isAdminRes = uri === "sqlite://audit";
      if (isAdminRes && !hasAdmin) {
        throw new InsufficientScopeError("admin", scopes);
      }
      if (!isAdminRes && !hasRead) {
        throw new InsufficientScopeError("read", scopes);
      }
    }
  };

  if (isTemplate) {
    const template = new ResourceTemplate(resource.uri, { list: undefined });

    server.registerResource(
      resource.name,
      template,
      {
        mimeType: resource.mimeType ?? "application/json",
        description: resource.description,
        ...(resource.icons ? { icons: resource.icons } : {}),
      },
      async (
        resourceUri: URL,
        _variables: Record<string, string | string[]>,
      ) => {
        enforceScope(resourceUri.toString());
        metrics.recordResourceRead(resourceUri.toString());
        const context = adapter.createContext();
        const content = await resource.handler(resourceUri.toString(), context);
        return {
          contents: [
            {
              uri: resourceUri.toString(),
              mimeType: resource.mimeType ?? "application/json",
              text:
                typeof content === "string"
                  ? content
                  : JSON.stringify(content, null, 2),
            },
          ],
        };
      },
    );
  } else {
    server.registerResource(
      resource.name,
      resource.uri,
      {
        mimeType: resource.mimeType ?? "application/json",
        description: resource.description,
        ...(resource.icons ? { icons: resource.icons } : {}),
      },
      async (resourceUri: URL) => {
        enforceScope(resourceUri.toString());
        metrics.recordResourceRead(resourceUri.toString());
        const context = adapter.createContext();
        const content = await resource.handler(resourceUri.toString(), context);
        return {
          contents: [
            {
              uri: resourceUri.toString(),
              mimeType: resource.mimeType ?? "application/json",
              text:
                typeof content === "string"
                  ? content
                  : JSON.stringify(content, null, 2),
            },
          ],
        };
      },
    );
  }
}
