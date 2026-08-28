const { spawn } = require('child_process');

const server = spawn('node', [
    'dist/cli.js', '--transport', 'stdio', '--sqlite-native', 'C:/Users/chris/Desktop/db-mcp/data/test-encrypted.db', '--tool-filter', 'codemode'
], {
    env: { 
        ...process.env, 
        DB_ENCRYPTION_KEY: "x'AB00A8AC3198733F36C7926302C4DB18BF02D29FDECE3E939D63D9716099383E'",
        ALLOWED_IO_ROOTS: "C:/Users/chris/Desktop/db-mcp/test-server,C:/Users/chris/Desktop/db-mcp/data"
    }
});

let output = '';
server.stdout.on('data', data => {
    output += data.toString();
    if (output.includes('"id":1')) {
        console.log(output);
        server.kill();
    }
});
server.stderr.on('data', data => {
    console.error('STDERR:', data.toString());
});

const req = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
        name: "sqlite_execute_code",
        arguments: {
            code: "return await sqlite.stats.statsTopN({ table: 'test_products', column: 'price', n: 3, selectColumns: ['id', 'name', 'price'] });"
        }
    }
};

setTimeout(() => {
    server.stdin.write(JSON.stringify(req) + '\n');
}, 1000);

setTimeout(() => server.kill(), 5000);
