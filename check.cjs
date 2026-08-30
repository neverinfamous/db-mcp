const fs = require('fs');
const content = fs.readFileSync('dist/chunk-CPT2RLR5.js', 'utf8');
const regex = /CREATE TABLE IF NOT EXISTS "\$\{MIGRATIONS_TABLE\}"[^`]+/g;
const matches = content.match(regex);
console.log(matches ? matches[0] : "Not found");
