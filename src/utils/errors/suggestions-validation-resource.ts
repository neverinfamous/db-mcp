/**
 * Error Suggestions - Validation and Resource Rules
 */

import { ErrorCategory } from "./categories.js";

export interface ErrorSuggestionRule {
  pattern: RegExp;
  suggestion: string;
  category?: ErrorCategory | undefined;
  /** Specific error code override (takes precedence over category default code) */
  code?: string | undefined;
  /** Lowercase substring that must be present before running `pattern.exec` */
  requiredKeyword?: string | undefined;
}

export const VALIDATION_RESOURCE_SUGGESTIONS: ErrorSuggestionRule[] = [
  // Validation errors
  {
    pattern: /use DROP TABLE to delete table\s+(['"]?)(.+?)\1(?:$|\n)/i,
    requiredKeyword: "use drop table",
    suggestion:
      "Cannot drop or replace a view because a table with that name exists. Use DROP TABLE instead.",
    category: ErrorCategory.RESOURCE,
    code: "TABLE_ALREADY_EXISTS",
  },
  {
    pattern: /use DROP VIEW to delete view\s+(['"]?)(.+?)\1(?:$|\n)/i,
    requiredKeyword: "use drop view",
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
    pattern: /datatype mismatch|type mismatch on DEFAULT/i,
    suggestion:
      "Data type mismatch. Ensure the value or default matches the column's defined type, especially for primary keys or STRICT tables.",
    category: ErrorCategory.VALIDATION,
    code: "DATATYPE_MISMATCH",
  },
  {
    pattern: /cannot store .* value in .* column/i,
    requiredKeyword: "cannot store",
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
    requiredKeyword: "may not be dropped",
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
    pattern:
      /non-deterministic functions prohibited in (?:index expressions|partial index)|non-deterministic use of \w+\(\) in /i,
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
    requiredKeyword: "may not be altered",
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
    requiredKeyword: "no such table",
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
    requiredKeyword: "after drop column",
    suggestion:
      "Cannot drop a column that is referenced by an index, CHECK constraint, foreign key, view, or trigger. Drop those dependent objects first.",
    category: ErrorCategory.VALIDATION,
    code: "DROP_COLUMN_FAILED",
  },
  {
    pattern: /no such column[:\s]*(['"]?)(.+?)\1(?:$|\n| - )/i,
    requiredKeyword: "no such column",
    suggestion:
      "Column not found. Use sqlite_describe_table to see available columns.",
    category: ErrorCategory.RESOURCE,
    code: "COLUMN_NOT_FOUND",
  },
  {
    pattern: /has no column named\s+(['"]?)(.+?)\1(?:$|\n| - )/i,
    requiredKeyword: "has no column named",
    suggestion:
      "Column not found in target table. Use sqlite_describe_table to verify column names before INSERT or UPDATE.",
    category: ErrorCategory.RESOURCE,
    code: "COLUMN_NOT_FOUND",
  },
  {
    pattern: /no such view[:\s]*(['"]?)([\w.]+)\1/i,
    requiredKeyword: "no such view",
    suggestion: "View not found. Run sqlite_list_views to see available views.",
    category: ErrorCategory.RESOURCE,
    code: "VIEW_NOT_FOUND",
  },
  {
    pattern: /(filename.*does not exist|directory does not exist)/i,
    requiredKeyword: "does not exist",
    suggestion:
      "File or directory not found. Verify the absolute path exists and is readable.",
    category: ErrorCategory.RESOURCE,
    code: "FILE_NOT_FOUND",
  },
  {
    pattern: /ENOENT: no such file or directory/i,
    requiredKeyword: "enoent",
    suggestion:
      "File or directory not found. Verify the absolute path exists and is readable.",
    category: ErrorCategory.RESOURCE,
    code: "FILE_NOT_FOUND",
  },
  {
    pattern: /EISDIR.*illegal operation on a directory/i,
    requiredKeyword: "eisdir",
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
    requiredKeyword: "already exists",
    suggestion:
      "Table already exists. Use CREATE TABLE IF NOT EXISTS or drop the existing table first.",
    category: ErrorCategory.RESOURCE,
    code: "TABLE_ALREADY_EXISTS",
  },
  {
    pattern:
      /(?:already another table or index with this name|there is already a (?:table|index) named)(?:[:\s]+(['"]?)([^\s'"]+)\1)?/i,
    requiredKeyword: "already",
    suggestion:
      "A table or index with this name already exists. SQLite table names are case-insensitive.",
    category: ErrorCategory.RESOURCE,
    code: "TABLE_ALREADY_EXISTS",
  },
  {
    pattern: /view[:\s]*(['"]?)(.+?)\1 already exists/i,
    requiredKeyword: "already exists",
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
    requiredKeyword: "already exists",
    suggestion:
      "Index already exists. Use CREATE INDEX IF NOT EXISTS or drop the existing index first.",
    category: ErrorCategory.RESOURCE,
    code: "INDEX_ALREADY_EXISTS",
  },
  {
    pattern: /trigger[:\s]*(['"]?)(.+?)\1 already exists/i,
    requiredKeyword: "already exists",
    suggestion:
      "Trigger already exists. Use IF NOT EXISTS or drop the existing trigger first.",
    category: ErrorCategory.RESOURCE,
    code: "TRIGGER_ALREADY_EXISTS",
  },
  {
    pattern:
      /(?:no such database|unknown database)(?:[:\s]+(['"]?)(.+?)\1)?$/i,
    requiredKeyword: "database",
    suggestion:
      "Database alias not found. Check if the database was attached or if the alias is correct.",
    category: ErrorCategory.RESOURCE,
    code: "DATABASE_NOT_FOUND",
  },
  {
    pattern: /database .+ is already in use/i,
    requiredKeyword: "is already in use",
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
    suggestion: "A PRIMARY KEY is required for tables created WITHOUT ROWID.",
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
    pattern: /\bview\b.*cannot reference objects in database/i,
    requiredKeyword: "cannot reference objects in database",
    suggestion:
      "Views in any schema other than TEMP cannot reference tables or views in another database schema. Create a temporary view (temporary: true) for cross-schema queries.",
    category: ErrorCategory.VALIDATION,
    code: "SCHEMA_MISMATCH",
  },
  {
    pattern: /cannot reference objects in database/i,
    suggestion:
      "Triggers in any schema other than TEMP can only modify tables in the same schema. Triggers in the TEMP schema may modify tables in other schemas.",
    category: ErrorCategory.VALIDATION,
    code: "SCHEMA_MISMATCH",
  },
];
