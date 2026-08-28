const cp = require('child_process');

const child = cp.spawn('node', [
    'C:/Users/chris/Desktop/db-mcp/dist/cli.js',
    '--transport', 'stdio',
    '--sqlite-native', 'C:/Users/chris/Desktop/db-mcp/data/test-encrypted.db',
    '--csv', '--spatialite',
    '--tool-filter', 'codemode',
    '--audit-log', 'C:/Users/chris/Desktop/db-mcp/logs/mcp-audit.db',
    '--audit-backup'
], { 
    env: { 
        ...process.env, 
        DB_ENCRYPTION_KEY: "x'AB00A8AC3198733F36C7926302C4DB18BF02D29FDECE3E939D63D9716099383E'", 
        ALLOWED_IO_ROOTS: 'C:/Users/chris/Desktop/db-mcp/test-server,C:/Users/chris/Desktop/db-mcp/data' 
    } 
});

let out = '';
child.stdout.on('data', d => {
    const s = d.toString();
    out += s;
    const lines = out.split('\n');
    for (const line of lines) {
        if (!line.trim()) continue;
        try {
            const obj = JSON.parse(line);
            if (obj.id === 2) {
                console.log(JSON.stringify(obj.result, null, 2));
                child.kill();
                process.exit(0);
            }
        } catch(e) {}
    }
});
setTimeout(() => {
    child.stdin.write(JSON.stringify({jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2024-11-05', capabilities:{}, clientInfo:{name:'test', version:'1.0'}}}) + '\n');
    setTimeout(() => {
        child.stdin.write(JSON.stringify({jsonrpc:'2.0', id:2, method:'resources/read', params:{uri:'sqlite://metrics'}}) + '\n');
    }, 500);
}, 1000);
