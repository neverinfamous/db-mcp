/**
 * db-mcp - Identifier Sanitization Utilities
 *
 * Provides safe handling of SQLite identifiers (table names, column names)
 * to prevent SQL injection attacks via identifier interpolation.
 *
 * SQLite identifier rules:
 * - Can contain letters, digits, underscores (more permissive than PostgreSQL)
 * - Maximum practical length: 255 bytes
 * - Case-insensitive for ASCII letters unless quoted
 *
 * Adapted from postgres-mcp reference implementation for SQLite.
 */

/**
 * Regex pattern for valid SQLite identifiers
 * Must start with letter or underscore, followed by letters, digits, or underscores
 */
const IDENTIFIER_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/**
 * Maximum identifier length (practical SQLite limit)
 */
const MAX_IDENTIFIER_LENGTH = 255;

/**
 * Regex pattern for valid SQLite column types
 * SQLite type-names can be identifiers with optional (size) or (size, precision)
 */
const COLUMN_TYPE_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_\s]*(\(\s*-?[0-9]+(\s*,\s*-?[0-9]+)?\s*\))?$/;

// A list of SQLite reserved keywords that MUST be quoted if used as identifiers
const RESERVED_KEYWORDS = new Set([
  "abort",
  "action",
  "add",
  "after",
  "all",
  "alter",
  "always",
  "analyze",
  "and",
  "as",
  "asc",
  "attach",
  "autoincrement",
  "before",
  "begin",
  "between",
  "by",
  "cascade",
  "case",
  "cast",
  "check",
  "collate",
  "column",
  "commit",
  "conflict",
  "constraint",
  "create",
  "cross",
  "current_date",
  "current_time",
  "current_timestamp",
  "database",
  "default",
  "deferrable",
  "deferred",
  "delete",
  "desc",
  "detach",
  "distinct",
  "drop",
  "each",
  "else",
  "end",
  "escape",
  "except",
  "exclusive",
  "exists",
  "explain",
  "fail",
  "for",
  "foreign",
  "from",
  "full",
  "glob",
  "group",
  "having",
  "if",
  "ignore",
  "immediate",
  "in",
  "index",
  "indexed",
  "initially",
  "inner",
  "insert",
  "instead",
  "intersect",
  "into",
  "is",
  "isnull",
  "join",
  "key",
  "left",
  "like",
  "limit",
  "match",
  "natural",
  "no",
  "not",
  "notnull",
  "null",
  "of",
  "offset",
  "on",
  "or",
  "order",
  "outer",
  "plan",
  "pragma",
  "primary",
  "query",
  "raise",
  "recursive",
  "references",
  "regexp",
  "reindex",
  "release",
  "rename",
  "replace",
  "restrict",
  "right",
  "rollback",
  "row",
  "savepoint",
  "select",
  "set",
  "table",
  "temp",
  "temporary",
  "then",
  "to",
  "transaction",
  "trigger",
  "union",
  "unique",
  "update",
  "using",
  "vacuum",
  "values",
  "view",
  "virtual",
  "when",
  "where",
  "with",
  "without",
]);

/**
 * Error thrown when an identifier is invalid
 */
export class InvalidIdentifierError extends Error {
  constructor(
    public readonly identifier: string,
    public readonly reason: string,
  ) {
    const idStr = identifier === "" ? "<empty string>" : (identifier ?? "unknown");
    const truncated = idStr.length > 50 ? idStr.substring(0, 50) + "..." : idStr;
    super(`Invalid identifier "${truncated}": ${reason}`);
    this.name = "InvalidIdentifierError";
  }
}

/**
 * Validate a SQLite identifier
 *
 * @param name - The identifier to validate
 * @throws InvalidIdentifierError if the identifier is invalid
 */
export function validateIdentifier(name: string): void {
  if (!name || typeof name !== "string") {
    throw new InvalidIdentifierError(
      name,
      "Identifier must be a non-empty string",
    );
  }

  if (name.length > MAX_IDENTIFIER_LENGTH) {
    throw new InvalidIdentifierError(
      name,
      `Identifier exceeds maximum length of ${String(MAX_IDENTIFIER_LENGTH)} characters`,
    );
  }

  if (!IDENTIFIER_PATTERN.test(name)) {
    throw new InvalidIdentifierError(
      name,
      "Identifier contains invalid characters. Must start with a letter or underscore and contain only letters, digits, or underscores",
    );
  }
}

/**
 * Validate a SQLite column type
 *
 * Ensures the column type only contains safe characters to prevent
 * SQL injection in DDL statements since types are not quoted.
 *
 * @param type - The column type string
 * @returns The original string if valid
 * @throws InvalidIdentifierError if the type contains unsafe characters
 */
export function validateColumnType(type: string): string {
  if (!type) return "";

  if (!COLUMN_TYPE_PATTERN.test(type)) {
    throw new InvalidIdentifierError(
      type,
      "Column type contains invalid characters or syntax. Only letters, numbers, spaces, and optional numeric bounds like (10) or (10, 2) are allowed.",
    );
  }
  return type;
}

/**
 * Sanitize and quote a SQLite identifier for safe use in SQL queries
 *
 * This function:
 * 1. Validates the identifier against SQLite naming rules
 * 2. Escapes any embedded double quotes
 * 3. Wraps the identifier in double quotes for safe interpolation
 *
 * @param name - The identifier to sanitize
 * @returns The sanitized, double-quoted identifier
 * @throws InvalidIdentifierError if the identifier is invalid
 *
 * @example
 * sanitizeIdentifier('users') // Returns: "users"
 * sanitizeIdentifier('my_table') // Returns: "my_table"
 * sanitizeIdentifier('User"Data') // Throws: InvalidIdentifierError
 */
export function sanitizeIdentifier(name: string): string {
  // Handle schema.table notation by quoting parts independently
  const parsed = parseTableReference(name);
  if (parsed.schema) {
    validateIdentifier(parsed.schema);
    validateIdentifier(parsed.table);
    return `"${parsed.schema.replace(/"/g, '""')}"."${parsed.table.replace(/"/g, '""')}"`;
  }

  validateIdentifier(parsed.table);

  // Escape any embedded double quotes (though validateIdentifier should prevent this)
  const escaped = parsed.table.replace(/"/g, '""');

  return `"${escaped}"`;
}

/**
 * Check if an identifier needs quoting (is a reserved keyword or has special characters)
 *
 * @param name - The identifier to check
 * @returns True if the identifier needs quoting
 */
export function needsQuoting(name: string): boolean {
  // Reserved keywords need quoting
  if (RESERVED_KEYWORDS.has(name.toLowerCase())) {
    return true;
  }

  // If it doesn't match the valid identifier pattern, it needs quoting
  if (!IDENTIFIER_PATTERN.test(name)) {
    return true;
  }

  // SQLite internal identifiers often start with an underscore. Quote them to be safe.
  if (name.startsWith("_")) {
    return true;
  }

  // Identifiers with mixed case need quoting for safety
  if (name !== name.toLowerCase()) {
    return true;
  }

  return false;
}

/**
 * Sanitize a table name
 *
 * @param table - The table name
 * @returns The sanitized table reference
 *
 * @example
 * sanitizeTableName('users') // Returns: "users"
 */
export function sanitizeTableName(table: string): string {
  return sanitizeIdentifier(table);
}

/**
 * Sanitize a column reference with optional table qualifier
 *
 * @param column - The column name
 * @param table - Optional table name or alias
 * @returns The sanitized column reference
 *
 * @example
 * sanitizeColumnRef('id') // Returns: "id"
 * sanitizeColumnRef('id', 'users') // Returns: "users"."id"
 */
export function sanitizeColumnRef(column: string, table?: string): string {
  const sanitizedColumn = sanitizeIdentifier(column);

  if (table) {
    const sanitizedTable = sanitizeIdentifier(table);
    return `${sanitizedTable}.${sanitizedColumn}`;
  }

  return sanitizedColumn;
}

/**
 * Sanitize an array of identifiers
 *
 * @param names - Array of identifier names
 * @returns Array of sanitized identifiers
 */
export function sanitizeIdentifiers(names: string[]): string[] {
  return names.map(sanitizeIdentifier);
}

/**
 * Create a safe column list for SELECT statements
 *
 * @param columns - Array of column names
 * @returns Comma-separated list of sanitized column names
 *
 * @example
 * createColumnList(['id', 'name', 'email']) // Returns: "id", "name", "email"
 */
export function createColumnList(columns: string[]): string {
  return sanitizeIdentifiers(columns).join(", ");
}

/**
 * Sanitize an index name
 * SQLite index names follow the same rules as identifiers
 *
 * @param name - The index name
 * @returns The sanitized index name
 */
export function sanitizeIndexName(name: string): string {
  return sanitizeIdentifier(name);
}

/**
 * Quote an identifier for safe use in SQL without strict validation.
 *
 * Unlike sanitizeIdentifier(), this function:
 * - Allows reserved keywords (they become valid when quoted)
 * - Allows any valid SQLite identifier characters
 * - Only validates basic safety (length, no dangerous characters)
 *
 * Use this for user-provided names where reserved keywords
 * are perfectly valid SQLite identifiers when properly quoted.
 *
 * @param name - The identifier to quote
 * @returns The double-quoted identifier safe for SQL interpolation
 * @throws InvalidIdentifierError if the identifier is genuinely invalid
 *
 * @example
 * quoteIdentifier('table') // Returns: "table" (reserved keyword, but valid)
 * quoteIdentifier('my_column') // Returns: "my_column"
 */
export function quoteIdentifier(name: string): string {
  if (!name || typeof name !== "string") {
    throw new InvalidIdentifierError(
      name,
      "Identifier must be a non-empty string",
    );
  }

  if (name.length > MAX_IDENTIFIER_LENGTH) {
    throw new InvalidIdentifierError(
      name,
      `Identifier exceeds maximum length of ${String(MAX_IDENTIFIER_LENGTH)} characters`,
    );
  }

  if (name.includes("\x00")) {
    throw new InvalidIdentifierError(
      name,
      "Identifier contains invalid characters (null bytes).",
    );
  }

  // Handle schema.table notation by quoting parts independently
  const parsed = parseTableReference(name);
  if (parsed.schema) {
    return `"${parsed.schema.replace(/"/g, '""')}"."${parsed.table.replace(/"/g, '""')}"`;
  }

  // Escape any embedded double quotes by doubling them
  const escaped = parsed.table.replace(/"/g, '""');

  return `"${escaped}"`;
}

/**
 * Quote a single identifier for safe use in SQL without splitting on dots.
 * 
 * Unlike quoteIdentifier(), this function NEVER splits on dots.
 * It is required for identifiers retrieved directly from sqlite_master 
 * that might contain literal dots.
 *
 * @param name - The identifier to quote
 * @returns The double-quoted identifier safe for SQL interpolation
 */
export function quoteSingleIdentifier(name: string): string {
  if (!name || typeof name !== "string") {
    throw new InvalidIdentifierError(
      name,
      "Identifier must be a non-empty string",
    );
  }

  if (name.length > MAX_IDENTIFIER_LENGTH) {
    throw new InvalidIdentifierError(
      name,
      `Identifier exceeds maximum length of ${String(MAX_IDENTIFIER_LENGTH)} characters`,
    );
  }

  if (name.includes("\x00")) {
    throw new InvalidIdentifierError(
      name,
      "Identifier contains invalid characters (null bytes).",
    );
  }

  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * Strips outer quotes from an identifier and unescapes inner quotes.
 * 
 * @param name - The identifier to unquote
 * @returns The unquoted identifier
 */
export function unquoteIdentifier(name: string): string {
  if (!name || name.length < 2) return name;
  const first = name[0];
  const last = name[name.length - 1];

  if (first === "[" && last === "]") {
    const inner = name.slice(1, -1);
    return inner.includes("]") ? name : inner;
  }

  if (
    (first === '"' && last === '"') ||
    (first === "'" && last === "'") ||
    (first === '`' && last === '`')
  ) {
    const inner = name.slice(1, -1);
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] === first) {
        if (inner[i + 1] === first) {
          i++;
        } else {
          return name;
        }
      }
    }
    if (first === '"') return inner.replace(/""/g, '"');
    if (first === "'") return inner.replace(/''/g, "'");
    if (first === '`') return inner.replace(/``/g, '`');
  }
  return name;
}

/**
 * Parses a table reference string into schema and table components,
 * respecting SQL quoting rules to correctly handle dots within quotes.
 * Removes outer quotes from the components.
 * 
 * @param ref - The table reference string to parse
 * @returns An object containing the optional schema and the table name
 */
export function parseTableReference(ref: string): { schema?: string; table: string } {
  if (!ref.includes('.')) {
    return { table: unquoteIdentifier(ref) };
  }

  let inQuote: string | null = null;
  for (let i = 0; i < ref.length; i++) {
    const char = ref[i];
    
    if (inQuote) {
      if (char === inQuote) {
        if (i + 1 < ref.length && ref[i + 1] === inQuote) {
          i++; // skip escaped quote
        } else {
          inQuote = null;
        }
      } else if (inQuote === "[" && char === "]") {
        inQuote = null;
      }
    } else {
      if (char === '"' || char === "'" || char === '`' || char === "[") {
        inQuote = char;
      } else if (char === '.') {
        return {
          schema: unquoteIdentifier(ref.substring(0, i)),
          table: unquoteIdentifier(ref.substring(i + 1)),
        };
      }
    }
  }

  return { table: unquoteIdentifier(ref) };
}
