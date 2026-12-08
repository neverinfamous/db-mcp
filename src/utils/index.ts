/**
 * db-mcp - Utils Module Public Exports
 */

export {
  Logger,
  ModuleLogger,
  logger,
  createModuleLogger,
  createErrorCode,
  ERROR_CODES,
  type LogLevel,
  type LogContext,
  type LogModule,
  type ErrorCode,
} from "./logger/index.js";

export { UnsafeWhereClauseError, sanitizeWhereClause } from "./where-clause.js";

export {
  InvalidIdentifierError,
  validateIdentifier,
  sanitizeIdentifier,
  sanitizeTableName,
  sanitizeColumnRef,
  sanitizeIdentifiers,
  createColumnList,
  sanitizeIndexName,
  quoteIdentifier,
  quoteSingleIdentifier,
  needsQuoting,
  validateColumnType,
  parseTableReference,
  splitDottedTableColumn,
  unquoteIdentifier,
} from "./identifiers.js";

export { validateSameDirPath } from "./validate-path.js";

export {
  validateJsonPath,
  validateAggregateFunction,
  validateSafeExpression,
} from "./validate-json-path.js";

export {
  estimateTokens,
  estimateJsonTokens,
  recordPrecomputedTokenEstimate,
  getPrecomputedTokenEstimate,
  replaceTrailingTokenEstimate,
  type ContentType,
} from "./tokens.js";

export * from "./security-utils.js";
export { sanitizePromptInjection } from "./security-utils.js";

export { STREAM_CHUNK_SIZE, streamResultRows } from "./stream-utils.js";
export { checkDatabaseAccessibility } from "./health.js";
