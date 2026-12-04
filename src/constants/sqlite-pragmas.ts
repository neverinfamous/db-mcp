/**
 * db-mcp - SQLite PRAGMA Constants
 *
 * Defines the magic number return values from SQLite PRAGMA queries
 * to improve code maintainability and readability.
 */

// PRAGMA table_xinfo `hidden` column states
export const SQLITE_PRAGMA_COLUMN_VISIBLE = 0;
export const SQLITE_PRAGMA_COLUMN_HIDDEN_VIRTUAL = 2; // VIRTUAL generated column
export const SQLITE_PRAGMA_COLUMN_HIDDEN_STORED = 3;  // STORED generated column

// PRAGMA table_info / table_xinfo `notnull` and `pk` states
export const SQLITE_PRAGMA_NOT_NULL = 1;
export const SQLITE_PRAGMA_NULLABLE = 0;
export const SQLITE_PRAGMA_IS_PK = 1;
export const SQLITE_PRAGMA_NOT_PK = 0;

// PRAGMA index_list `unique` states
export const SQLITE_PRAGMA_INDEX_UNIQUE = 1;
export const SQLITE_PRAGMA_INDEX_NON_UNIQUE = 0;
