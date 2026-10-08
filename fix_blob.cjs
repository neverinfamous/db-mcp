const fs = require('fs');
 // Need to check if available, otherwise just use readdir
const path = require('path');

const dir = 'src/adapters/sqlite/tools/text';
const files = fs.readdirSync(dir).filter(f => f.endsWith('.ts'));

let changedFiles = 0;
for (const file of files) {
  const filePath = path.join(dir, file);
  let content = fs.readFileSync(filePath, 'utf8');
  
  const search = '`json_array(${pkCols.map(c => quoteIdentifier(typeof c["name"] === "string" ? c["name"] : "")).join(", ")})`';
  const replace = '`json_array(${pkCols.map(c => `quote(${quoteIdentifier(typeof c["name"] === "string" ? c["name"] : "")})`).join(", ")})`';
  
  if (content.includes(search)) {
    content = content.split(search).join(replace);
    fs.writeFileSync(filePath, content);
    console.log('Fixed', file);
    changedFiles++;
  }
  
  // formatting.ts uses a slightly different one maybe?
  const search2 = '`json_array(${pkCols.map((c) => quoteIdentifier(typeof c["name"] === "string" ? c["name"] : "")).join(", ")})`';
  const replace2 = '`json_array(${pkCols.map((c) => `quote(${quoteIdentifier(typeof c["name"] === "string" ? c["name"] : "")})`).join(", ")})`';
  if (content.includes(search2)) {
    content = content.split(search2).join(replace2);
    fs.writeFileSync(filePath, content);
    console.log('Fixed', file);
    changedFiles++;
  }
}
console.log('Total fixed:', changedFiles);
