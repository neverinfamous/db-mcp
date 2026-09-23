const sqlStr = "";
        const cleanedSql = sqlStr.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--.*$/gm, ' ');
        let moduleName = "unknown";
        const ident = '(?:[a-zA-Z0-9_]+|"[^"]+"|\\\\\'[^\']+\\\\\'|`[^`]+`|\\[[^\\]]+\\])';
        const tableRef = `(?:${ident}\\.)?${ident}`;
        const regex = new RegExp(`CREATE\\s+VIRTUAL\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${tableRef}\\s+USING\\s+(${ident}|[^\\s(;]+)`, 'i');
        const usingMatch = regex.exec(cleanedSql);
        if (usingMatch?.[1]) {
          moduleName = usingMatch[1].replace(/^["'\`\\[]|["'\`\\]]$/g, "");
        }
console.log(ident);
