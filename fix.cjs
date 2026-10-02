const fs = require('fs');

let c = fs.readFileSync('src/adapters/sqlite/tools/text/substring.ts', 'utf8');
c = c.replace(
  /if \(input\.length !== undefined\) \{\s*substrExpr = `substr\(\$\{column\}, \?, \?\)`[^}]+\} else \{\s*substrExpr = `substr\(\$\{column\}, \?\)`[^}]+\}/m,
  `if (input.length !== undefined) {
          let safeLength = input.length;
          if (safeLength > 10000) safeLength = 10000;
          if (safeLength < -10000) safeLength = -10000;
          substrExpr = \`substr(\${column}, ?, ?)\`;
          queryParams.push(input.start, safeLength);
        } else {
          substrExpr = \`substr(\${column}, ?, 10000)\`;
          queryParams.push(input.start);
        }`
);
fs.writeFileSync('src/adapters/sqlite/tools/text/substring.ts', c);

let f = fs.readFileSync('src/adapters/sqlite/tools/text/formatting.ts', 'utf8');
f = f.replace(
  /let sql = `SELECT rowid as __rowid, \$\{column\} as transformed FROM \$\{table\}`;/g,
  'let sql = `SELECT rowid as __rowid, substr(${column}, 1, 10000) as transformed FROM ${table}`;'
);
fs.writeFileSync('src/adapters/sqlite/tools/text/formatting.ts', f);
