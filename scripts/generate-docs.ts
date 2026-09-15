import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { createNativeSqliteAdapter } from "../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { ALL_TOOL_GROUPS, TOOL_GROUPS } from "../src/filtering/tool-constants.js";
import type { ToolDefinition } from "../src/types/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, "..");
const testServerDir = resolve(projectRoot, "test-server");

const BT = "`";

async function generateDocs() {
  const adapter = createNativeSqliteAdapter();
  
  // Try to connect to an in-memory DB to successfully initialize tool lists
  await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
  
  const allTools = adapter.getToolDefinitions();
  
  // Separate tools
  const codemodeTools = allTools.filter(t => t.name === "sqlite_execute_code");
  const auditTools = allTools.filter(t => t.name.startsWith("sqlite_audit_") || t.name === "sqlite_server_config");
  const builtinTools = allTools.filter(t => ["server_info", "server_health", "list_adapters"].includes(t.name) || t.name === "sqlite_execute_code");
  
  // Filter out audit and built-in from main group tools if needed, but the ToolGroup array mapping is the primary logic
  
  let toolReferenceContent = `# Tool Reference\n\nComplete reference of all db-mcp tools organized by tool groups + codemode. Each group automatically includes Code Mode (${BT}sqlite_execute_code${BT}) for token-efficient operations.\n\n<!-- AUTO_GENERATED_COUNTS_START -->\n`;
  
  // Calculate counts based on native tools for simplicity, or we can just say "Native" count.
  const nativeCount = allTools.length;
  // Note: calculating exact WASM count requires WASM adapter, but we can approximate or just list total tools.
  const groupTools = allTools.filter(t => !auditTools.includes(t) && !["server_info", "server_health", "list_adapters", "sqlite_execute_code"].includes(t.name));
  
  toolReferenceContent += `## Tool Count Taxonomy\n\n| Scope | What it includes | Native |\n| --- | --- | --- |\n`;
  toolReferenceContent += `| **Group tools** | ${ALL_TOOL_GROUPS.length} adapter-registered groups | ${groupTools.length} |\n`;
  toolReferenceContent += `| **Audit tools** | Server-level audit & admin tools | ${auditTools.length} |\n`;
  toolReferenceContent += `| **Inventory** | Group + Audit | ${groupTools.length + auditTools.length} |\n`;
  toolReferenceContent += `| **Built-in** | server_info, health, adapters, execute_code | 4 |\n`;
  toolReferenceContent += `| **MCP total** | Inventory + Built-in | ${nativeCount} |\n\n<!-- AUTO_GENERATED_COUNTS_END -->\n\n`;
  toolReferenceContent += `> Use [Tool Filtering](#️-tool-filtering) to select the groups you need. See [Code Mode](#-recommended-code-mode-maximum-token-savings) for the ${BT}sqlite.*${BT} API that exposes every group tool through sandboxed JavaScript.\n\n---\n\n`;

  // Code mode
  toolReferenceContent += `## codemode (1 tool)\n\nSandboxed JavaScript execution that exposes all tool groups through the ${BT}sqlite.*${BT} API.\n\n`;
  toolReferenceContent += `| MCP Tool Name | Code Mode Name | Description |\n| :--- | :--- | :--- |\n`;
  toolReferenceContent += `| ${BT}sqlite_execute_code${BT} | _N/A_ | Execute JavaScript in a sandboxed environment with access to all SQLite tools via the ${BT}sqlite.*${BT} API. Enables complex multi-step operations in a single call with 70–90% token savings. |\n\n---\n\n`;

  // Groups
  for (const group of ALL_TOOL_GROUPS) {
    if (group === "codemode") continue;
    
    const groupToolNames = TOOL_GROUPS[group] || [];
    const actualGroupTools = allTools.filter(t => {
      // Find the MCP tool name by adding "sqlite_" prefix (for most tools)
      return groupToolNames.includes(t.name.replace("sqlite_", ""));
    });

    if (actualGroupTools.length === 0 && groupToolNames.length > 0) {
      // Handle cases where tool name doesn't exactly map with "sqlite_" prefix
      for (const name of groupToolNames) {
        const found = allTools.find(t => t.name === `sqlite_${name}` || t.name === name);
        if (found && !actualGroupTools.includes(found)) {
          actualGroupTools.push(found);
        }
      }
    }

    toolReferenceContent += `## ${group} (${actualGroupTools.length} tools + Code Mode)\n\n`;
    toolReferenceContent += `| MCP Tool Name | Code Mode Name | Description |\n| :--- | :--- | :--- |\n`;
    
    for (const t of actualGroupTools) {
      // Basic camel case generation for code mode name
      let withoutPrefix = t.name.replace("sqlite_", "");
      
      // Replicate the group prefix stripping logic from codemode/api.ts
      const KEEP_PREFIX_GROUPS = new Set(["audit"]);
      const GROUP_PREFIX_MAP: Record<string, string> = {};
      
      if (!KEEP_PREFIX_GROUPS.has(group)) {
        const groupPrefix = GROUP_PREFIX_MAP[group] ?? group + "_";
        if (withoutPrefix.startsWith(groupPrefix) && groupPrefix !== "") {
          withoutPrefix = withoutPrefix.substring(groupPrefix.length);
        }
      }
      
      const camelCase = withoutPrefix.replace(/_([a-z])/g, (g) => g[1].toUpperCase());
      const cmName = `${BT}sqlite.${group}.${camelCase}${BT}`;
      
      const desc = t.description?.replace(/\n/g, " ") || "";
      toolReferenceContent += `| ${BT}${t.name}${BT} | ${cmName} | ${desc} |\n`;
    }
    toolReferenceContent += `\n---\n\n`;
  }
  
  // Admin & Audit
  if (auditTools.length > 0) {
    toolReferenceContent += `## Server Management & Audit Tools\n\n> These tools manage server configuration and pre-mutation DDL snapshots. They are not exposed in Code Mode.\n\n`;
    toolReferenceContent += `| MCP Tool Name | Code Mode Name | Description |\n| :--- | :--- | :--- |\n`;
    for (const t of auditTools) {
      const desc = t.description?.replace(/\n/g, " ") || "";
      toolReferenceContent += `| ${BT}${t.name}${BT} | — | ${desc} |\n`;
    }
  }
  
  const refPath = resolve(testServerDir, "tool-reference.md");
  let existingRef = "";
  try {
    existingRef = readFileSync(refPath, "utf-8");
  } catch (e) {}

  // Update tool-reference.md safely
  if (existingRef.includes("<!-- AUTO_GENERATED_DOCS_START -->")) {
    const regex = /<!-- AUTO_GENERATED_DOCS_START -->[\s\S]*<!-- AUTO_GENERATED_DOCS_END -->/;
    const updated = existingRef.replace(regex, `<!-- AUTO_GENERATED_DOCS_START -->\n${toolReferenceContent}\n<!-- AUTO_GENERATED_DOCS_END -->`);
    writeFileSync(refPath, updated);
  } else {
    // If no markers, prepend markers
    writeFileSync(refPath, `<!-- AUTO_GENERATED_DOCS_START -->\n${toolReferenceContent}\n<!-- AUTO_GENERATED_DOCS_END -->\n\n${existingRef}`);
  }
  
  // Update code-map.md tool counts
  const codeMapPath = resolve(testServerDir, "code-map.md");
  let existingCodeMap = readFileSync(codeMapPath, "utf-8");
  if (existingCodeMap.includes("<!-- AUTO_GENERATED_COUNTS_START -->")) {
    const regex = /<!-- AUTO_GENERATED_COUNTS_START -->[\s\S]*<!-- AUTO_GENERATED_COUNTS_END -->/;
    
    let taxonomy = `<!-- AUTO_GENERATED_COUNTS_START -->\n`;
    taxonomy += `| Scope | What it includes | Native |\n| --- | --- | --- |\n`;
    taxonomy += `| **Group tools** | ${ALL_TOOL_GROUPS.length} adapter-registered groups | ${groupTools.length} |\n`;
    taxonomy += `| **Audit tools** | Server-level audit & admin tools | ${auditTools.length} |\n`;
    taxonomy += `| **Inventory** | Group + Audit | ${groupTools.length + auditTools.length} |\n`;
    taxonomy += `| **Built-in** | server_info, health, adapters, execute_code | 4 |\n`;
    taxonomy += `| **MCP total** | Inventory + Built-in | ${nativeCount} |\n`;
    taxonomy += `<!-- AUTO_GENERATED_COUNTS_END -->`;
    
    existingCodeMap = existingCodeMap.replace(regex, taxonomy);
    writeFileSync(codeMapPath, existingCodeMap);
  }

  // Update README.md
  const readmePath = resolve(projectRoot, "README.md");
  try {
    let existingReadme = readFileSync(readmePath, "utf-8");
    if (existingReadme.includes("Expected tool count:")) {
      const regex = /Expected tool count: [^\n]*/;
      existingReadme = existingReadme.replace(regex, `Expected tool count: ${nativeCount} Native MCP total. See [Tool Count Taxonomy](tool-reference.md#tool-count-taxonomy) for scope definitions.`);
      writeFileSync(readmePath, existingReadme);
    }
  } catch (e) {}

  console.log(`✅ Generated docs for ${nativeCount} tools.`);
  
  await adapter.disconnect();
}

generateDocs().catch(console.error);
