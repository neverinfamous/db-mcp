/**
 * Specific Error Classes
 *
 * Typed error subclasses for each ErrorCategory.
 */

import { ErrorCategory } from "./categories.js";
import { DbMcpError } from "./base.js";

/**
 * Validation error for invalid inputs
 */
export class ValidationError extends DbMcpError {
  constructor(
    message: string,
    code = "VALIDATION_ERROR",
    options?: {
      suggestion?: string | undefined;
      details?: Record<string, unknown> | undefined;
      cause?: Error | undefined;
    },
  ) {
    super(message, code, ErrorCategory.VALIDATION, {
      ...options,
      recoverable: false,
    });
  }
}

/**
 * Connection error for database connectivity issues
 */
export class ConnectionError extends DbMcpError {
  constructor(
    message: string,
    code = "CONNECTION_ERROR",
    options?: {
      suggestion?: string | undefined;
      details?: Record<string, unknown> | undefined;
      cause?: Error | undefined;
    },
  ) {
    super(message, code, ErrorCategory.CONNECTION, {
      ...options,
      recoverable: true, // Connection errors are often transient
    });
  }
}

/**
 * Query error for SQL execution failures
 */
export class QueryError extends DbMcpError {
  constructor(
    message: string,
    code = "QUERY_ERROR",
    options?: {
      suggestion?: string | undefined;
      details?: Record<string, unknown> | undefined;
      sql?: string | undefined;
      cause?: Error | undefined;
    },
  ) {
    super(message, code, ErrorCategory.QUERY, {
      ...options,
      details: {
        ...options?.details,
        sql: options?.sql,
      },
      recoverable: false,
    });
  }
}

/**
 * Permission error for authorization failures
 */
export class PermissionError extends DbMcpError {
  constructor(
    message: string,
    code = "PERMISSION_ERROR",
    options?: {
      suggestion?: string | undefined;
      details?: Record<string, unknown> | undefined;
      cause?: Error | undefined;
    },
  ) {
    super(message, code, ErrorCategory.PERMISSION, {
      ...options,
      recoverable: false,
    });
  }
}

/**
 * Resource not found error
 */
export class ResourceNotFoundError extends DbMcpError {
  constructor(
    message: string,
    code = "RESOURCE_NOT_FOUND",
    options?: {
      suggestion?: string | undefined;
      resourceType?: string | undefined;
      resourceName?: string | undefined;
      details?: Record<string, unknown> | undefined;
      cause?: Error | undefined;
    },
  ) {
    super(message, code, ErrorCategory.RESOURCE, {
      ...options,
      details: {
        ...options?.details,
        resourceType: options?.resourceType,
        resourceName: options?.resourceName,
      },
      recoverable: false,
    });
  }
}

/**
 * Configuration error
 */
export class ConfigurationError extends DbMcpError {
  constructor(
    message: string,
    code = "CONFIG_ERROR",
    options?: {
      suggestion?: string | undefined;
      details?: Record<string, unknown> | undefined;
      cause?: Error | undefined;
    },
  ) {
    super(message, code, ErrorCategory.CONFIGURATION, {
      ...options,
      recoverable: false,
    });
  }
}

/**
 * Internal error for unexpected failures
 */
export class InternalError extends DbMcpError {
  constructor(
    message: string,
    code = "INTERNAL_ERROR",
    options?: {
      suggestion?: string | undefined;
      details?: Record<string, unknown> | undefined;
      cause?: Error | undefined;
    },
  ) {
    super(message, code, ErrorCategory.INTERNAL, {
      ...options,
      recoverable: false,
    });
  }
}

/**
 * Authentication error (401-type: invalid credentials, expired tokens)
 */
export class AuthenticationError extends DbMcpError {
  constructor(
    message: string,
    code = "AUTHENTICATION_ERROR",
    options?: {
      suggestion?: string | undefined;
      details?: Record<string, unknown> | undefined;
      cause?: Error | undefined;
    },
  ) {
    super(message, code, ErrorCategory.AUTHENTICATION, {
      ...options,
      recoverable: false,
    });
  }
}

/**
 * Authorization error (403-type: insufficient permissions)
 */
export class AuthorizationError extends DbMcpError {
  constructor(
    message: string,
    code = "AUTHORIZATION_ERROR",
    options?: {
      suggestion?: string | undefined;
      details?: Record<string, unknown> | undefined;
      cause?: Error | undefined;
    },
  ) {
    super(message, code, ErrorCategory.AUTHORIZATION, {
      ...options,
      recoverable: false,
    });
  }
}

/**
 * Transaction error for commit/rollback/savepoint failures
 */
export class TransactionError extends DbMcpError {
  constructor(
    message: string,
    code = "TRANSACTION_ERROR",
    options?: {
      suggestion?: string | undefined;
      details?: Record<string, unknown> | undefined;
      cause?: Error | undefined;
    },
  ) {
    super(message, code, ErrorCategory.QUERY, {
      ...options,
      recoverable: true, // Transaction errors are often retriable
    });
  }
}

/**
 * Extension not available error
 *
 * Used when a required SQLite extension (SpatiaLite, CSV, R-Tree, etc.)
 * is not installed or cannot be loaded in the current runtime.
 */
export class ExtensionNotAvailableError extends DbMcpError {
  constructor(
    extensionName: string,
    options?: {
      suggestion?: string | undefined;
      details?: Record<string, unknown> | undefined;
      cause?: Error | undefined;
      wasmLimitation?: boolean | undefined;
    },
  ) {
    const isWasm =
      options?.wasmLimitation ?? options?.details?.["wasmLimitation"] ?? false;
    const baseMessage = `Extension '${extensionName}' is not installed or available`;
    const message =
      isWasm === true ? `${baseMessage} in WASM mode` : baseMessage;

    super(message, "EXTENSION_MISSING", ErrorCategory.CONFIGURATION, {
      suggestion:
        options?.suggestion ??
        `Install or enable the '${extensionName}' extension. Check environment variable or CLI flag configuration.`,
      details: {
        extension: extensionName,
        ...options?.details,
        ...(isWasm === true ? { wasmLimitation: true } : {}),
      },
      recoverable: false,
      cause: options?.cause,
    });
  }
}

/**
 * Timeout error for execution timeouts (e.g., Code Mode sandbox)
 */
export class TimeoutError extends DbMcpError {
  constructor(
    message: string,
    code = "TIMEOUT_ERROR",
    options?: {
      suggestion?: string | undefined;
      details?: Record<string, unknown> | undefined;
      timeoutMs?: number | undefined;
      cause?: Error | undefined;
    },
  ) {
    super(message, code, ErrorCategory.TIMEOUT, {
      ...options,
      details: {
        ...options?.details,
        timeoutMs: options?.timeoutMs,
      },
      recoverable: true, // Timeouts are retriable with increased timeout or simplified logic
    });
  }
}

/**
 * Rate limit error for programmatic detection of rate limit enforcement
 */
export class RateLimitError extends DbMcpError {
  constructor(
    message: string,
    code = "RATE_LIMIT_ERROR",
    options?: {
      suggestion?: string | undefined;
      details?: Record<string, unknown> | undefined;
      retryAfterMs?: number | undefined;
      limit?: number | undefined;
      cause?: Error | undefined;
    },
  ) {
    super(message, code, ErrorCategory.RATE_LIMIT, {
      ...options,
      details: {
        ...options?.details,
        retryAfterMs: options?.retryAfterMs,
        limit: options?.limit,
      },
      recoverable: true, // Rate limits are transient — retry after backoff
    });
  }
}

/**
 * Conflict error for optimistic concurrency violations
 *
 * Used when a concurrent modification is detected (e.g., version mismatch
 * during an optimistic locking update). Retry after re-reading current state.
 */
export class ConflictError extends DbMcpError {
  constructor(
    message: string,
    code = "CONFLICT_ERROR",
    options?: {
      suggestion?: string | undefined;
      details?: Record<string, unknown> | undefined;
      conflictType?: string | undefined;
      cause?: Error | undefined;
    },
  ) {
    super(message, code, ErrorCategory.CONFLICT, {
      ...options,
      details: {
        ...options?.details,
        conflictType: options?.conflictType,
      },
      recoverable: true, // Conflicts are retriable after re-reading current state
    });
  }
}
