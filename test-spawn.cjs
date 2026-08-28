const { spawn } = require('child_process');
const p = spawn('node', [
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
    ALLOWED_IO_ROOTS: 'C:/Users/chris/Desktop/db-mcp/test-server,C:/Users/chris/Desktop/db-mcp/data',
    FORCE_IN_MEMORY_RATE_LIMIT: 'true',
    NODE_ENV: 'development',
    SPATIALITE_PATH: 'C:/Users/chris/Desktop/db-mcp/extensions/mod_spatialite-5.1.0-win-amd64/mod_spatialite.dll',
    AUDIT_READS: 'true'
  }
});
p.stdout.on('data', d => console.log('OUT:', d.toString()));
p.stderr.on('data', d => console.log('ERR:', d.toString()));
p.on('exit', c => console.log('EXIT:', c));
setTimeout(() => p.kill(), 3000);
