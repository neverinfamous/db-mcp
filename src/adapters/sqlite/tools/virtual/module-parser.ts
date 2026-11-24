/**
 * Virtual Table DDL Module Parser
 *
 * Extracts the module identifier from a comment-stripped CREATE VIRTUAL TABLE statement.
 */

import { unquoteIdentifier } from "../../../../utils/index.js";

interface ParsedToken {
  text: string;
  start: number;
}

function flushToken(
  tokens: ParsedToken[],
  currentToken: string,
  endIndex: number,
): string {
  if (currentToken.length > 0) {
    tokens.push({
      text: currentToken,
      start: endIndex - currentToken.length,
    });
  }
  return "";
}

function tokenizeVirtualTableDdl(cleanedSql: string): ParsedToken[] {
  let inString = false;
  let stringChar = "";
  let inBrackets = false;
  const tokens: ParsedToken[] = [];
  let currentToken = "";

  for (let i = 0; i < cleanedSql.length; i++) {
    const c = cleanedSql[i] ?? "";
    if (inString) {
      currentToken += c;
      if (c !== stringChar) continue;
      if (i + 1 < cleanedSql.length && cleanedSql[i + 1] === stringChar) {
        currentToken += stringChar;
        i++;
      } else {
        inString = false;
        currentToken = flushToken(tokens, currentToken, i + 1);
      }
      continue;
    }
    if (inBrackets) {
      currentToken += c;
      if (c === "]") {
        inBrackets = false;
        currentToken = flushToken(tokens, currentToken, i + 1);
      }
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      currentToken = flushToken(tokens, currentToken, i);
      inString = true;
      stringChar = c;
      currentToken += c;
    } else if (c === "[") {
      currentToken = flushToken(tokens, currentToken, i);
      inBrackets = true;
      currentToken += c;
    } else if (/\s/.test(c)) {
      currentToken = flushToken(tokens, currentToken, i);
    } else if (c === "(" || c === ")" || c === "," || c === "." || c === ";") {
      currentToken = flushToken(tokens, currentToken, i);
      tokens.push({ text: c, start: i });
    } else {
      currentToken += c;
    }
  }
  flushToken(tokens, currentToken, cleanedSql.length);
  return tokens;
}

/**
 * Extract the module name from a comment-stripped CREATE VIRTUAL TABLE statement.
 * Handles quoted/bracketed table names, embedded USING keywords inside identifiers,
 * and special identifier characters (e.g., $, Unicode).
 */
export function extractVirtualTableModule(cleanedSql: string): string {
  const tokens = tokenizeVirtualTableDdl(cleanedSql);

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
