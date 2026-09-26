const fs = require('fs');
const p = 'src/adapters/sqlite/tools/text/fts-search.ts';
const pTemp = 'src/adapters/sqlite/tools/text/fts-search.temp.ts';
let code = fs.readFileSync(p, 'utf8');
code = code.replace(
  /let pragmaQuery = PRAGMA table_info\(\);\\n.*?\\n.*?\\n.*?\\n.*?\\n.*?\\n.*?;/g,
  `let pragmaQuery = \`PRAGMA table_info(\${safeTableBaseName})\`;
          const parsed = parseTableReference(input.table);
          if (parsed.schema) pragmaQuery = \`PRAGMA \${quoteIdentifier(parsed.schema)}.table_info(\${safeTableBaseName})\`;
          const colResult = await adapter.executeReadQuery(pragmaQuery, queryParams);`
);
fs.writeFileSync(p, code);
