const cp = require('child_process');
const child = cp.spawn('node', [
    'C:/Users/chris/Desktop/db-mcp/dist/cli.js',
    '--transport', 'stdio',
    '--sqlite-native', 'C:/Users/chris/Desktop/db-mcp/data/test-encrypted.db',
    '--csv', '--spatialite',
    '--tool-filter', 'codemode',
    '--audit-log', 'C:/Users/chris/Desktop/db-mcp/logs/mcp-audit.db',
    '--audit-backup',
    '--metrics-export', 'prometheus',
    '--port', '3120',
    '--server-host', '0.0.0.0'
], { 
    env: { 
        ...process.env, 
        DB_ENCRYPTION_KEY: "x'AB00A8AC3198733F36C7926302C4DB18BF02D29FDECE3E939D63D9716099383E'", 
        ALLOWED_IO_ROOTS: 'C:/Users/chris/Desktop/db-mcp/test-server,C:/Users/chris/Desktop/db-mcp/data' 
    } 
});

child.stdout.on('data', d => console.log('STDOUT:', d.toString()));
child.stderr.on('data', d => console.error('STDERR:', d.toString()));
child.on('exit', c => console.log('EXIT:', c));

// Wait 5 seconds, then send a basic JSON RPC init message
setTimeout(() => {
    child.stdin.write(JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: {name: "test", version: "1.0"}
        }
    }) + "\n");
}, 5000);

setTimeout(() => child.kill(), 10000);
