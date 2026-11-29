/**
 * db-mcp - Code Mode Types
 *
 * Type definitions for the sandboxed code execution environment.
 */

import type { ToolGroup } from "../types/index.js";

// =============================================================================
// Sandbox Configuration
// =============================================================================

/**
 * Options for sandbox execution
 */
export interface SandboxOptions {
  /** Memory limit in MB (default: 128) */
  memoryLimitMb?: number;
  /** Execution timeout in milliseconds (default: 30000) */
  timeoutMs?: number;
  /**
   * @deprecated Unused by isolated-vm sandbox execution; retained for config compatibility.
   */
  cpuLimitMs?: number;
}

/**
 * Options for the sandbox pool
 */
export interface PoolOptions {
  /** Maximum warm idle instances retained in pool (default: 2) */
  minInstances?: number;
  /** Maximum instances in pool (default: 10) */
  maxInstances?: number;
  /**
   * @deprecated Unused by SandboxPool; retained for config compatibility.
   */
  idleTimeoutMs?: number;
}

/**
 * Default sandbox configuration
 */
export const DEFAULT_SANDBOX_OPTIONS: Required<SandboxOptions> = {
  memoryLimitMb: 128,
  timeoutMs: 5000,
  cpuLimitMs: 10000,
};

/**
 * Default pool configuration
 */
export const DEFAULT_POOL_OPTIONS: Required<PoolOptions> = {
  minInstances: 2,
  maxInstances: 10,
  idleTimeoutMs: 60000,
};

// =============================================================================
// Execution Results
// =============================================================================

/**
 * Metrics collected during sandbox execution
 */
export interface ExecutionMetrics {
  /** Wall clock time in milliseconds */
  wallTimeMs: number;
  /** CPU time consumed in milliseconds */
  cpuTimeMs: number;
  /** Peak memory usage in MB */
  memoryUsedMb: number;
}

/**
 * Result of sandbox code execution
 */
export interface SandboxResult {
  /** Whether execution completed successfully */
  success: boolean;
  /** Return value from the code (if successful) */
  result?: unknown;
  /** Error message (if failed) */
  error?: string | undefined;
  /** Stack trace (if failed) */
  stack?: string | undefined;
  /** Execution logs */
  logs?: string[];
  /** Execution metrics */
  metrics: ExecutionMetrics;
}

// =============================================================================
// Security Configuration
// =============================================================================

/**
 * Security configuration for code validation
 */
export interface SecurityConfig {
  /** Maximum code length in bytes (default: 50KB) */
  maxCodeLength: number;
  /** Maximum executions per minute per client (default: 60) */
  maxExecutionsPerMinute: number;
  /** Maximum result size in bytes (default: 10MB) */
  maxResultSize: number;
  /** Patterns to block in code */
  blockedPatterns: RegExp[];
}

/**
 * Default security configuration
 */
export const DEFAULT_SECURITY_CONFIG: SecurityConfig = {
  maxCodeLength: 50 * 1024, // 50KB
  maxExecutionsPerMinute: 10,
  maxResultSize: 10 * 1024 * 1024, // 10MB
  blockedPatterns: [
    /\brequire\s*\(/, // No require()
    /(?<!\.\s*)\bimport\s*\(/, // No dynamic import() (allow obj.import() method calls)
    /\bprocess\./, // No process access
    /\bglobal\./, // No global access
    /\bglobalThis\./, // No globalThis access
    /\beval\b/, // No eval() or indirect eval
    /\bFunction\b/, // No Function constructor
    /\b__proto__\b/, // No prototype pollution
    /\bconstructor\s*\.\s*constructor/, // No constructor chaining
    /(?:\b\w+|\)|\])\s*\.\s*constructor\s*(?:\(|`)/, // Block constructor execution bypass
    /\[['"]constructor['"]\]/i, // No bracket-notation constructor access
    /(?!\b(?:return|throw|new|await|typeof|void|delete|yield|in|instanceof|case|of|default)\b)(?:\b[A-Za-z_$][\w$]*|\)|\])[ \t]*\[[^[\]+]*\+[^[\]]*\]/, // Block string concatenation inside brackets (e.g. obj[a + b])
    /\[[ \t]*`(?:[^`[\]$]|\$(?!\{))*\$\{[^`[\]]*`[ \t]*\]/, // Block template literal interpolation inside brackets
    /\[[^[\]]*(?:constructor|proto)/i, // No bracket-notation dynamic property access
    /\bWebAssembly\b/, // No WebAssembly access
    /\bSharedArrayBuffer\b/, // No SharedArrayBuffer access
    /\bReflect\s*\./i, // No Reflect API access (getPrototypeOf, ownKeys, construct, etc.)
    /\bSymbol\b/i, // No Symbol access (hasInstance, toPrimitive, etc.)
    /\bnew\s+Proxy\s*\(/i, // No Proxy construction
    /\bchild_process/, // No child processes
    /\bfs\./, // No filesystem
    /\bnet\./, // No networking
    /\bhttp\./, // No HTTP
    /\bhttps\./, // No HTTPS
    /\bfetch\s*\(/, // No fetch()
    /\bWebSocket\b/, // No WebSocket
    /\bObject\.getPrototypeOf/, // No getPrototypeOf
    /\bObject\.setPrototypeOf/, // No setPrototypeOf
    /\b__defineGetter__/, // No __defineGetter__
    /\bObject\.defineProperty/, // No Object.defineProperty
    /\bObject\.defineProperties/, // No Object.defineProperties
  ],
};

/**
 * Validation result from security checks
 */
export interface ValidationResult {
  /** Whether the code passed validation */
  valid: boolean;
  /** Validation errors (if any) */
  errors: string[];
}

/**
 * Execution record for audit logging
 */
export interface ExecutionRecord {
  /** Unique execution ID */
  id: string;
  /** Client identifier (for rate limiting) */
  clientId?: string | undefined;
  /** Timestamp of execution start */
  timestamp: Date;
  /** Code that was executed (truncated for logging) */
  codePreview: string;
  /** Execution result */
  result: SandboxResult;
  /** Whether code was in readonly mode */
  readonly: boolean;
}

// =============================================================================
// API Types
// =============================================================================

/**
 * Function type for API bindings injected into the sandbox
 */
export type ApiBindingFn = (...args: unknown[]) => Promise<unknown>;

/**
 * Map of API bindings injected into the sandbox
 */
export type ApiBindings = Record<string, Record<string, ApiBindingFn> | ApiBindingFn>;

/**
 * Tool group API interface - each group exposes its tools as methods
 */
export interface GroupApi {
  /** Tool group name */
  readonly groupName: ToolGroup;
}

/**
 * Options passed to sqlite_execute_code tool
 */
export interface ExecuteCodeOptions {
  /** TypeScript code to execute */
  code: string;
  /** Timeout in milliseconds (max 30000) */
  timeout?: number;
  /** Restrict to read-only operations */
  readonly?: boolean;
}

/**
 * Result returned by sqlite_execute_code tool
 */
export interface ExecuteCodeResult {
  /** Whether execution succeeded */
  success: boolean;
  /** Return value from the code */
  result?: unknown;
  /** Error message (if failed) */
  error?: string;
  /** Execution logs */
  logs?: string[];
  /** Execution metrics */
  metrics: ExecutionMetrics;
}

// =============================================================================
// Worker RPC Types
// =============================================================================

/**
 * RPC request from worker thread to main thread.
 * Sent over the MessagePort to invoke API methods on the main thread.
 */
export interface RpcRequest {
  /** Unique request ID for correlating responses */
  id: number;
  /** API group name (e.g., "core", "json") */
  group: string;
  /** Method name within the group (e.g., "readQuery") */
  method: string;
  /** Arguments to pass to the method */
  args: unknown[];
}

/**
 * RPC response from main thread to worker thread.
 * Sent back over the MessagePort with the result or error.
 */
export interface RpcResponse {
  /** Matching request ID */
  id: number;
  /** Return value from the method (if successful) */
  result?: unknown;
  /** Error message (if failed) */
  error?: string;
}
