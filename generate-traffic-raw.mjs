async function run() {
  const initRes = await fetch("http://127.0.0.1:3120/mcp", {
    method: "POST",
    headers: { 
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream"
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1.0" } }
    })
  });
  
  const sessionId = initRes.headers.get("mcp-session-id");
  console.log("Got Session ID:", sessionId);
  if (!sessionId) {
      console.log("Response:", await initRes.text());
      return;
  }

  for (let i = 0; i < 50; i++) {
    const res = await fetch("http://127.0.0.1:3120/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "mcp-session-id": sessionId },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: i + 2,
        method: "tools/call",
        params: { name: "sqlite_database_stats", arguments: {} }
      })
    });
    if (res.ok) { process.stdout.write("."); } else { process.stdout.write("E"); }
    await new Promise(r => setTimeout(r, 100));
  }
  console.log("\nDone!");
}
run().catch(console.error);
