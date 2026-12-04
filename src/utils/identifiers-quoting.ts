/**
 * db-mcp - Identifier Quoting & Parsing Utilities
 */

/**
 * Regex pattern for valid SQLite identifiers
 * Must start with letter or underscore, followed by letters, digits, or underscores
 */
export const IDENTIFIER_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/**
 * Maximum identifier length (practical SQLite limit)
 */
export const MAX_IDENTIFIER_LENGTH = 255;

/**
 * Regex pattern for valid SQLite column types
 * SQLite type-names can be identifiers with optional (size) or (size, precision)
 */
export const COLUMN_TYPE_PATTERN =
  /^[a-zA-Z_][a-zA-Z0-9_\s]*(\(\s*-?[0-9]+(\s*,\s*-?[0-9]+)?\s*\))?$/;

/**
 * Error thrown when an identifier is invalid
 */
export class InvalidIdentifierError extends Error {
  constructor(
    public readonly identifier: string,
    public readonly reason: string,
  ) {
    const idStr =
      identifier === "" ? "<empty string>" : (identifier ?? "unknown");
    const truncated =
      idStr.length > 50 ? idStr.substring(0, 50) + "..." : idStr;
    super(`Invalid identifier "${truncated}": ${reason}`);
    this.name = "InvalidIdentifierError";
  }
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
  if (parsed.schema !== undefined) {
    if (parsed.schema === "" || parsed.table === "") {
      throw new InvalidIdentifierError(
        name,
        "Schema and table names cannot be empty",
      );
    }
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
    (first === "`" && last === "`")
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
    if (first === "`") return inner.replace(/``/g, "`");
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
export function parseTableReference(ref: string): {
  schema?: string;
  table: string;
} {
  if (!ref.includes(".")) {
    return { table: unquoteIdentifier(ref) };
  }

  let inQuote: string | null = null;
  for (let i = 0; i < ref.length; i++) {
    const char = ref[i];

    if (inQuote) {
      if (inQuote === "[") {
        if (char === "]") {
          inQuote = null;
        }
      } else if (char === inQuote) {
        if (i + 1 < ref.length && ref[i + 1] === inQuote) {
          i++; // skip escaped quote
        } else {
          inQuote = null;
        }
      }
    } else {
      if (char === '"' || char === "'" || char === "`" || char === "[") {
        inQuote = char;
      } else if (char === "." && (i > 0 || ref.slice(1).trim() === "")) {
        return {
          schema: unquoteIdentifier(ref.substring(0, i)),
          table: unquoteIdentifier(ref.substring(i + 1)),
        };
      }
    }
  }

  return { table: unquoteIdentifier(ref) };
}

/**
 * Split a `table.column` or `schema.table.column` reference at the last
 * unquoted dot when both parts are non-empty and non-blank.
 */
export function splitDottedTableColumn(
  raw: string,
): { table: string; column: string } | null {
  const trimmed = raw.trim();
  let quoteChar: string | null = null;
  let lastDotIdx = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      if (
        (quoteChar === "[" && ch === "]") ||
        (quoteChar !== "[" && ch === quoteChar)
      ) {
        if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
          i++;
        } else {
          quoteChar = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
    } else if (ch === ".") {
      lastDotIdx = i;
    }
  }
  if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
  const tablePart = trimmed.slice(0, lastDotIdx).trim();
  const columnPart = trimmed.slice(lastDotIdx + 1).trim();
  if (
    tablePart === "" ||
    columnPart === "" ||
    /^(?:""|''|``|\[\])$/.test(tablePart) ||
    /^(?:""|''|``|\[\])$/.test(columnPart)
  ) {
    return null;
  }
  return { table: tablePart, column: columnPart };
}

