const r = /\bPRAGMA\s+(?:["'`\[]?[a-zA-Z_0-9]+["'`\]]?\.)?["'`\[]?([a-zA-Z_0-9]+)["'`\]]?\s*(?:=|\()/gi;
const tests = [
  'PRAGMA trusted_schema=1',
  'PRAGMA "trusted_schema"=1',
  'PRAGMA `trusted_schema`=1',
  'PRAGMA [trusted_schema]=1',
  'PRAGMA main."trusted_schema"=1'
];
for (const t of tests) {
  const match = Array.from(t.matchAll(r));
  console.log(t, "=>", match[0]?.[1]);
}
