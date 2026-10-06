const sqlStr = 'CREATE VIRTUAL TABLE "inject\\"\\" USING fts5(id); --" USING csv(filename="test.csv")';
let cleanSql = sqlStr;
cleanSql = cleanSql.replace(/'(?:[^']|'')*'/g, '');
cleanSql = cleanSql.replace(/"(?:[^"]|"")*"/g, '');
cleanSql = cleanSql.replace(/\[[^\]]*\]/g, '');
cleanSql = cleanSql.replace(/`(?:[^`]|``)*`/g, '');
console.log(cleanSql);
