/**
 * Column List String Parsing Helpers for Upsert & Batch Insert Coercion
 */

const splitUnquotedCsvColumns = (trimmed: string): string[] | undefined => {
  const parts: string[] = [];
  let current = "";
  let quoteChar: string | null = null;
  let bracketDepth = 0;
  let hasUnquotedComma = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      current += ch;
      if (ch === quoteChar && trimmed[i + 1] === quoteChar) {
        current += trimmed[i + 1] ?? "";
        i++;
      } else if (ch === quoteChar) {
        quoteChar = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quoteChar = ch;
      current += ch;
    } else if (ch === "[") {
      bracketDepth++;
      current += ch;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth--;
      current += ch;
    } else if (ch === "," && bracketDepth === 0) {
      hasUnquotedComma = true;
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }

  if (!hasUnquotedComma || quoteChar !== null || bracketDepth !== 0) {
    return undefined;
  }
  parts.push(current.trim());
  const filtered = parts.filter(Boolean);
  return filtered.length > 0 ? filtered : undefined;
};

/** Parse comma-separated or JSON-array column list strings into string arrays. */
export const parseColumnListString = (raw: string): string[] | undefined => {
  const trimmed = raw.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        Array.isArray(parsed) &&
        parsed.every((item): item is string => typeof item === "string")
      ) {
        return parsed;
      }
    } catch {
      /* fall through */
    }
  }
  if (trimmed.includes(",")) {
    return splitUnquotedCsvColumns(trimmed);
  }
  return undefined;
};
