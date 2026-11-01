/**
 * Error Suggestions
 *
 * Pattern-based suggestions for common errors. Maps error message patterns
 * to actionable user-facing suggestions.
 */

import { ErrorCategory } from "./categories.js";

/**
 * Pattern-based suggestions for common errors
 */
const ERROR_SUGGESTIONS: {
  pattern: RegExp;
  suggestion: string;
  category?: ErrorCategory | undefined;
  /** Specific error code override (takes precedence over category default code) */
  code?: string | undefined;
}[] = [
  // Validation errors
  {
    pattern: /use DROP TABLE to delete table\s+(['"]?)(.+?)\1(?:$|\n)/i,
    suggestion:
      "Cannot drop or replace a view because a table with that name exists. Use DROP TABLE instead.",
    category: ErrorCategory.RESOURCE,
    code: "TABLE_ALREADY_EXISTS",
  },
  {
    pattern: /use DROP VIEW to delete view\s+(['"]?)(.+?)\1(?:$|\n)/i,
    suggestion:
      "Cannot drop or replace a table because a view with that name exists. Use DROP VIEW instead.",
    category: ErrorCategory.RESOURCE,
    code: "VIEW_ALREADY_EXISTS",
  },
  {
    pattern: /parameters are not allowed in views/i,
    suggestion:
      "Bind parameters (?, :name, @name, $name) are not allowed in CREATE VIEW definitions.",
    category: ErrorCategory.VALIDATION,
    code: "VALIDATION_ERROR",
  },
  {
    pattern: /missing datatype for/i,
    suggestion:
      "A datatype must be specified for all columns when creating a STRICT table.",
    category: ErrorCategory.VALIDATION,
    code: "MISSING_DATATYPE",
  },
  {
    pattern: /unknown datatype/i,
    suggestion:
      "The specified data type is not recognized. If using STRICT mode, only INT, INTEGER, REAL, TEXT, BLOB, or ANY are allowed.",
    category: ErrorCategory.VALIDATION,
    code: "INVALID_DATATYPE",
  },
  {
    pattern:
      /datatype mismatch|type mismatch on DEFAULT|cannot store .* value in .* column/i,
    suggestion:
      "Data type mismatch. Ensure the value or default matches the column's defined type, especially for primary keys or STRICT tables.",
    category: ErrorCategory.VALIDATION,
    code: "DATATYPE_MISMATCH",
  },
  {
    pattern: /violates Geometry constraint/i,
    suggestion:
      "Geometry constraint violation. Ensure the inserted geometry matches the column's defined geometry type and SRID.",
    category: ErrorCategory.VALIDATION,
    code: "GEOMETRY_CONSTRAINT_ERROR",
  },
  {
    pattern: /invalid table name/i,
    suggestion:
      "Table names must be non-empty, non-whitespace identifiers without null bytes (max 255 characters). Qualify with 'schema.table' and wrap names containing dots or special characters in double quotes (e.g., '\"my.table\"').",
    category: ErrorCategory.VALIDATION,
  },
  {
    pattern: /table .+ may not be dropped/i,
    suggestion:
      "This is an internal shadow table owned by a virtual table (e.g., FTS5 '_data'/'_idx'/'_config'/'_docsize' or R-Tree '_node'/'_parent'/'_rowid'). Drop the parent virtual table instead.",
    category: ErrorCategory.VALIDATION,
    code: "SHADOW_TABLE_PROTECTED",
  },
  {
    pattern: /invalid column name/i,
    suggestion:
      "Column names must start with a letter or underscore, followed by letters, numbers, or underscores only.",
    category: ErrorCategory.VALIDATION,
  },
  {
    pattern: /duplicate column name/i,
    suggestion:
      "A column with this name already exists in the table definition. Ensure all column names are unique.",
    category: ErrorCategory.VALIDATION,
    code: "DUPLICATE_COLUMN",
  },
  {
    pattern: /invalid (view|index) name/i,
    suggestion:
      "Names must start with a letter or underscore, followed by alphanumeric characters only.",
    category: ErrorCategory.VALIDATION,
  },
  {
    pattern: /object name reserved for internal use/i,
    suggestion:
      "Names starting with 'sqlite_' are reserved for internal SQLite use. Choose a different name.",
    category: ErrorCategory.VALIDATION,
    code: "RESERVED_NAME",
  },
  {
    pattern: /json path must start with \$|bad json path/i,
    suggestion:
      "JSON paths use $ as the root. Example: $.name, $.items[0], $.nested.property",
    category: ErrorCategory.VALIDATION,
    code: "INVALID_JSON_PATH",
  },
  {
    pattern: /vector dimensions must match/i,
    suggestion:
      "All vectors in comparison must have the same number of dimensions.",
    category: ErrorCategory.VALIDATION,
  },
  {
    pattern: /non-deterministic functions prohibited in (?:index expressions|partial index)|non-deterministic use of \w+\(\) in /i,
    suggestion:
      "Cannot use non-deterministic functions (like random() or datetime('now')) in index expressions or partial index WHERE clauses.",
    category: ErrorCategory.VALIDATION,
    code: "NON_DETERMINISTIC_FUNCTION",
  },
  {
    pattern: /views may not be indexed/i,
    suggestion:
      "Cannot create an index on a view. Create the index on the underlying base table(s) instead.",
    category: ErrorCategory.VALIDATION,
    code: "VALIDATION_ERROR",
  },
  {
    pattern: /virtual tables may not be indexed/i,
    suggestion:
      "Cannot create a standard SQLite index on a virtual table (such as FTS5 or R-Tree).",
    category: ErrorCategory.VALIDATION,
    code: "VALIDATION_ERROR",
  },
  {
    pattern: /virtual tables may not be altered|table .+ may not be altered/i,
    suggestion:
      "Virtual tables, views, and system tables cannot be altered using standard ALTER TABLE operations in SQLite.",
    category: ErrorCategory.VALIDATION,
    code: "SQLITE_LIMITATION",
  },
  {
    pattern: /Cannot add a NOT NULL column with default value NULL/i,
    suggestion:
      "Provide a non-null defaultValue when adding a NOT NULL column, or set nullable to true.",
    category: ErrorCategory.VALIDATION,
    code: "SQLITE_LIMITATION",
  },
  {
    pattern: /parameters prohibited in (?:partial )?index/i,
    suggestion:
      "Bind parameters (?, :name, @name, $name) are not allowed in index expressions or partial index WHERE clauses.",
    category: ErrorCategory.VALIDATION,
    code: "VALIDATION_ERROR",
  },
  {
    pattern: /subqueries prohibited in (?:index expressions|partial index)/i,
    suggestion:
      "Subqueries are not allowed in index expressions or partial index WHERE clauses.",
    category: ErrorCategory.VALIDATION,
    code: "VALIDATION_ERROR",
  },
  {
    pattern: /no such collation sequence/i,
    suggestion:
      "The specified collation sequence does not exist. Built-in SQLite collations are BINARY, NOCASE, and RTRIM.",
    category: ErrorCategory.VALIDATION,
    code: "VALIDATION_ERROR",
  },
  {
    pattern: /insufficient data/i,
    suggestion:
      "Not enough data points for the requested analysis. Add more data (or reduce the polynomial degree).",
    category: ErrorCategory.VALIDATION,
  },
  {
    pattern: /Matrix is singular, cannot compute inverse/i,
    suggestion:
      "The data lacks variance (e.g. collinear points or constant X values) to compute regression. Add more varied data points.",
    category: ErrorCategory.VALIDATION,
    code: "MATH_SINGULAR",
  },
  {
    pattern: /produced invalid numeric values/i,
    suggestion:
      "Check the dataset for extremely large values, Infinity, or zero-variance columns.",
    category: ErrorCategory.VALIDATION,
    code: "MATH_INVALID_RESULT",
  },

  // Resource errors — specific codes for table/column not found
  {
    pattern: /no such table[:\s]*(['"]?)(.+?)\1(?:$|\n)/i,
    suggestion:
      "Table not found. Run sqlite_list_tables to see available tables.",
    category: ErrorCategory.RESOURCE,
    code: "TABLE_NOT_FOUND",
  },
  {
    pattern: /unable to identify the object to be reindexed/i,
    suggestion:
      "Object not found for reindexing. Verify the table, index, or collation exists.",
    category: ErrorCategory.RESOURCE,
    code: "RESOURCE_NOT_FOUND",
  },
  {
    pattern: /no such function/i,
    suggestion:
      "The specified function does not exist. Ensure you are using built-in SQLite functions or that the required extension is loaded.",
    category: ErrorCategory.VALIDATION,
    code: "FUNCTION_NOT_FOUND",
  },
  {
    pattern: /error in .* after drop column/i,
    suggestion:
      "Cannot drop a column that is referenced by an index, CHECK constraint, foreign key, view, or trigger. Drop those dependent objects first.",
    category: ErrorCategory.VALIDATION,
    code: "DROP_COLUMN_FAILED",
  },
  {
    pattern: /no such column[:\s]*(['"]?)(.+?)\1(?:$|\n| - )/i,
    suggestion:
      "Column not found. Use sqlite_describe_table to see available columns.",
    category: ErrorCategory.RESOURCE,
    code: "COLUMN_NOT_FOUND",
  },
  {
    pattern: /has no column named\s+(['"]?)(.+?)\1(?:$|\n| - )/i,
    suggestion:
      "Column not found in target table. Use sqlite_describe_table to verify column names before INSERT or UPDATE.",
    category: ErrorCategory.RESOURCE,
    code: "COLUMN_NOT_FOUND",
  },
  {
    pattern: /no such view[:\s]*(['"]?)([\w.]+)\1/i,
    suggestion: "View not found. Run sqlite_list_views to see available views.",
    category: ErrorCategory.RESOURCE,
    code: "VIEW_NOT_FOUND",
  },
  {
    pattern: /(filename.*does not exist|directory does not exist|ENOENT: no such file or directory)/i,
    suggestion:
      "File or directory not found. Verify the absolute path exists and is readable.",
    category: ErrorCategory.RESOURCE,
    code: "FILE_NOT_FOUND",
  },
  {
    pattern: /EISDIR.*illegal operation on a directory/i,
    suggestion:
      "The specified path is a directory, but a file is required. Specify a valid file path.",
    category: ErrorCategory.VALIDATION,
    code: "IS_DIRECTORY",
  },
  {
    pattern: /output file already exists/i,
    suggestion:
      "The specified output file already exists. Specify a different file path or remove the existing file.",
    category: ErrorCategory.VALIDATION,
    code: "FILE_ALREADY_EXISTS",
  },
  {
    pattern: /table[:\s]*(['"]?)(.+?)\1 already exists/i,
    suggestion:
      "Table already exists. Use CREATE TABLE IF NOT EXISTS or drop the existing table first.",
    category: ErrorCategory.RESOURCE,
    code: "TABLE_ALREADY_EXISTS",
  },
  {
    pattern:
      /(?:already another table or index with this name|there is already a (?:table|index) named)(?:[:\s]+(['"]?)([^\s'"]+)\1)?/i,
    suggestion:
      "A table or index with this name already exists. SQLite table names are case-insensitive.",
    category: ErrorCategory.RESOURCE,
    code: "TABLE_ALREADY_EXISTS",
  },
  {
    pattern: /view[:\s]*(['"]?)(.+?)\1 already exists/i,
    suggestion:
      "View already exists. Use replace: true or drop the existing view first.",
    category: ErrorCategory.RESOURCE,
    code: "VIEW_ALREADY_EXISTS",
  },
  {
    pattern: /vtable constructor failed/i,
    suggestion:
      "Virtual table construction failed. For CSV tables, this typically means the CSV file is completely empty or severely malformed.",
    category: ErrorCategory.VALIDATION,
    code: "VTABLE_CREATION_FAILED",
  },
  {
    pattern: /invalid UTF8 in headers of CSV|CSV error/i,
    suggestion:
      "Failed to parse CSV file: the file may be malformed, contain invalid UTF8 characters, or use an inconsistent number of columns.",
    category: ErrorCategory.VALIDATION,
    code: "CSV_PARSE_FAILED",
  },
  {
    pattern: /index[:\s]*(['"]?)(.+?)\1 already exists/i,
    suggestion:
      "Index already exists. Use CREATE INDEX IF NOT EXISTS or drop the existing index first.",
    category: ErrorCategory.RESOURCE,
    code: "INDEX_ALREADY_EXISTS",
  },
  {
    pattern: /trigger[:\s]*(['"]?)(.+?)\1 already exists/i,
    suggestion:
      "Trigger already exists. Use IF NOT EXISTS or drop the existing trigger first.",
    category: ErrorCategory.RESOURCE,
    code: "TRIGGER_ALREADY_EXISTS",
  },
  {
    pattern: /(?:no such database|unknown database)(?:[:\s]+(['"]?)([^'"]+?)\1)?$/i,
    suggestion:
      "Database alias not found. Check if the database was attached or if the alias is correct.",
    category: ErrorCategory.RESOURCE,
    code: "DATABASE_NOT_FOUND",
  },
  {
    pattern: /database .+ is already in use/i,
    suggestion:
      "The specified alias or database is already attached. Use a different alias or detach it first.",
    category: ErrorCategory.VALIDATION,
    code: "DATABASE_ALREADY_ATTACHED",
  },
  {
    pattern: /unable to open database/i,
    suggestion:
      "Failed to open the database file. Check that the path exists, is accessible, and is a valid SQLite database.",
    category: ErrorCategory.RESOURCE,
    code: "DATABASE_OPEN_FAILED",
  },
  {
    pattern: /PRIMARY KEY missing on table/i,
    suggestion:
      "A PRIMARY KEY is required for tables created WITHOUT ROWID.",
    category: ErrorCategory.VALIDATION,
    code: "MISSING_PRIMARY_KEY",
  },
  {
    pattern: /too many attached databases/i,
    suggestion:
      "SQLite allows a maximum of 10 attached databases by default. Detach an existing database before attaching a new one.",
    category: ErrorCategory.RESOURCE,
    code: "TOO_MANY_ATTACHED_DATABASES",
  },

  {
    pattern: /file is not a database|file is encrypted or is not a database/i,
    suggestion:
      "The specified file is not a valid SQLite database or it is encrypted. Ensure the file path is correct and points to a valid SQLite database.",
    category: ErrorCategory.VALIDATION,
    code: "INVALID_DATABASE_FILE",
  },
  {
    pattern: /cannot reference objects in database/i,
    suggestion:
      "Triggers in any schema other than TEMP can only modify tables in the same schema. Triggers in the TEMP schema may modify tables in other schemas.",
    category: ErrorCategory.VALIDATION,
    code: "SCHEMA_MISMATCH",
  },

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
    suggestion:
      "Cannot use aggregate functions in the GROUP BY clause.",
    category: ErrorCategory.QUERY,
    code: "QUERY_ERROR",
  },
  {
    pattern: /database (?:table |(?:['"]?([^\s'"]+)['"]? )?)?is locked/i,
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
    pattern: /ON CONFLICT clause does not match any PRIMARY KEY or UNIQUE constraint/i,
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
    suggestion:
      "Cannot perform write operations (INSERT/UPDATE/DELETE) directly on a view unless INSTEAD OF triggers are defined.",
    category: ErrorCategory.VALIDATION,
    code: "VIEW_MODIFICATION_FAILED",
  },
  {
    pattern: /table .* may not be modified/i,
    suggestion:
      "Cannot modify system tables directly.",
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
    pattern: /index associated with UNIQUE or PRIMARY KEY constraint cannot be dropped/i,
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
    suggestion: "Internal sandbox error. Retry the operation.",
    category: ErrorCategory.INTERNAL,
  },

  // Extension errors
  {
    pattern: /extension.*not (available|installed|loaded|found)/i,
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
    suggestion: "BigInt values cannot be serialized to JSON. Convert them to string or number first.",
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

const suggestionCache = new Map<string, ReturnType<typeof findSuggestion>>();
const MAX_CACHE_SIZE = 1000;

/**
 * Find a suggestion for an error message
 */
export function findSuggestion(message: string): {
  suggestion: string;
  category?: ErrorCategory | undefined;
  code?: string | undefined;
  match?: RegExpExecArray | null;
} | null {
  const cached = suggestionCache.get(message);
  if (cached) {
    // Refresh LRU
    suggestionCache.delete(message);
    suggestionCache.set(message, cached);
    return cached;
  }

  let result: ReturnType<typeof findSuggestion> = null;

  for (const entry of ERROR_SUGGESTIONS) {
    const match = entry.pattern.exec(message);
    if (match) {
      result = {
        suggestion: entry.suggestion,
        category: entry.category,
        code: entry.code,
        match,
      };
      break;
    }
  }

  if (suggestionCache.size >= MAX_CACHE_SIZE) {
    const firstKey = suggestionCache.keys().next().value;
    if (firstKey) suggestionCache.delete(firstKey);
  }
  
  suggestionCache.set(message, result);
  return result;
}

/**
 * Fuzzy-match a table name against existing tables.
 */
export function suggestTableName(input: string, existingTables: string[]): string {
  if (existingTables.length === 0) {
    return "Table not found. Run sqlite_list_tables to see available tables.";
  }
  const match = fuzzyMatch(input, existingTables);
  if (match?.toLowerCase() === input.toLowerCase()) {
    return `'${input}' exists but might not be a table (e.g., it might be a view).`;
  }
  if (match) return `Table '${input}' not found. Did you mean '${match}'?`;
  return "Table not found. Run sqlite_list_tables to see available tables.";
}

/**
 * Fuzzy-match a column name against existing columns.
 */
export function suggestColumnName(input: string, existingColumns: string[]): string {
  if (existingColumns.length === 0) {
    return "Column not found. Use sqlite_describe_table to see available columns.";
  }
  const match = fuzzyMatch(input, existingColumns);
  if (match) return `Column '${input}' not found. Did you mean '${match}'?`;
  return "Column not found. Use sqlite_describe_table to see available columns.";
}

/**
 * Fuzzy-match a tool name against available tools.
 */
export function suggestToolName(input: string, existingTools: string[]): string {
  if (existingTools.length === 0) {
    return "Tool not found.";
  }
  const match = fuzzyMatch(input, existingTools);
  if (match) return `Tool '${input}' not found. Did you mean '${match}'?`;
  return "Tool not found.";
}

function fuzzyMatch(input: string, candidates: string[]): string | null {
  const target = input.toLowerCase();
  
  // Exact match (case insensitive)
  const exact = candidates.find(c => c.toLowerCase() === target);
  if (exact) return exact;
  
  // Starts with
  const startsWith = candidates.find(c => c.toLowerCase().startsWith(target));
  if (startsWith) return startsWith;
  
  // Includes
  const includes = candidates.find(c => c.toLowerCase().includes(target) || target.includes(c.toLowerCase()));
  if (includes) return includes;
  
  // Levenshtein edit distance (handles insertions/deletions, e.g. 'test_prodcts' -> 'test_products')
  let bestMatch = null;
  let minDistance = 3; // Max allowed distance
  
  for (const candidate of candidates) {
    const c = candidate.toLowerCase();
    if (Math.abs(c.length - target.length) > 2) continue;
    
    const distance = levenshteinDistance(target, c);
    
    if (distance < minDistance) {
      minDistance = distance;
      bestMatch = candidate;
    }
  }
  
  return bestMatch;
}

/**
 * Classic two-row Levenshtein edit distance (insert/delete/substitute = 1).
 */
function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let prev: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const curr: number[] = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        (prev[j] ?? 0) + 1,
        (curr[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + cost,
      );
    }
    prev = curr;
  }
  return prev[b.length] ?? 0;
}
