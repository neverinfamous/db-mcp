import type { McpServer } from "@modelcontextprotocol/server";
import { ValidationError } from "../utils/errors/classes.js";
import type { McpServerConfig } from "../types/index.js";
import { logger } from "../utils/logger/index.js";
import { getAuthContext } from "../auth/auth-context.js";
import { hasReadScope } from "../auth/scopes/index.js";
import { InsufficientScopeError } from "../auth/errors.js";
import { parseTableReference } from "../utils/index.js";

const MAX_SUBSCRIPTIONS_PER_SESSION = 100;
const MAX_TOTAL_SUBSCRIPTIONS = 2000;

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

function isBlockedSubscriptionRef(schema: string, table: string): boolean {
  const lowerSchema = schema.toLowerCase();
  const lowerTable = table.toLowerCase();
  return (
    lowerSchema === "temp" ||
    lowerTable === "" ||
    lowerTable === "*" ||
    lowerTable.startsWith("sqlite_") ||
    lowerTable.startsWith("_mcp_")
  );
}

function isValidSubscribableTableUri(uri: string): boolean {
  const match = /^sqlite:\/\/table\/([^/]+)\/schema$/.exec(uri);
  if (!match?.[1]) {
    return false;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(match[1]);
  } catch {
    return false;
  }
  if (hasControlCharacters(decoded)) {
    return false;
  }
  const trimmed = decoded.trim();
  if (
    trimmed === "" ||
    trimmed === "*" ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\")
  ) {
    return false;
  }
  const parsed = parseTableReference(trimmed);
  const schema = parsed.schema?.trim() ?? "main";
  const table = parsed.table.trim();
  if (isBlockedSubscriptionRef(schema, table)) {
    return false;
  }
  if (parsed.schema === undefined && table.includes(".")) {
    const inner = parseTableReference(table);
    const innerSchema = inner.schema?.trim();
    const innerTable = inner.table.trim();
    if (
      innerSchema !== undefined &&
      innerSchema !== "" &&
      innerTable !== "" &&
      isBlockedSubscriptionRef(innerSchema, innerTable)
    ) {
      return false;
    }
  }
  return true;
}

/** [BOUNDARY] SDK v2 handler context: `sessionId` plus `http.req.headers` (web `Headers` or plain record). */
interface SubscriptionRequestContext {
  sessionId?: string | undefined;
  http?: { req?: { headers?: unknown } | undefined } | undefined;
}

function readSessionHeader(headers: unknown): string | undefined {
  if (typeof headers !== "object" || headers === null) return undefined;
  const getter: unknown = Reflect.get(headers, "get");
  if (typeof getter === "function") {
    const value: unknown = getter.call(headers, "mcp-session-id");
    return typeof value === "string" ? value : undefined;
  }
  const raw: unknown = Reflect.get(headers, "mcp-session-id");
  if (Array.isArray(raw)) {
    const first: unknown = raw[0];
    return typeof first === "string" ? first : undefined;
  }
  return typeof raw === "string" ? raw : undefined;
}

function resolveSubscriptionSessionId(
  extra: SubscriptionRequestContext,
  config: McpServerConfig,
): string | undefined {
  let sessionId =
    extra.sessionId ??
    (config.statelessHttp === true
      ? undefined
      : readSessionHeader(extra.http?.req?.headers));
  if (typeof sessionId !== "string" || sessionId.trim() === "") {
    sessionId = undefined;
  }
  if (sessionId === undefined && config.transport === "stdio") {
    return "stdio";
  }
  return sessionId;
}

/**
 * Manages MCP resource subscriptions for the server.
 * Tracks which transport sessions are subscribed to which resource URIs.
 */
export class SubscriptionManager {
  private readonly server: McpServer;

  // Map of URI string -> Set of Session IDs
  private subscriptions = new Map<string, Set<string>>();

  constructor(server: McpServer) {
    this.server = server;
  }

  /**
   * Register MCP protocol handlers for subscriptions
   */
  public registerHandlers(config: McpServerConfig): void {
    // Handle subscribe request
    this.server.server.setRequestHandler(
      "resources/subscribe",
      (request, extra) => {
        const authCtx = getAuthContext();
        if (authCtx && !hasReadScope(authCtx.scopes)) {
          throw new InsufficientScopeError(["read"], authCtx.scopes);
        }
        if (config.statelessHttp === true) {
          throw new ValidationError("Resource subscriptions are not supported in stateless HTTP mode");
        }
        const uri = request.params.uri;
        if (uri.length > 512 || Buffer.byteLength(uri, "utf8") > 512) {
          throw new ValidationError("Subscription resource URI exceeds maximum length");
        }
        if (hasControlCharacters(uri)) {
          throw new ValidationError("Resource URI is not subscribable");
        }
        const sessionId = resolveSubscriptionSessionId(extra, config);

        // Allow subscriptions to schema, tables, health, and validated dynamic table schema URIs
        if (
          !["sqlite://schema", "sqlite://tables", "sqlite://health"].includes(
            uri,
          ) &&
          !isValidSubscribableTableUri(uri)
        ) {
          throw new ValidationError("Resource URI is not subscribable");
        }

        this.subscribe(uri, sessionId);
        return {};
      },
    );

    // Handle unsubscribe request
    this.server.server.setRequestHandler(
      "resources/unsubscribe",
      (request, extra) => {
        const authCtx = getAuthContext();
        if (authCtx && !hasReadScope(authCtx.scopes)) {
          throw new InsufficientScopeError(["read"], authCtx.scopes);
        }
        if (config.statelessHttp === true) {
          throw new ValidationError("Resource subscriptions are not supported in stateless HTTP mode");
        }
        const uri = request.params.uri;
        if (uri.length > 512 || Buffer.byteLength(uri, "utf8") > 512) {
          throw new ValidationError("Subscription resource URI exceeds maximum length");
        }
        if (hasControlCharacters(uri)) {
          throw new ValidationError("Resource URI is not subscribable");
        }
        const sessionId = resolveSubscriptionSessionId(extra, config);

        this.unsubscribe(uri, sessionId);
        return {};
      },
    );
  }

  /**
   * Subscribe a session to a resource URI.
   */
  public subscribe(uri: string, sessionId?: string): void {
    if (!sessionId) {
      logger.debug(
        `Subscription requested for ${uri} but no sessionId provided. Assuming stateless transport.`,
      );
      return;
    }

    let sessions = this.subscriptions.get(uri);
    if (!sessions?.has(sessionId)) {
      let sessionTotal = 0;
      let globalTotal = 0;
      for (const sids of this.subscriptions.values()) {
        globalTotal += sids.size;
        if (sids.has(sessionId)) sessionTotal++;
      }
      if (globalTotal >= MAX_TOTAL_SUBSCRIPTIONS) {
        throw new ValidationError("Maximum global resource subscriptions reached");
      }
      if (sessionTotal >= MAX_SUBSCRIPTIONS_PER_SESSION) {
        throw new ValidationError("Maximum concurrent resource subscriptions per session reached");
      }
    }
    if (!sessions) {
      sessions = new Set<string>();
      this.subscriptions.set(uri, sessions);
    }

    if (!sessions.has(sessionId)) {
      sessions.add(sessionId);
      logger.debug(`Session ${sessionId} subscribed to resource ${uri}`, {
        module: "SERVER",
      });
    }
  }

  /**
   * Unsubscribe a session from a resource URI.
   */
  public unsubscribe(uri: string, sessionId?: string): void {
    if (!sessionId) {
      return;
    }

    const sessions = this.subscriptions.get(uri);
    if (sessions?.has(sessionId)) {
      sessions.delete(sessionId);
      logger.debug(`Session ${sessionId} unsubscribed from resource ${uri}`, {
        module: "SERVER",
      });

      if (sessions.size === 0) {
        this.subscriptions.delete(uri);
      }
    }
  }

  /**
   * Unsubscribe a session from all resources (useful on transport disconnect).
   */
  public unsubscribeSession(sessionId: string): void {
    let count = 0;
    for (const [uri, sessions] of this.subscriptions.entries()) {
      if (sessions.has(sessionId)) {
        sessions.delete(sessionId);
        count++;
        if (sessions.size === 0) {
          this.subscriptions.delete(uri);
        }
      }
    }
    if (count > 0) {
      logger.debug(
        `Session ${sessionId} disconnected, removed ${count} subscriptions`,
        { module: "SERVER" },
      );
    }
  }

  /**
   * Notifies all subscribed clients that a resource has changed.
   */
  public async notifyResourceUpdated(uri: string): Promise<void> {
    if (!this.hasSubscribers(uri)) {
      return;
    }

    try {
      await this.server.server.sendResourceUpdated({ uri });
      logger.debug(`Notified subscribers of update to ${uri}`, {
        module: "SERVER",
      });
    } catch (error) {
      logger.error(`Failed to notify subscribers for ${uri}`, {
        module: "SERVER",
        error: error instanceof Error ? error : new Error(String(error)),
      });
    }
  }

  /**
   * Notifies subscribers of schema-related resources (schema, tables, and specific tables).
   */
  public async notifySchemaSubscribers(): Promise<void> {
    const urisToNotify = new Set<string>([
      "sqlite://schema",
      "sqlite://tables",
    ]);

    // Find any specific table subscriptions
    for (const uri of this.subscriptions.keys()) {
      if (uri.startsWith("sqlite://table/")) {
        urisToNotify.add(uri);
      }
    }

    const promises = Array.from(urisToNotify).map((uri) =>
      this.notifyResourceUpdated(uri),
    );
    await Promise.allSettled(promises);
  }

  /**
   * Check if there are any active subscribers for a specific URI.
   */
  public hasSubscribers(uri: string): boolean {
    const sessions = this.subscriptions.get(uri);
    return sessions ? sessions.size > 0 : false;
  }
}
