/**
 * db-mcp - Code Mode Security
 *
 * Input validation, rate limiting, and audit logging for code execution.
 */

import { logger } from "../utils/logger/index.js";
import {
  DEFAULT_SECURITY_CONFIG,
  type SecurityConfig,
  type ValidationResult,
  type ExecutionRecord,
  type SandboxResult,
} from "./types.js";
import { redactObject, redactString } from "../utils/redaction.js";
import { InternalError } from "../utils/errors/classes.js";
import { sanitizePromptInjection } from "../utils/index.js";

interface LazyRedisClient {
  readonly isOpen: boolean;
  on(event: "error", listener: (err: unknown) => void): unknown;
  incr(key: string): Promise<number>;
  pExpire(key: string, milliseconds: number): Promise<number | boolean>;
  get(key: string): Promise<string | null>;
  quit(): Promise<unknown>;
  disconnect?: () => unknown;
}

type JsLexMode = "normal" | "single" | "double" | "template" | "lineComment" | "blockComment";

function advanceQuotedLiteral(
  code: string,
  index: number,
  quote: string,
): { chunk: string; nextIndex: number; closed: boolean } {
  const ch = code[index] ?? "";
  if (ch === "\\" && index + 1 < code.length) {
    return {
      chunk: ch + (code[index + 1] ?? ""),
      nextIndex: index + 1,
      closed: false,
    };
  }
  return { chunk: ch, nextIndex: index, closed: ch === quote };
}

/**
 * Strip JS line (`//`) and block (`/* ... *\/`) comments while preserving string
 * and template literals so URLs like `"https://..."` are not truncated and comment
 * insertion (`([]).\/*x*\/constructor(...)`) cannot evade static regex validation.
 */
function stripJsComments(code: string): string {
  let out = "";
  let mode: JsLexMode = "normal";

  for (let i = 0; i < code.length; i++) {
    const ch = code[i] ?? "";
    const next = code[i + 1] ?? "";

    if (mode === "lineComment") {
      if (ch === "\n" || ch === "\r") {
        mode = "normal";
        out += ch;
      }
      continue;
    }

    if (mode === "blockComment") {
      if (ch === "*" && next === "/") {
        mode = "normal";
        out += " ";
        i++;
      } else if (ch === "\n" || ch === "\r") {
        out += ch;
      }
      continue;
    }

    if (mode === "single" || mode === "double" || mode === "template") {
      const quote = mode === "single" ? "'" : mode === "double" ? '"' : "`";
      const step = advanceQuotedLiteral(code, i, quote);
      out += step.chunk;
      i = step.nextIndex;
      if (step.closed) mode = "normal";
      continue;
    }

    if (ch === "/" && next === "/") {
      mode = "lineComment";
      out += " ";
      i++;
      continue;
    }

    if (ch === "/" && next === "*") {
      mode = "blockComment";
      out += " ";
      i++;
      continue;
    }

    if (ch === "'") mode = "single";
    else if (ch === '"') mode = "double";
    else if (ch === "`") mode = "template";

    out += ch;
  }

  return out;
}

function toRedactedError(err: unknown): Error {
  return new Error(redactString(err instanceof Error ? err.message : String(err)));
}

/**
 * Security manager for Code Mode executions
 */
export class CodeModeSecurityManager {
  private readonly config: SecurityConfig;
  private readonly redisUrl: string | undefined;
  private readonly rateLimitMap = new Map<string, { count: number; resetTime: number }>();
  private redisClient?: LazyRedisClient | undefined;
  private redisInitPromise?: Promise<void> | undefined;
  private lastRedisRetryAt = 0;
  private closed = false;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;
  private static readonly REDIS_RETRY_COOLDOWN_MS = 10_000;

  constructor(config?: Partial<SecurityConfig>) {
    this.config = { ...DEFAULT_SECURITY_CONFIG, ...config };
    const redisUrl = process.env["REDIS_URL"];
    this.redisUrl = redisUrl !== undefined && redisUrl !== "" ? redisUrl : undefined;
    if (
      this.redisUrl === undefined &&
      process.env["NODE_ENV"] === "production" &&
      process.env["FORCE_IN_MEMORY_RATE_LIMIT"] !== "true"
    ) {
      throw new Error(
        "CRITICAL: REDIS_URL is required for Code Mode rate limiting in production to prevent amplification attacks.",
      );
    }

    this.cleanupTimer = setInterval(() => this.cleanupRateLimits(), 5 * 60 * 1000);
    this.cleanupTimer.unref();

    if (this.redisUrl !== undefined) {
      this.initRedisClient();
    } else if (process.env["FORCE_IN_MEMORY_RATE_LIMIT"] === "true") {
      logger.warn(
        "SECURITY WARNING: Using in-memory rate limit store for Code Mode due to FORCE_IN_MEMORY_RATE_LIMIT=true.",
        { module: "CODEMODE" },
      );
    }
  }

  private initRedisClient(): void {
    if (this.closed || this.redisUrl === undefined || this.redisClient !== undefined || this.redisInitPromise !== undefined) {
      return;
    }
    this.lastRedisRetryAt = Date.now();
    const redisUrl = this.redisUrl;
    this.redisInitPromise = import("redis")
      .then(async ({ createClient }) => {
        if (this.closed) return;
        const client = createClient({
          url: redisUrl,
          socket: {
            connectTimeout: 5000,
            reconnectStrategy: (retries: number) =>
              retries >= 3 ? false : Math.min(retries * 200, 1000),
          },
        });
        client.on("error", (err: unknown) => {
          logger.error("Redis client error in CodeModeSecurityManager", {
            module: "CODEMODE",
            error: toRedactedError(err),
          });
        });
        this.redisClient = client;
        try {
          await client.connect();
        } catch (connectErr: unknown) {
          this.redisClient = undefined;
          await Promise.resolve(client.disconnect?.()).catch(() => undefined);
          throw connectErr;
        }
        if (this.closed) {
          this.redisClient = undefined;
          await client.quit().catch(() => client.disconnect?.());
        }
      })
      .catch((err: unknown) => {
        this.redisClient = undefined;
        logger.error("Redis connection failed in CodeModeSecurityManager", {
          module: "CODEMODE",
          error: toRedactedError(err),
        });
      })
      .finally(() => {
        this.redisInitPromise = undefined;
      });
  }

  private maybeRetryRedis(): void {
    if (
      this.closed ||
      this.redisUrl === undefined ||
      this.redisInitPromise !== undefined ||
      Date.now() - this.lastRedisRetryAt <
        CodeModeSecurityManager.REDIS_RETRY_COOLDOWN_MS
    ) {
      return;
    }
    if (this.redisClient !== undefined && !this.redisClient.isOpen) {
      const stale = this.redisClient;
      this.redisClient = undefined;
      void Promise.resolve(stale.disconnect?.()).catch(() => undefined);
    }
    if (this.redisClient === undefined) {
      this.initRedisClient();
    }
  }

  /**
   * Validate code before execution
   */
  validateCode(code: string): ValidationResult {
    const errors: string[] = [];

    // Check code length
    if (!code || typeof code !== "string") {
      errors.push("Code must be a non-empty string");
      return { valid: false, errors };
    }

    if (code.length > this.config.maxCodeLength) {
      errors.push(
        `Code exceeds maximum length of ${String(this.config.maxCodeLength)} bytes`,
      );
      return { valid: false, errors };
    }

    // Check for Unicode escape sequences which could bypass pattern matching
    const hasUnicodeEscapes =
      /\\u[0-9a-fA-F]{4}|\\u\{[0-9a-fA-F]+\}|\\x[0-9a-fA-F]{2}/i.test(code);
    if (hasUnicodeEscapes) {
      errors.push("Unicode escape sequences in identifiers are not allowed");
      return { valid: false, errors };
    }

    // Normalize and strip comments before testing blocked patterns
    const strippedCode = stripJsComments(code.normalize("NFKC"));

    for (const pattern of this.config.blockedPatterns) {
      if (pattern.test(strippedCode)) {
        errors.push(`Blocked pattern detected: ${pattern.source}`);
        break;
      }
    }

    return {
      valid: errors.length === 0,
      errors,
    };
  }

  /**
   * Check rate limit for a client
   * @returns true if within limits, false if rate limited
   */
  async checkRateLimit(clientId: string): Promise<boolean> {
    this.maybeRetryRedis();
    if (this.redisClient?.isOpen) {
      try {
        const windowMs = 60000;
        const key = `codemode:rl:${clientId}`;
        const current = await this.redisClient.incr(key);
        if (current === 1) {
          await this.redisClient.pExpire(key, windowMs);
        }
        return current <= this.config.maxExecutionsPerMinute;
      } catch (err: unknown) {
        logger.error("Redis rate limit error, falling back to memory", {
          module: "CODEMODE",
          error: toRedactedError(err),
        });
      }
    }

    const now = Date.now();
    const windowMs = 60000; // 1 minute window

    const existing = this.rateLimitMap.get(clientId);

    if (!existing || now >= existing.resetTime) {
      if (this.rateLimitMap.size > 10000) {
        // Evict oldest 1000 items instead of clearing the whole map
        const keysToEvict = Array.from(this.rateLimitMap.keys()).slice(0, 1000);
        for (const key of keysToEvict) {
          this.rateLimitMap.delete(key);
        }
      }
      // Start new window
      this.rateLimitMap.set(clientId, {
        count: 1,
        resetTime: now + windowMs,
      });
      return true;
    }

    if (existing.count >= this.config.maxExecutionsPerMinute) {
      // Move to end of map to maintain LRU order even when rate limited
      this.rateLimitMap.delete(clientId);
      this.rateLimitMap.set(clientId, existing);
      return false;
    }

    existing.count++;

    // Move to end of map to maintain LRU order for eviction
    this.rateLimitMap.delete(clientId);
    this.rateLimitMap.set(clientId, existing);

    return true;
  }

  /**
   * Get remaining rate limit for a client
   */
  async getRateLimitRemaining(clientId: string): Promise<number> {
    this.maybeRetryRedis();
    if (this.redisClient?.isOpen) {
      try {
        const key = `codemode:rl:${clientId}`;
        const current = await this.redisClient.get(key);
        const count = current ? parseInt(current, 10) : 0;
        return Math.max(0, this.config.maxExecutionsPerMinute - count);
      } catch (err: unknown) {
        logger.debug("Redis rate limit remaining check failed, falling back to memory", {
          module: "CODEMODE",
          error: toRedactedError(err),
        });
      }
    }

    const existing = this.rateLimitMap.get(clientId);
    if (!existing || Date.now() >= existing.resetTime) {
      return this.config.maxExecutionsPerMinute;
    }
    return Math.max(0, this.config.maxExecutionsPerMinute - existing.count);
  }

  /**
   * Sanitize and truncate result if too large
   */
  sanitizeResult(result: unknown): unknown {
    if (result === undefined) {
      return undefined;
    }

    try {
      // Fail closed on circular or non-JSON-serializable values before bounded-depth sanitization
      if (JSON.stringify(result) === undefined) {
        throw new InternalError("Not serializable");
      }
      const redactedResult = redactObject(result, 0, 15);
      const sanitizedResult = sanitizePromptInjection(redactedResult);
      const serialized = JSON.stringify(sanitizedResult);

      if (serialized === undefined) {
        throw new InternalError("Not serializable");
      }

      if (serialized.length > this.config.maxResultSize) {
        return {
          _truncated: true,
          _originalSize: serialized.length,
          _maxSize: this.config.maxResultSize,
          preview: serialized.substring(0, 1000) + "...",
        };
      }
      
      return sanitizedResult;
    } catch {
      return {
        _error: "Result could not be serialized",
        _type: typeof result,
      };
    }
  }

  /**
   * Log execution for audit purposes
   */
  auditLog(execution: ExecutionRecord): void {
    const { id, clientId, codePreview, result, readonly } = execution;

    const logContext = {
      module: "CODEMODE" as const,
      operation: "execute",
      entityId: id,
      clientId: clientId ?? "anonymous",
      readonly,
      success: result.success,
      wallTimeMs: result.metrics.wallTimeMs,
      memoryUsedMb: result.metrics.memoryUsedMb,
    };

    if (result.success) {
      // codePreview is already redacted by createExecutionRecord
      const safePreview = codePreview.substring(0, 50);
      logger.info(`Code execution completed: ${safePreview}...`, logContext);
    } else {
      const safeError = result.error
        ? redactString(result.error)
        : "unknown error";
      const safeStack = result.stack
        ? redactString(result.stack)
        : undefined;

      logger.warning(`Code execution failed: ${safeError}`, {
        ...logContext,
        ...(safeError !== "unknown error" ? { errorMessage: safeError } : {}),
        ...(safeStack !== undefined ? { stack: safeStack } : {}),
      });
    }
  }

  /**
   * Create execution record for audit
   */
  createExecutionRecord(
    code: string,
    result: SandboxResult,
    readonly: boolean,
    clientId?: string,
  ): ExecutionRecord {
    const redactedCode = redactString(code);
    return {
      id: crypto.randomUUID(),
      clientId,
      timestamp: new Date(),
      codePreview: redactedCode.length > 200
        ? redactedCode.substring(0, 200) + "..."
        : redactedCode,
      result,
      readonly,
    };
  }

  /**
   * Clean up old rate limit entries
   */
  cleanupRateLimits(): void {
    const now = Date.now();
    for (const [clientId, entry] of this.rateLimitMap) {
      if (now >= entry.resetTime) {
        this.rateLimitMap.delete(clientId);
      }
    }
  }

  /**
   * Release rate-limit cleanup timer and any open Redis connection.
   */
  async close(): Promise<void> {
    this.closed = true;
    if (this.cleanupTimer !== null) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    if (this.redisInitPromise) {
      await this.redisInitPromise;
      this.redisInitPromise = undefined;
    }
    if (this.redisClient !== undefined) {
      const client = this.redisClient;
      this.redisClient = undefined;
      if (client.isOpen) {
        try {
          await client.quit();
        } catch (err: unknown) {
          logger.warning("Error closing Redis client in CodeModeSecurityManager", {
            module: "CODEMODE",
            error: toRedactedError(err),
          });
          await Promise.resolve(client.disconnect?.()).catch(() => undefined);
        }
      } else {
        await Promise.resolve(client.disconnect?.()).catch(() => undefined);
      }
    }
  }
}
