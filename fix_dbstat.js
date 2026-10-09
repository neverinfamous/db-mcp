import fs from 'fs';

// 1. Update schema
const schemaFile = 'src/adapters/sqlite/schemas/stats/dbstat.ts';
let schemaContent = fs.readFileSync(schemaFile, 'utf8');
schemaContent = schemaContent.replace(
  /export const DbstatSchema = z\.object\(\{\}\)\.strict\(\);/,
  `export const DbstatSchema = z.object({
  schema: z.string().trim().min(1, "Schema name cannot be empty").max(100, "Schema name exceeds maximum allowed length of 100 characters").optional().describe("Specific schema to analyze (e.g., 'main', 'temp', or an attached database name). Defaults to main."),
}).strict();`
);
fs.writeFileSync(schemaFile, schemaContent, 'utf8');

// 2. Update analysis.ts handler
const analysisFile = 'src/adapters/sqlite/tools/virtual/analysis.ts';
let analysisContent = fs.readFileSync(analysisFile, 'utf8');
analysisContent = analysisContent.replace(
  /const dbstatResult = await adapter\.executeReadQuery\(\s*"SELECT name, sum\(pgsize\) as totalPayload, sum\(unused\) as totalUnused, sum\(ncell\) as totalCells, max\(payload\) as maxPayload, count\(\*\) as pageCount FROM dbstat GROUP BY name ORDER BY totalPayload DESC;"\s*\);/g,
  `const input = DbstatSchema.parse(_params || {});
            const escapedSchema = input.schema ? input.schema.replace(/'/g, "''") : 'main';
            const dbstatResult = await adapter.executeReadQuery(
              \`SELECT name, sum(pgsize) as totalPayload, sum(unused) as totalUnused, sum(ncell) as totalCells, max(payload) as maxPayload, count(*) as pageCount FROM dbstat('\${escapedSchema}') GROUP BY name ORDER BY totalPayload DESC;\`
            );`
);
fs.writeFileSync(analysisFile, analysisContent, 'utf8');
console.log('Fixed dbstat!');
