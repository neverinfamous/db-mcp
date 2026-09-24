const sql = "CREATE VIRTUAL TABLE weird_table2 USING \"fts5\" (title)";
const ident = '(?:[a-zA-Z0-9_]+|"(?:[^"]|"")+"|\'(?:[^\']|\'\')+\'|`(?:[^`]|``)+`|\\[[^\\]]+\\])';
const tableRef = `(?:${ident}\\.)?${ident}`;
const regex = new RegExp(`CREATE\\s+VIRTUAL\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${tableRef}\\s+USING\\s+(${ident}|[^\\s(;]+)`, 'i');
const usingMatch = regex.exec(sql);
console.log(usingMatch ? usingMatch[1].replace(/^["'`\\[]|["'`\\]]$/g, "") : "null");
