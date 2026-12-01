/**
 * Error Suggestions - Query, Connection, Permission, Codemode & Runtime Rules
 */

import { ErrorCategory } from "./categories.js";
import type { ErrorSuggestionRule } from "./suggestions-validation-resource.js";

export const QUERY_RUNTIME_SUGGESTIONS: ErrorSuggestionRule[] = [
  // JSON-specific errors — often caused by wrong column name
  {
    pattern: /malformed JSON/i,
    suggestion:
      "The JSON data is malformed, or it is too deeply nested for SQLite to parse. This also commonly occurs when the column name is incorrect — SQLite treats the unresolved identifier as a literal string. Verify the column exists with sqlite_describe_table.",
    category: ErrorCategory.QUERY,
    code: "MALFORMED_JSON",
  },
  {
    pattern: /JSON cannot hold BLOB values/i,
    suggestion:
      "SQLite JSON functions cannot process BLOB data directly. You must convert the BLOB to text (e.g., using hex() or casting) or omit it from the JSON operation.",
    category: ErrorCategory.VALIDATION,
    code: "TYPE_MISMATCH",
  },

  // FTS5 syntax errors (must come before general syntax error)
  {
    pattern: /fts5: syntax error near/i,
    suggestion:
      "FTS5 query syntax error. Check for unbalanced quotes, parentheses, or invalid boolean operators (AND, OR, NOT).",
    category: ErrorCategory.VALIDATION,
    code: "FTS_SYNTAX_ERROR",
  },
  // Query errors
  {
    pattern: /misuse of aggregate/i,
    suggestion:
      "Cannot nest aggregate functions or use them in this context. For JSON aggregation tools, remember they wrap values in json_group_array/object. Use json_group_object with aggregateFunction parameter for standard aggregates.",
    category: ErrorCategory.QUERY,
    code: "QUERY_ERROR",
  },
  {
    pattern: /aggregate functions are not allowed in the GROUP BY clause/i,
    suggestion: "Cannot use aggregate functions in the GROUP BY clause.",
    category: ErrorCategory.QUERY,
    code: "QUERY_ERROR",
  },
  {
    pattern: /database (?:table |(?:['"]?([^\s'"]+)['"]? )?)?is locked/i,
    requiredKeyword: "is locked",
    suggestion:
      "The database or table is locked by an active transaction, unfinalized statement, or temporary table. Close active transactions or wait before retrying.",
    category: ErrorCategory.RESOURCE,
    code: "DB_LOCKED",
  },
  {
    pattern: /syntax error|unrecognized token/i,
    suggestion:
      "Check SQL syntax. Common issues: missing quotes, commas, parentheses, unrecognized tokens, or reserved word conflicts.",
    category: ErrorCategory.QUERY,
    code: "QUERY_ERROR",
  },
  {
    pattern: /The supplied SQL string contains no statements/i,
    suggestion:
      "The supplied SQL string contains no statements. Ensure that the statement is not empty.",
    category: ErrorCategory.VALIDATION,
    code: "EMPTY_STATEMENT",
  },
  {
    pattern:
      /ON CONFLICT clause does not match any PRIMARY KEY or UNIQUE constraint/i,
    suggestion:
      "The specified ON CONFLICT target column does not have a PRIMARY KEY or UNIQUE constraint. Ensure the correct ID column is specified and that it has a unique constraint.",
    category: ErrorCategory.VALIDATION,
    code: "CONSTRAINT_MISSING",
  },
  {
    pattern: /UNIQUE constraint failed/i,
    suggestion:
      "A row with this value already exists. Use UPDATE to modify existing data or check for duplicates.",
    category: ErrorCategory.QUERY,
    code: "CONSTRAINT_VIOLATION",
  },
  {
    pattern: /cannot modify .* because it is a view/i,
    requiredKeyword: "because it is a view",
    suggestion:
      "Cannot perform write operations (INSERT/UPDATE/DELETE) directly on a view unless INSTEAD OF triggers are defined.",
    category: ErrorCategory.VALIDATION,
    code: "VIEW_MODIFICATION_FAILED",
  },
  {
    pattern: /table .* may not be modified/i,
    requiredKeyword: "may not be modified",
    suggestion: "Cannot modify system tables directly.",
    category: ErrorCategory.VALIDATION,
    code: "SYSTEM_TABLE_MODIFICATION_FAILED",
  },
  {
    pattern: /FOREIGN KEY constraint failed/i,
    suggestion:
      "Foreign key constraint failed. For INSERT/UPDATE, ensure the parent record exists. For DELETE/DROP TABLE, ensure no child records reference this row/table.",
    category: ErrorCategory.QUERY,
    code: "CONSTRAINT_VIOLATION",
  },
  {
    pattern: /cannot (?:UPDATE|INSERT into) generated column/i,
    suggestion:
      "Generated columns are computed automatically from their expression and cannot be directly inserted or updated. Modify the underlying source columns instead.",
    category: ErrorCategory.VALIDATION,
    code: "GENERATED_COLUMN_MODIFICATION",
  },
  {
    pattern: /cannot drop (?:(PRIMARY KEY|UNIQUE|generated|STORED) )?column/i,
    suggestion:
      "Cannot drop a column that is the only remaining column in the table or is part of a PRIMARY KEY, UNIQUE, or foreign key constraint.",
    category: ErrorCategory.VALIDATION,
    code: "DROP_COLUMN_FAILED",
  },
  {
    pattern:
      /index associated with UNIQUE or PRIMARY KEY constraint cannot be dropped/i,
    suggestion:
      "Cannot drop an index that is automatically created for a PRIMARY KEY or UNIQUE constraint. Drop the constraint or table instead.",
    category: ErrorCategory.VALIDATION,
    code: "DROP_INDEX_FAILED",
  },
  {
    pattern: /NOT NULL constraint failed/i,
    suggestion:
      "A required column is missing a value. Provide a value or set a default.",
    category: ErrorCategory.QUERY,
    code: "CONSTRAINT_VIOLATION",
  },
  {
    pattern: /CHECK constraint failed/i,
    suggestion:
      "The value does not meet the column's check constraint requirements.",
    category: ErrorCategory.QUERY,
    code: "CONSTRAINT_VIOLATION",
  },
  {
    pattern: /incomplete input/i,
    suggestion:
      "SQL statement is incomplete. Check for missing clauses, closing parentheses, or semicolons.",
    category: ErrorCategory.QUERY,
  },
  {
    pattern: /more than one statement/i,
    suggestion:
      "Only one SQL statement per call is allowed. Split multiple statements into separate calls or use sqlite_execute_code for multi-step operations.",
    category: ErrorCategory.QUERY,
  },
  {
    pattern: /too (few|many) parameter/i,
    suggestion:
      "Incorrect number of parameter values provided for the prepared statement placeholders (?). Ensure params array length matches the number of ? placeholders in the query.",
    category: ErrorCategory.QUERY,
    code: "PARAMETER_MISMATCH",
  },
  {
    pattern:
      /missing named parameter|anonymous parameters cannot be used|cannot bind parameters/i,
    suggestion:
      "Named parameter binding mismatch. Ensure all named placeholders (:name, $name, @name) in the query have corresponding keys in the parameters object.",
    category: ErrorCategory.QUERY,
    code: "PARAMETER_MISMATCH",
  },
  {
    pattern: /too many SQL variables/i,
    suggestion:
      "Too many parameters were provided. SQLite has a limit on the number of variables in a single statement (typically 999 or 32766). Consider chunking your data or using a temporary table.",
    category: ErrorCategory.VALIDATION,
    code: "TOO_MANY_VARIABLES",
  },
  {
    pattern: /too many terms in compound SELECT/i,
    suggestion:
      "Query exceeds SQLite's maximum allowed terms in a compound SELECT. Reduce the number of UNION/INTERSECT/EXCEPT clauses.",
    category: ErrorCategory.QUERY,
    code: "TOO_MANY_TERMS",
  },
  {
    pattern: /Expression tree is too large/i,
    suggestion:
      "Query exceeds SQLite's maximum expression tree depth limit. Simplify the query by reducing nested operations or deeply chained expressions.",
    category: ErrorCategory.QUERY,
    code: "EXPRESSION_TREE_TOO_LARGE",
  },

  // Connection errors
  {
    pattern: /not connected/i,
    suggestion:
      "Database connection not established. Ensure the database is configured and connected.",
    category: ErrorCategory.CONNECTION,
  },
  {
    pattern: /cannot start a transaction within a transaction/i,
    suggestion:
      "A transaction is already active. Commit or rollback the current transaction first, or use sqlite_transaction_execute for atomic multi-statement operations.",
    category: ErrorCategory.QUERY,
    code: "TRANSACTION_CONFLICT",
  },
  {
    pattern: /cannot VACUUM from within a transaction/i,
    suggestion:
      "VACUUM cannot be run from within a transaction. Commit or rollback the current transaction first.",
    category: ErrorCategory.QUERY,
    code: "TRANSACTION_CONFLICT",
  },
  {
    pattern: /cannot change (into|out of) wal mode from within a transaction/i,
    suggestion:
      "Cannot change WAL mode from within a transaction. Commit or rollback the current transaction first.",
    category: ErrorCategory.QUERY,
    code: "TRANSACTION_CONFLICT",
  },
  {
    pattern: /cannot (?:ATTACH|DETACH) database within transaction/i,
    suggestion:
      "Cannot ATTACH or DETACH a database from within an active transaction. Commit or rollback the current transaction first.",
    category: ErrorCategory.QUERY,
    code: "TRANSACTION_CONFLICT",
  },
  {
    pattern: /no transaction is active/i,
    suggestion:
      "No transaction is active. Start a transaction using sqlite_transaction_begin first.",
    category: ErrorCategory.QUERY,
    code: "TRANSACTION_NOT_ACTIVE",
  },
  {
    pattern: /no such savepoint/i,
    suggestion:
      "The specified savepoint does not exist. Verify the savepoint name and ensure it hasn't already been released or rolled back.",
    category: ErrorCategory.QUERY,
    code: "SAVEPOINT_NOT_FOUND",
  },
  {
    pattern:
      /cannot (?:commit transaction|rollback transaction|release savepoint) - SQL statements in progress/i,
    suggestion:
      "Cannot complete the transaction or savepoint operation while other SQL statements are actively executing. Wait for active queries to finish first.",
    category: ErrorCategory.QUERY,
    code: "TRANSACTION_CONFLICT",
  },
  {
    pattern: /database is locked/i,
    suggestion:
      "Database is being used by another process. Wait and retry, or check for long-running transactions.",
    category: ErrorCategory.CONNECTION,
  },

  // Permission errors
  {
    pattern: /readonly database/i,
    suggestion:
      "Database is in read-only mode. Check file permissions or connection settings.",
    category: ErrorCategory.PERMISSION,
  },
  {
    pattern: /attempt to write a readonly/i,
    suggestion:
      "Write operations are not allowed. Check database configuration.",
    category: ErrorCategory.PERMISSION,
  },
  {
    pattern: /invalid regular expression/i,
    suggestion:
      "The regular expression pattern provided is invalid. Ensure it is well-formed.",
    category: ErrorCategory.VALIDATION,
    code: "INVALID_REGEX",
  },

  // Codemode errors
  {
    pattern: /code validation failed/i,
    suggestion:
      "Check for blocked patterns: require(), process., eval(), Function(), import(). Use sqlite.* API instead.",
    category: ErrorCategory.VALIDATION,
  },
  {
    pattern: /rate limit exceeded/i,
    suggestion:
      "Wait before retrying. Combine multiple operations into fewer execute_code calls.",
    category: ErrorCategory.RATE_LIMIT,
  },
  {
    pattern: /execution timed out/i,
    suggestion:
      "Reduce code complexity or increase timeout (max 30s). Break into smaller operations.",
    category: ErrorCategory.TIMEOUT,
  },
  {
    pattern: /sandbox.*not initialized/i,
    requiredKeyword: "not initialized",
    suggestion: "Internal sandbox error. Retry the operation.",
    category: ErrorCategory.INTERNAL,
  },

  // Extension errors
  {
    pattern: /extension.*not (available|installed|loaded|found)/i,
    requiredKeyword: "extension",
    suggestion:
      "Extension is not available. Check CLI flags, environment variables, or platform compatibility.",
    category: ErrorCategory.CONFIGURATION,
    code: "EXTENSION_MISSING",
  },

  // Custom JS errors mapped from tools
  {
    pattern: /invalid identifier/i,
    suggestion:
      "Identifiers must start with a letter or underscore and contain only alphanumeric characters or underscores. Ensure the name follows SQLite identifier rules.",
    category: ErrorCategory.VALIDATION,
    code: "INVALID_IDENTIFIER",
  },
  {
    pattern: /converting circular structure to json/i,
    suggestion: "Cannot stringify circular objects to JSON.",
    category: ErrorCategory.VALIDATION,
    code: "JSON_SERIALIZATION_ERROR",
  },
  {
    pattern: /do not know how to serialize a bigint/i,
    suggestion:
      "BigInt values cannot be serialized to JSON. Convert them to string or number first.",
    category: ErrorCategory.VALIDATION,
    code: "JSON_SERIALIZATION_ERROR",
  },
  {
    pattern: /The bound string, buffer, or bigint is too big/i,
    suggestion:
      "Ensure bound strings, buffers, and BigInt values are within SQLite's supported size and 64-bit signed integer limits (-9223372036854775808 to 9223372036854775807).",
    category: ErrorCategory.VALIDATION,
    code: "VALIDATION_ERROR",
  },
  {
    pattern:
      /(expected property name|unexpected token|JSON at position|Expected double-quoted property name|Maximum call stack size exceeded|JSON nested too deep)/i,
    suggestion:
      "The JSON data provided is malformed or too deeply nested. Ensure the input string is valid JSON and not excessively deep.",
    category: ErrorCategory.VALIDATION,
    code: "MALFORMED_JSON",
  },
];
