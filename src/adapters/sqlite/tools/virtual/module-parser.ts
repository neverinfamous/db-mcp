/**
 * Virtual Table DDL Module Parser
 *
 * Extracts the module identifier from a comment-stripped CREATE VIRTUAL TABLE statement.
 */

import { unquoteIdentifier } from "../../../../utils/index.js";

/**
 * Extract the module name from a comment-stripped CREATE VIRTUAL TABLE statement.
 * Handles quoted/bracketed table names, embedded USING keywords inside identifiers,
 * and special identifier characters (e.g., $, Unicode).
 */
export function extractVirtualTableModule(cleanedSql: string): string {
  let inString = false;
  let stringChar = "";
  let inBrackets = false;

  const tokens: { text: string; start: number }[] = [];
  let currentToken = "";

  for (let i = 0; i < cleanedSql.length; i++) {
    const c = cleanedSql[i] ?? "";
    if (!inString && !inBrackets) {
      if (c === "'" || c === '"' || c === "`") {
        if (currentToken.length > 0) {
          tokens.push({ text: currentToken, start: i - currentToken.length });
          currentToken = "";
        }
        inString = true;
        stringChar = c;
        currentToken += c;
      } else if (c === "[") {
        if (currentToken.length > 0) {
          tokens.push({ text: currentToken, start: i - currentToken.length });
          currentToken = "";
        }
        inBrackets = true;
        currentToken += c;
      } else if (/\s/.test(c)) {
        if (currentToken.length > 0) {
          tokens.push({ text: currentToken, start: i - currentToken.length });
          currentToken = "";
        }
      } else if (c === "(" || c === ")" || c === "," || c === "." || c === ";") {
        if (currentToken.length > 0) {
          tokens.push({ text: currentToken, start: i - currentToken.length });
          currentToken = "";
        }
        tokens.push({ text: c, start: i });
      } else {
        currentToken += c;
      }
    } else if (inString) {
      currentToken += c;
      if (c === stringChar) {
        if (i + 1 < cleanedSql.length && cleanedSql[i + 1] === stringChar) {
          currentToken += stringChar;
          i++; // Skip escaped quote
        } else {
          inString = false;
          tokens.push({
            text: currentToken,
            start: i - currentToken.length + 1,
          });
          currentToken = "";
        }
      }
    } else if (inBrackets) {
      currentToken += c;
      if (c === "]") {
        inBrackets = false;
        tokens.push({
          text: currentToken,
          start: i - currentToken.length + 1,
        });
        currentToken = "";
      }
    }
  }
  if (currentToken.length > 0) {
    tokens.push({
      text: currentToken,
      start: cleanedSql.length - currentToken.length,
    });
  }

  // Find the USING token. We look for the LAST 'USING' before the first '('
  // In CREATE VIRTUAL TABLE, arguments come after '('
  let usingIdx = -1;
  const parenIdx = tokens.findIndex((t) => t.text === "(");
  const limit = parenIdx !== -1 ? parenIdx : tokens.length;

  for (let i = 0; i < limit; i++) {
    if (tokens[i]?.text.toUpperCase() === "USING") {
      usingIdx = i;
    }
  }

  if (usingIdx !== -1 && usingIdx + 1 < tokens.length) {
    const rawModule = tokens[usingIdx + 1]?.text ?? "";
    if (rawModule !== "" && rawModule !== "(" && rawModule !== ";") {
      return unquoteIdentifier(rawModule);
    }
  }

  return "unknown";
}
