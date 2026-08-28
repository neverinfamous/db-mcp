const fs = require('fs'); 
const path = 'C:/Users/chris/.gemini/config/mcp_config.json'; 
const cfg = JSON.parse(fs.readFileSync(path)); 
cfg.mcpServers['db-mcp'].args = cfg.mcpServers['db-mcp'].args.map(a => a.replace('test.db', 'test-encrypted.db')); 
cfg.mcpServers['db-mcp'].env.DB_ENCRYPTION_KEY = "x'AB00A8AC3198733F36C7926302C4DB18BF02D29FDECE3E939D63D9716099383E'"; 
fs.writeFileSync(path, JSON.stringify(cfg, null, 2)); 
console.log('Reverted');
