async function run() {
  const initRes = await fetch("http://127.0.0.1:3120/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1.0" } }
    })
  });
  console.log("Init status:", initRes.status);
  console.log("Init text:", await initRes.text());
  console.log("Init headers:", Object.fromEntries(initRes.headers.entries()));
}
run().catch(console.error);
