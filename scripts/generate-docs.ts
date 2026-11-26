import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { createNativeSqliteAdapter } from "../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { createSqliteAdapter } from "../src/adapters/sqlite/sqlite-adapter.js";
import { toolNameToMethodName } from "../src/codemode/api.js";
import {
  ALL_TOOL_GROUPS,
  TOOL_GROUPS,
  WASM_WINDOW_TOOLS,
} from "../src/filtering/tool-constants.js";
import { parseToolFilter } from "../src/filtering/tool-filter.js";
import { registerBuiltInTools } from "../src/server/registration/built-in-tools.js";
import { registerAdminTools } from "../src/server/registration/admin-tools.js";
import {
  registerAuditBackupTools,
  registerAuditSearchTool,
} from "../src/server/registration/audit-tools/index.js";
import { clearToolScopes } from "../src/auth/scopes/enforcement.js";
import type { AuditLogger } from "../src/audit/logger.js";
import type { BackupManager } from "../src/audit/backup-manager.js";
import type { DatabaseAdapter } from "../src/adapters/database-adapter.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, "..");
const testServerDir = resolve(projectRoot, "test-server");

const BT = "`";

async function generateDocs(): Promise<void> {
  const nativeAdapter = createNativeSqliteAdapter();
  const wasmAdapter = createSqliteAdapter();
  let nativeConnected = false;
  let wasmConnected = false;

  try {
    await nativeAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    nativeConnected = true;
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    wasmConnected = true;

    const nativeTools = nativeAdapter.getToolDefinitions();
    const wasmTools = wasmAdapter.getToolDefinitions();

    const serverRegistered: Array<{ name: string; description: string }> = [];
    const recorder = {
      registerTool(name: string, config: { description?: string }): void {
        serverRegistered.push({
          name,
          description: config.description ?? "",
        });
      },
      registerResource(): void {},
    } as unknown as McpServer;

    const adaptersMap = new Map<string, DatabaseAdapter>([
      ["sqlite", nativeAdapter],
    ]);
    try {
      registerBuiltInTools(
        recorder,
        adaptersMap,
        {
          name: "db-mcp",
          version: "0.0.0",
          transport: "stdio",
          databases: [],
        },
        parseToolFilter(""),
      );
      registerAdminTools(recorder);
      registerAuditBackupTools(recorder, {} as BackupManager, adaptersMap);
      registerAuditSearchTool(recorder, {} as AuditLogger);
    } finally {
      clearToolScopes();
    }

    const auditTools = serverRegistered.filter((t) =>
      t.name.startsWith("sqlite_"),
    );
    const serverBuiltinCount = serverRegistered.filter(
      (t) => !t.name.startsWith("sqlite_"),
    ).length;
    const codemodeTools = nativeTools.filter(
      (t) => t.name === "sqlite_execute_code",
    );
    const builtinCount = serverBuiltinCount + codemodeTools.length;

    const canonicalGroupToolNames = new Set(
      Object.entries(TOOL_GROUPS)
        .filter(([group]) => group !== "codemode")
        .flatMap(([, names]) => names.map((name) => `sqlite_${name}`)),
    );
    const wasmWindowToolNames = new Set(
      WASM_WINDOW_TOOLS.map((name) => `sqlite_${name}`),
    );
    const nativeGroupTools = nativeTools.filter((t) =>
      canonicalGroupToolNames.has(t.name),
    );
    const wasmGroupTools = wasmTools.filter(
      (t) =>
        canonicalGroupToolNames.has(t.name) || wasmWindowToolNames.has(t.name),
    );
    const domainGroupCount = ALL_TOOL_GROUPS.filter(
      (g) => g !== "codemode",
    ).length;

    const nativeInventory = nativeGroupTools.length + auditTools.length;
    const wasmInventory = wasmGroupTools.length + auditTools.length;
    const nativeTotal = nativeInventory + builtinCount;
    const wasmTotal = wasmInventory + builtinCount;

    const taxonomyBlock = [
      "<!-- AUTO_GENERATED_COUNTS_START -->",
      "## Tool Count Taxonomy",
      "",
      "| Scope | What it includes | Native | WASM |",
      "| --- | --- | --- | --- |",
      `| **Group tools** | ${domainGroupCount} domain groups (excluding Code Mode) | ${nativeGroupTools.length} | ${wasmGroupTools.length} |`,
      `| **Audit tools** | Server-level audit & admin tools | ${auditTools.length} | ${auditTools.length} |`,
      `| **Inventory** | Group + Audit | ${nativeInventory} | ${wasmInventory} |`,
      `| **Built-in** | server_info, server_health, list_adapters, sqlite_execute_code | ${builtinCount} | ${builtinCount} |`,
      `| **MCP total** | Inventory + Built-in | ${nativeTotal} | ${wasmTotal} |`,
      "",
      "<!-- AUTO_GENERATED_COUNTS_END -->",
    ].join("\n");

    let toolReferenceContent = `# Tool Reference\n\nComplete reference of all db-mcp tools organized by ${domainGroupCount} domain groups + Code Mode (${nativeTotal} Native / ${wasmTotal} WASM total). Each group automatically includes Code Mode (${BT}sqlite_execute_code${BT}) unless explicitly excluded.\n\n${taxonomyBlock}\n\n`;
    toolReferenceContent += `> Use Tool Filtering to select the groups you need. See Code Mode for the ${BT}sqlite.*${BT} API that exposes every group tool through sandboxed JavaScript.\n\n---\n\n`;

    toolReferenceContent += `## codemode (1 tool)\n\nSandboxed JavaScript execution that exposes all enabled domain tool groups through the ${BT}sqlite.*${BT} API.\n\n`;
    toolReferenceContent += `| MCP Tool Name | Code Mode Name | Description |\n| :--- | :--- | :--- |\n`;
    toolReferenceContent += `| ${BT}sqlite_execute_code${BT} | _N/A_ | Execute JavaScript in a sandboxed environment with access to all SQLite tools via the ${BT}sqlite.*${BT} API. Enables complex multi-step operations in a single call with 70–90% token savings. |\n\n---\n\n`;

    const wasmToolNames = new Set(wasmTools.map((t) => t.name));

    for (const group of ALL_TOOL_GROUPS) {
      if (group === "codemode") continue;

      const groupToolNames = TOOL_GROUPS[group] ?? [];
      const actualGroupTools = [];
      for (const name of groupToolNames) {
        const found = nativeTools.find(
          (t) => t.name === `sqlite_${name}` || t.name === name,
        );
        if (found) {
          actualGroupTools.push(found);
        }
      }

      const wasmGroupToolsForSection = wasmGroupTools.filter((t) =>
        group === "stats"
          ? actualGroupTools.some((nt) => nt.name === t.name) || wasmWindowToolNames.has(t.name)
          : actualGroupTools.some((nt) => nt.name === t.name),
      );
      const countSummary =
        actualGroupTools.length === wasmGroupToolsForSection.length
          ? `${actualGroupTools.length} tools + Code Mode`
          : `${actualGroupTools.length} Native / ${wasmGroupToolsForSection.length} WASM tools + Code Mode`;

      toolReferenceContent += `## ${group} (${countSummary})\n\n`;
      toolReferenceContent += `| MCP Tool Name | Code Mode Name | Description |\n| :--- | :--- | :--- |\n`;

      for (const t of actualGroupTools) {
        const methodName = toolNameToMethodName(t.name, group);
        const cmName = `${BT}sqlite.${group}.${methodName}${BT}`;
        let desc = (t.description ?? "").replace(/\n/g, " ").replace(/\|/g, "\\|");
        if (!wasmToolNames.has(t.name) && group !== "stats") {
          desc += " _(Native only)_";
        }
        toolReferenceContent += `| ${BT}${t.name}${BT} | ${cmName} | ${desc} |\n`;
      }
      if (group === "stats") {
        toolReferenceContent += `\n> **WASM (` + `${BT}--sqlite${BT}` + `):** In the WASM backend, the 6 SQL ${BT}sqlite_window_*${BT} tools are replaced by JS-emulated ${BT}WASM_WINDOW_TOOLS${BT}: `;
        toolReferenceContent += WASM_WINDOW_TOOLS.map((n) => `${BT}sqlite_${n}${BT}`).join(", ");
        toolReferenceContent += ` (same ${BT}sqlite.stats.window*${BT} Code Mode signatures).\n`;
      }
      toolReferenceContent += `\n---\n\n`;
    }

    if (auditTools.length > 0) {
      toolReferenceContent += `## Server Management & Audit Tools (${auditTools.length} tools)\n\n> These tools manage runtime configuration and pre-mutation DDL snapshots. They are not exposed in Code Mode.\n\n`;
      toolReferenceContent += `| MCP Tool Name | Code Mode Name | Description |\n| :--- | :--- | :--- |\n`;
      for (const t of auditTools) {
        const desc = t.description.replace(/\n/g, " ").replace(/\|/g, "\\|");
        toolReferenceContent += `| ${BT}${t.name}${BT} | — | ${desc} |\n`;
      }
    }

    const refPath = resolve(testServerDir, "tool-reference.md");
    let existingRef = "";
    try {
      existingRef = readFileSync(refPath, "utf-8");
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
      existingRef = "";
    }

    if (existingRef.includes("<!-- AUTO_GENERATED_DOCS_START -->")) {
      const startIdx = existingRef.indexOf("<!-- AUTO_GENERATED_DOCS_START -->");
      const endIdx = existingRef.indexOf("<!-- AUTO_GENERATED_DOCS_END -->");
      if (endIdx === -1 || startIdx >= endIdx) {
        throw new Error(
          `Missing or inverted <!-- AUTO_GENERATED_DOCS_END --> marker in ${refPath}`,
        );
      }
      const regex =
        /<!-- AUTO_GENERATED_DOCS_START -->[\s\S]*?<!-- AUTO_GENERATED_DOCS_END -->/;
      const updated = existingRef.replace(
        regex,
        () =>
          `<!-- AUTO_GENERATED_DOCS_START -->\n${toolReferenceContent}\n<!-- AUTO_GENERATED_DOCS_END -->`,
      );
      writeFileSync(refPath, updated);
    } else {
      writeFileSync(
        refPath,
        `<!-- AUTO_GENERATED_DOCS_START -->\n${toolReferenceContent}\n<!-- AUTO_GENERATED_DOCS_END -->\n\n${existingRef}`,
      );
    }

    const codeMapPath = resolve(testServerDir, "code-map.md");
    let existingCodeMap = readFileSync(codeMapPath, "utf-8");
    const countsStartIdx = existingCodeMap.indexOf("<!-- AUTO_GENERATED_COUNTS_START -->");
    const countsEndIdx = existingCodeMap.indexOf("<!-- AUTO_GENERATED_COUNTS_END -->");
    if (countsStartIdx === -1 || countsEndIdx === -1 || countsStartIdx >= countsEndIdx) {
      throw new Error(
        `Missing or inverted <!-- AUTO_GENERATED_COUNTS_START --> / <!-- AUTO_GENERATED_COUNTS_END --> markers in ${codeMapPath}`,
      );
    }
    const regex =
      /<!-- AUTO_GENERATED_COUNTS_START -->[\s\S]*?<!-- AUTO_GENERATED_COUNTS_END -->/;
    existingCodeMap = existingCodeMap.replace(regex, () => taxonomyBlock);
    writeFileSync(codeMapPath, existingCodeMap);

    console.log(
      `✅ Generated docs for ${nativeTotal} Native / ${wasmTotal} WASM tools.`,
    );
  } finally {
    await Promise.allSettled([
      nativeConnected ? nativeAdapter.disconnect() : Promise.resolve(),
      wasmConnected ? wasmAdapter.disconnect() : Promise.resolve(),
    ]);
  }
}

generateDocs().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
