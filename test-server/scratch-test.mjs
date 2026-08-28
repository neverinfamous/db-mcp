import { spawn } from 'child_process';

const serverProc = spawn('node', [
  '../dist/cli.js',
  '--transport', 'stdio',
  '--sqlite', '../data/test.db',
  '--tool-filter', 'codemode,stats'
], { stdio: ['pipe', 'pipe', 'inherit'] });

const id = 1;
const request = {
  jsonrpc: "2.0",
  id: id,
  method: "resources/read",
  params: {
    uri: "sqlite://metrics"
  }
};

let buffer = '';

serverProc.stdout.on('data', (data) => {
  const str = data.toString();
  console.log("RAW STDOUT:", str);
  buffer += str;
  let lines = buffer.split('\n');
  buffer = lines.pop();
  
  for (const line of lines) {
    if (line.trim()) {
      try {
        const msg = JSON.parse(line);
        if (msg.id === id) {
          console.log("RESPONSE:", JSON.stringify(msg, null, 2));
          serverProc.kill();
          process.exit(0);
        } else {
          console.log("OTHER:", JSON.stringify(msg, null, 2));
        }
      } catch (e) {
        console.log("NON-JSON:", line);
      }
    }
  }
});

serverProc.stdin.write(JSON.stringify({
  jsonrpc: "2.0",
  id: 0,
  method: "initialize",
  params: {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" }
  }
}) + '\n');

serverProc.stdin.write(JSON.stringify({
  jsonrpc: "2.0",
  method: "notifications/initialized"
}) + '\n');

setTimeout(() => {
  console.log("Sending request...");
  serverProc.stdin.write(JSON.stringify(request) + '\n');
}, 1000);

setTimeout(() => {
  console.log("Timeout reached.");
  serverProc.kill();
  process.exit(1);
}, 5000);
