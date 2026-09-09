const fs = require('fs');
const path = 'tests/adapters/sqlite/tools/vector/vector.test.ts';
let content = fs.readFileSync(path, 'utf8');
content = content.replace(/vector:\s*(\"[^\"]+\"|null)/g, (match, val) => {
  return \ector: \, _json_vec: \\;
});
fs.writeFileSync(path, content);
console.log('Fixed tests');
