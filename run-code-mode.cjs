const cp = require('child_process');

async function runCodeMode(code) {
    return new Promise((resolve, reject) => {
        const child = cp.spawn('node', [
            'C:/Users/chris/Desktop/db-mcp/dist/cli.js',
            '--transport', 'stdio',
            '--sqlite-native', 'C:/Users/chris/Desktop/db-mcp/data/test-encrypted.db',
            '--csv', '--spatialite',
            '--tool-filter', 'codemode',
            '--audit-log', 'C:/Users/chris/Desktop/db-mcp/logs/mcp-audit.db',
            '--audit-backup'
            // no metrics export so it doesn't conflict
        ], { 
            env: { 
                ...process.env, 
                DB_ENCRYPTION_KEY: "x'AB00A8AC3198733F36C7926302C4DB18BF02D29FDECE3E939D63D9716099383E'", 
                ALLOWED_IO_ROOTS: 'C:/Users/chris/Desktop/db-mcp/test-server,C:/Users/chris/Desktop/db-mcp/data' 
            } 
        });

        let outputData = "";
        child.stdout.on('data', d => {
            const str = d.toString();
            outputData += str;
            console.log("SERVER:", str);
            
            // Try parsing JSON RPC response
            const lines = outputData.split('\n');
            for (const line of lines) {
                if (!line.trim()) continue;
                try {
                    const obj = JSON.parse(line);
                    if (obj.id === 2) {
                        child.kill();
                        resolve(obj.result);
                    }
                } catch(e) {}
            }
        });
        
        child.stderr.on('data', (d) => console.error("SERVER-ERR:", d.toString()));

        setTimeout(() => {
            // Init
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

            // Execute Code
            setTimeout(() => {
                child.stdin.write(JSON.stringify({
                    jsonrpc: "2.0",
                    id: 2,
                    method: "tools/call",
                    params: {
                        name: "sqlite_execute_code",
                        arguments: { code }
                    }
                }) + "\n");
            }, 500);
        }, 1000);

        setTimeout(() => {
            child.kill();
            reject(new Error("Timeout waiting for response"));
        }, 10000);
    });
}

(async () => {
    try {
        const code = process.argv[2];
        const res = await runCodeMode(code);
        console.log(JSON.stringify(res));
    } catch(e) {
        console.error(e);
        process.exit(1);
    }
})();
