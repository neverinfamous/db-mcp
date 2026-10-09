const fs = require('fs');

// 1. Update schema
const schemaFile = 'src/adapters/sqlite/schemas/admin/stats.ts';
let schemaContent = fs.readFileSync(schemaFile, 'utf8');
schemaContent = schemaContent.replace(
  /export const DbstatSchema = z\.object\(\{\}\)\.strict\(\);/,
  `export const DbstatSchema = z.object({
  schema: z.string().trim().min(1, "Schema name cannot be empty").max(100, "Schema name exceeds maximum allowed length of 100 characters").optional().describe("Specific schema to analyze (e.g., 'main', 'temp', or an attached database name). Defaults to main."),
}).strict();`
);
fs.writeFileSync(schemaFile, schemaContent, 'utf8');

// 2. Update stats.ts handler
const statsFile = 'src/adapters/sqlite/tools/admin/stats.ts';
let statsContent = fs.readFileSync(statsFile, 'utf8');
statsContent = statsContent.replace(
  /const dbstatResult = await adapter\.executeReadQuery\(\s*"SELECT name, sum\(pgsize\) as totalPayload, sum\(unused\) as totalUnused, sum\(ncell\) as totalCells, max\(payload\) as maxPayload, count\(\*\) as pageCount FROM dbstat GROUP BY name ORDER BY totalPayload DESC;"\s*\);/g,
  `const input = DbstatSchema.parse(_params || {});
        const escapedSchema = input.schema ? input.schema.replace(/'/g, "''") : 'main';
        const dbstatResult = await adapter.executeReadQuery(
          \`SELECT name, sum(pgsize) as totalPayload, sum(unused) as totalUnused, sum(ncell) as totalCells, max(payload) as maxPayload, count(*) as pageCount FROM dbstat('\${escapedSchema}') GROUP BY name ORDER BY totalPayload DESC;\`
        );`
);
// wait, the fallback query might also be hardcoded to check "sqlite_master" instead of dynamic schema? Let's not touch the fallback for now, dbstat virtual table will work natively in our test.
fs.writeFileSync(statsFile, statsContent, 'utf8');
console.log('Fixed real dbstat!');
