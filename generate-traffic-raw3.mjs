async function run() {
  const initRes = await fetch("http://127.0.0.1:3120/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Accept": "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1.0" } } })
  });
  
  const sessionId = initRes.headers.get("mcp-session-id");
  console.log("Got Session ID:", sessionId);

  const res = await fetch("http://127.0.0.1:3120/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", "mcp-session-id": sessionId },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "sqlite_database_stats", arguments: {} } })
  });
  console.log("Tool status:", res.status);
  console.log("Tool response:", await res.text());
}
run().catch(console.error);
