import fs from 'fs';
const file = 'src/adapters/sqlite/tools/json-helpers/read.ts';
let content = fs.readFileSync(file, 'utf8');

const target = `/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?(Z|[+-]\\d{2}:\\d{2})$/`;
const replacement = `/^\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?(Z|[+-]\\d{2}:\\d{2})?$/`;

content = content.split(target).join(replacement);
fs.writeFileSync(file, content);
