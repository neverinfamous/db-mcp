/**
 * db-mcp - Code Mode Security
 *
 * Input validation, rate limiting, and audit logging for code execution.
 */

import { metrics } from "../observability/metrics.js";
import { logger } from "../utils/logger/index.js";
import {
  DEFAULT_SECURITY_CONFIG,
  type SecurityConfig,
  type ValidationResult,
  type ExecutionRecord,
  type SandboxResult,
} from "./types.js";
import { redactString } from "../utils/redaction.js";
import { stripJsComments } from "./comment-stripper.js";
import {
  sanitizeCodeModeErrorText,
  sanitizeCodeModeLogList,
  sanitizeCodeModeResultCore,
} from "./security-sanitize.js";
import {
  compileBlockedPattern,
  findFirstBlockedPattern,
  type CompiledBlockedPattern,
} from "./security-patterns.js";
import {
  checkRedisRateLimitCount,
  connectCodeModeRedisClient,
  toRedactedError,
  type LazyRedisClient,
} from "./security-redis.js";

const UNICODE_ESCAPE_SEQ_RE =
  /\\u[0-9a-fA-F]{4}|\\u\{[0-9a-fA-F]+\}|\\x[0-9a-fA-F]{2}/i;
const NON_ASCII_RE = /[\u0080-\uffff]/;

/**
 * Security manager for Code Mode executions
 */
export class CodeModeSecurityManager {
  private readonly config: SecurityConfig;
  private readonly compiledBlockedPatterns: CompiledBlockedPattern[];
  private readonly redisUrl: string | undefined;
  private readonly rateLimitMap = new Map<string, { count: number; resetTime: number }>();
  private readonly validationCache = new Map<string, ValidationResult>();
  private static readonly MAX_VALIDATION_CACHE_SIZE = 256;
  private redisClient?: LazyRedisClient | undefined;
  private redisInitPromise?: Promise<void> | undefined;
  private lastRedisRetryAt = 0;
  private closed = false;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;
  private static readonly REDIS_RETRY_COOLDOWN_MS = 10_000;

  constructor(config?: Partial<SecurityConfig>) {
    this.config = { ...DEFAULT_SECURITY_CONFIG, ...config };
    this.compiledBlockedPatterns = this.config.blockedPatterns.map(
      compileBlockedPattern,
    );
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
    this.redisInitPromise = connectCodeModeRedisClient(
      this.redisUrl,
      () => this.closed,
      (client) => {
        this.redisClient = client;
      },
    ).finally(() => {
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

    const maxLen = this.config.maxCodeLength;
    if (
      code.length > maxLen ||
      (code.length * 3 > maxLen && Buffer.byteLength(code, "utf8") > maxLen)
    ) {
      errors.push(
        `Code exceeds maximum length of ${String(maxLen)} bytes`,
      );
      return { valid: false, errors };
    }

    const cached = this.validationCache.get(code);
    if (cached !== undefined) {
      this.validationCache.delete(code);
      this.validationCache.set(code, cached);
      return { valid: cached.valid, errors: [...cached.errors] };
    }

    if (code.includes("\\")) {
      // Check for Unicode escape sequences which could bypass pattern matching
      const hasUnicodeEscapes = UNICODE_ESCAPE_SEQ_RE.test(code);
      if (hasUnicodeEscapes) {
        errors.push("Unicode escape sequences in identifiers are not allowed");
        const denied: ValidationResult = { valid: false, errors };
        this.cacheValidationResult(code, denied);
        return { valid: false, errors: [...errors] };
      }
    }

    // Normalize non-ASCII and strip comments before testing blocked patterns
    const normalizedCode = NON_ASCII_RE.test(code)
      ? code.normalize("NFKC")
      : code;
    const strippedCode = stripJsComments(normalizedCode);
    const matchedPattern = findFirstBlockedPattern(
      strippedCode,
      this.compiledBlockedPatterns,
    );
    if (matchedPattern !== undefined) {
      errors.push(`Blocked pattern detected: ${matchedPattern.source}`);
    }

    const result: ValidationResult = {
      valid: errors.length === 0,
      errors,
    };
    this.cacheValidationResult(code, result);
    return { valid: result.valid, errors: [...errors] };
  }

  private cacheValidationResult(code: string, result: ValidationResult): void {
    if (this.validationCache.size >= CodeModeSecurityManager.MAX_VALIDATION_CACHE_SIZE) {
      const oldestKey = this.validationCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.validationCache.delete(oldestKey);
      }
    }
    this.validationCache.set(code, result);
  }

  /**
   * Check rate limit for a client
   * @returns true if within limits, false if rate limited
   */
  async checkRateLimit(clientId: string): Promise<boolean> {
    this.maybeRetryRedis();
    if (this.redisClient?.isOpen) {
      try {
        const allowed = await checkRedisRateLimitCount(
          this.redisClient,
          clientId,
          this.config.maxExecutionsPerMinute,
        );
        if (!allowed) {
          metrics.recordRedisRateLimitExceeded();
        }
        return allowed;
      } catch (err: unknown) {
        metrics.recordRedisFallbackToMemory();
        logger.error("Redis rate limit error, falling back to memory", {
          module: "CODEMODE",
          error: toRedactedError(err),
        });
      }
    } else if (this.redisUrl !== undefined) {
      metrics.recordRedisFallbackToMemory();
    }

    const now = Date.now();
    const windowMs = 60000; // 1 minute window

    const existing = this.rateLimitMap.get(clientId);

    if (!existing || now >= existing.resetTime) {
      if (this.rateLimitMap.size > 10000) {
        // Evict oldest 1000 items without copying all keys to an intermediate array
        let evicted = 0;
        for (const key of this.rateLimitMap.keys()) {
          this.rateLimitMap.delete(key);
          if (++evicted >= 1000) break;
        }
      }
      // Start new window and move refreshed entry to newest LRU position
      if (existing) {
        this.rateLimitMap.delete(clientId);
      }
      this.rateLimitMap.set(clientId, {
        count: 1,
        resetTime: now + windowMs,
      });
      return true;
    }

    if (existing.count >= this.config.maxExecutionsPerMinute) {
      if (this.redisUrl !== undefined) {
        metrics.recordRedisRateLimitExceeded();
      }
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
        const trimmed = current?.trim() ?? "";
        const count =
          /^\d+$/.test(trimmed) && Number.isSafeInteger(Number(trimmed))
            ? Number(trimmed)
            : 0;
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
   * Sanitize and truncate result if too large, returning exact serialized
   * byte count when computed so downstream token estimation avoids re-stringifying.
   */
  sanitizeResultWithMeta(
    result: unknown,
    skipPreStringify = false,
    rawResultBytes?: number,
  ): { result: unknown; serializedBytes?: number } {
    return sanitizeCodeModeResultCore(
      result,
      this.config.maxResultSize,
      skipPreStringify,
      true,
      rawResultBytes,
    );
  }

  /** Fast string sanitizer for sandbox error envelopes without JSON re-serialization. */
  sanitizeErrorText(error: string): string {
    return sanitizeCodeModeErrorText(error, this.config.maxResultSize);
  }

  /** Fast log array sanitizer avoiding JSON stringify/byte-length when well under maxResultSize. */
  sanitizeLogList(logs: readonly string[]): string[] {
    return sanitizeCodeModeLogList(logs, this.config.maxResultSize);
  }

  /**
   * Sanitize and truncate result if too large
   */
  sanitizeResult(result: unknown): unknown {
    return sanitizeCodeModeResultCore(
      result,
      this.config.maxResultSize,
      false,
      false,
    ).result;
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
    const previewSlice = code.length > 512 ? code.slice(0, 512) : code;
    const redactedCode = redactString(previewSlice);
    return {
      id: crypto.randomUUID(),
      clientId,
      timestamp: new Date(),
      codePreview:
        redactedCode.length > 200
          ? redactedCode.substring(0, 200) + "..."
          : code.length > 512
            ? redactedCode + "..."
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
   * Configured per-minute execution rate limit.
   */
  getMaxExecutionsPerMinute(): number {
    return this.config.maxExecutionsPerMinute;
  }

  /**
   * Release rate-limit cleanup timer and any open Redis connection.
   */
  async close(): Promise<void> {
    this.closed = true;
    metrics.setRedisConnected("codemode", false);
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
