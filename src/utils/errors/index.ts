/**
 * db-mcp Enhanced Error System
 *
 * Barrel re-export — preserves the original public API.
 */

export { ErrorCategory } from "./categories.js";
export { findSuggestion, suggestTableName, suggestColumnName, suggestToolName } from "./suggestions.js";
export { DbMcpError } from "./base.js";
export {
  ValidationError,
  ConnectionError,
  QueryError,
  PermissionError,
  ResourceNotFoundError,
  ConfigurationError,
  InternalError,
  AuthenticationError,
  AuthorizationError,
  TransactionError,
  ExtensionNotAvailableError,
  TimeoutError,
  RateLimitError,
  ConflictError,
} from "./classes.js";
export {
  type ErrorResponse,
  type ErrorContext,
  formatHandlerError,
  wrapError,
  isDbMcpError,
} from "./format.js";
export {
  getErrorCode,
  getErrorResourceName,
  isRowidColumnNotFound,
} from "./guards.js";
