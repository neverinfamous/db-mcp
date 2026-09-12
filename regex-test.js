const sqlStr = "CREATE VIRTUAL TABLE t USING /* comment */ fts5(title, body)";
const cleanedSql = sqlStr.replace(/^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/, "");
const match = /USING\s+(?:["'`\[])?([^"'`\]\s(]+)/i.exec(cleanedSql);
console.log("list.ts match:", match?.[1]);

const infoCleanedSql = sqlStr.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--.*$/gm, ' ');
const infoMatch = /USING\s+("[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\]|[^\s(;]+)/i.exec(infoCleanedSql);
let moduleName = "unknown";
if (infoMatch?.[1]) {
  moduleName = infoMatch[1].replace(/^["'`\[]|["'`\]]$/g, "");
}
console.log("info.ts match:", moduleName);
