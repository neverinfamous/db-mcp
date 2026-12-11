import type { McpServer } from "@modelcontextprotocol/server";
import type { ToolFilterConfig, ToolGroup } from "../../types/index.js";
import { HELP_CONTENT } from "../../constants/server-instructions/index.js";
import { logger } from "../../utils/logger/index.js";
import { ASSISTANT_FOCUSED } from "../../utils/resource-annotations.js";
import { metrics } from "../../observability/metrics.js";
import { getAuthContext } from "../../auth/auth-context.js";
import { InsufficientScopeError } from "../../auth/errors.js";
import { hasReadScope } from "../../auth/scopes/index.js";
import { getToolGroupIcon } from "../../utils/icons.js";

function enforceReadScope(): void {
  const authCtx = getAuthContext();
  if (authCtx && !hasReadScope(authCtx.scopes)) {
    throw new InsufficientScopeError("read", authCtx.scopes);
  }
}

const GROUP_HELP_KEYS: { group: ToolGroup; key: string }[] = [
  { group: "core", key: "core" },
  { group: "json", key: "json" },
  { group: "text", key: "text" },
  { group: "stats", key: "stats" },
  { group: "vector", key: "vector" },
  { group: "geo", key: "geo" },
  { group: "admin", key: "admin" },
  { group: "transactions", key: "transactions" },
  { group: "introspection", key: "introspection" },
  { group: "migration", key: "migration" },
  { group: "schema", key: "schema" },
  { group: "performance", key: "performance" },
  { group: "monitoring", key: "monitoring" },
];

function registerGotchasHelpResource(server: McpServer): string | undefined {
  const gotchasContent = HELP_CONTENT.get("gotchas");
  if (!gotchasContent) return undefined;
  const gotchasBytes = Buffer.byteLength(gotchasContent, "utf8");

  server.registerResource(
    "sqlite_help",
    "sqlite://help",
    {
      description:
        "Critical gotchas, WASM vs Native comparison, and Code Mode API reference",
      mimeType: "text/markdown",
      annotations: ASSISTANT_FOCUSED,
      icons: [
        {
          src: "https://cdn.jsdelivr.net/npm/@mdi/svg@7.4.47/svg/help-circle.svg",
          mimeType: "image/svg+xml",
        },
      ],
    },
    () => {
      enforceReadScope();
      metrics.recordResourceRead("sqlite://help");
      metrics.recordResourceReadBytes("sqlite://help", gotchasBytes);
      return {
        contents: [
          {
            uri: "sqlite://help",
            mimeType: "text/markdown",
            text: gotchasContent,
          },
        ],
        _meta: { tokenEstimate: Math.ceil(gotchasContent.length / 4) },
      };
    },
  );
  return "sqlite://help";
}

function registerGroupHelpResource(
  server: McpServer,
  group: ToolGroup,
  key: string,
): string | undefined {
  const content = HELP_CONTENT.get(key);
  if (!content) return undefined;
  const contentBytes = Buffer.byteLength(content, "utf8");

  const uri = `sqlite://help/${key}`;
  server.registerResource(
    `sqlite_help_${key}`,
    uri,
    {
      description: `Tool reference for the ${group} tool group`,
      mimeType: "text/markdown",
      annotations: ASSISTANT_FOCUSED,
      icons: getToolGroupIcon(group),
    },
    () => {
      enforceReadScope();
      metrics.recordResourceRead(uri);
      metrics.recordResourceReadBytes(uri, contentBytes);
      return {
        contents: [{ uri, mimeType: "text/markdown", text: content }],
        _meta: { tokenEstimate: Math.ceil(content.length / 4) },
      };
    },
  );
  return uri;
}

/**
 * Register sqlite://help resources for on-demand reference documentation.
 */
export function registerHelpResources(
  server: McpServer,
  toolFilter: ToolFilterConfig,
): void {
  const registeredHelp: string[] = [];
  const gotchasUri = registerGotchasHelpResource(server);
  if (gotchasUri !== undefined) {
    registeredHelp.push(gotchasUri);
  }

  const isCodemodeOnly =
    toolFilter.enabledGroups.size === 1 &&
    toolFilter.enabledGroups.has("codemode");

  for (const { group, key } of GROUP_HELP_KEYS) {
    if (!toolFilter.enabledGroups.has(group) && !isCodemodeOnly) {
      continue;
    }
    const uri = registerGroupHelpResource(server, group, key);
    if (uri !== undefined) {
      registeredHelp.push(uri);
    }
  }

  metrics.preRegisterResources(registeredHelp);
  logger.info(`Help resources: ${registeredHelp.join(", ")}`, {
    module: "SERVER",
  });
}
