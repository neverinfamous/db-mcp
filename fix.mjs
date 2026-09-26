import fs from 'fs';
const p = 'src/adapters/sqlite/tools/text/fts-search.ts';
let code = fs.readFileSync(p, 'utf8');

const target1 = `            const colResult = await adapter.executeReadQuery(\`PRAGMA table_info(\${safeTable})\`, []);`;
const replacement1 = `            let pragmaQuery = \`PRAGMA table_info(\${safeTableBaseName})\`;
            const parsed = parseTableReference(input.table);
            if (parsed.schema) pragmaQuery = \`PRAGMA \${quoteIdentifier(parsed.schema)}.table_info(\${safeTableBaseName})\`;
            const colResult = await adapter.executeReadQuery(pragmaQuery, []);`;
code = code.replace(target1, replacement1);

const target2 = `          const colResult = await adapter.executeReadQuery(
            \`PRAGMA table_info(\${safeTable})\`,
            [],
          );`;
const replacement2 = `          let pragmaQuery = \`PRAGMA table_info(\${safeTableBaseName})\`;
          const parsed = parseTableReference(input.table);
          if (parsed.schema) pragmaQuery = \`PRAGMA \${quoteIdentifier(parsed.schema)}.table_info(\${safeTableBaseName})\`;
          const colResult = await adapter.executeReadQuery(pragmaQuery, []);`;
code = code.replace(target2, replacement2);

const target3 = `          const colResult = await adapter.executeReadQuery(
            \`PRAGMA table_info(\${safeTable})\`,
            queryParams,
          );`;
const replacement3 = `          let pragmaQuery = \`PRAGMA table_info(\${safeTableBaseName})\`;
          const parsed = parseTableReference(input.table);
          if (parsed.schema) pragmaQuery = \`PRAGMA \${quoteIdentifier(parsed.schema)}.table_info(\${safeTableBaseName})\`;
          const colResult = await adapter.executeReadQuery(pragmaQuery, queryParams);`;
code = code.replace(target3, replacement3);

fs.writeFileSync(p, code);
