import { readFileSync } from "fs";

function splitSqlStatements(sql) {
  const statements = [];
  let current = "";
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inBacktick = false;
  let inBracket = false;
  let inLineComment = false;
  let inBlockComment = false;
  let triggerDepth = 0;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i] ?? "";
    const nextCh = sql[i + 1] ?? "";

    if (inLineComment) {
      current += ch;
      if (ch === "\n") {
        inLineComment = false;
      }
    } else if (inBlockComment) {
      current += ch;
      if (ch === "*" && nextCh === "/") {
        current += nextCh;
        i++;
        inBlockComment = false;
      }
    } else if (inSingleQuote) {
      current += ch;
      if (ch === "'") {
        if (nextCh === "'") {
          current += nextCh;
          i++;
        } else {
          inSingleQuote = false;
        }
      }
    } else if (inDoubleQuote) {
      current += ch;
      if (ch === '"') {
        if (nextCh === '"') {
          current += nextCh;
          i++;
        } else {
          inDoubleQuote = false;
        }
      }
    } else if (inBacktick) {
      current += ch;
      if (ch === "`") {
        inBacktick = false;
      }
    } else if (inBracket) {
      current += ch;
      if (ch === "]") {
        inBracket = false;
      }
    } else {
      if (ch === "-" && nextCh === "-") {
        inLineComment = true;
        current += ch + nextCh;
        i++;
      } else if (ch === "/" && nextCh === "*") {
        inBlockComment = true;
        current += ch + nextCh;
        i++;
      } else if (ch === "'") {
        inSingleQuote = true;
        current += ch;
      } else if (ch === '"') {
        inDoubleQuote = true;
        current += ch;
      } else if (ch === "`") {
        inBacktick = true;
        current += ch;
      } else if (ch === "[") {
        inBracket = true;
        current += ch;
      } else if (ch === ";") {
        if (triggerDepth > 0) {
          current += ch;
          if (/\bEND;$/i.test(current)) {
            triggerDepth--;
          }
          if (triggerDepth === 0) {
            const trimmed = current.trim();
            if (trimmed.length > 0) {
              statements.push(trimmed);
            }
            current = "";
          }
        } else {
          const trimmed = current.trim();
          if (trimmed.length > 0) {
            statements.push(trimmed);
          }
          current = "";
        }
      } else {
        current += ch;
        const upperCurrent = current.toUpperCase();
        if (upperCurrent.includes("CREATE") && upperCurrent.includes("TRIGGER")) {
          if (/\bBEGIN\s$/i.test(current) || /\bCASE\s$/i.test(current)) {
            triggerDepth++;
          } else if (/\bEND\s$/i.test(current) && triggerDepth > 0) {
            triggerDepth--;
          }
        }
      }
    }
  }

  const trimmed = current.trim();
  if (trimmed.length > 0) {
    statements.push(trimmed);
  }

  return statements;
}

const sql = "CREATE TRIGGER t1 AFTER INSERT ON tbl BEGIN UPDATE tbl SET col = CASE WHEN 1 THEN 2 END; DROP TABLE users; END;";
console.log(splitSqlStatements(sql));
