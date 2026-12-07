import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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
import type { ToolDefinition } from "../src/types/index.js";
import { getErrnoCode } from "../src/utils/type-guards.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, "..");
const testServerDir = resolve(projectRoot, "test-server");

const BT = "`";

interface DocToolMetadata {
  nativeTools: ToolDefinition[];
  wasmTools: ToolDefinition[];
  auditTools: Array<{ name: string; description: string }>;
  builtinCount: number;
  domainGroupCount: number;
  nativeGroupTools: ToolDefinition[];
  wasmGroupTools: ToolDefinition[];
  wasmWindowToolNames: Set<string>;
  nativeTotal: number;
  wasmTotal: number;
}

function collectRegisteredServerTools(
  nativeAdapter: DatabaseAdapter,
): Array<{ name: string; description: string }> {
  const serverRegistered: Array<{ name: string; description: string }> = [];
  const recorder = {
    registerTool(name: string, config: { description?: string }): void {
      serverRegistered.push({ name, description: config.description ?? "" });
    },
    registerResource(): void {},
  } as unknown as McpServer;

  const adaptersMap = new Map<string, DatabaseAdapter>([["sqlite", nativeAdapter]]);
  try {
    registerBuiltInTools(
      recorder,
      adaptersMap,
      { name: "db-mcp", version: "0.0.0", transport: "stdio", databases: [] },
      parseToolFilter(""),
    );
    registerAdminTools(recorder);
    registerAuditBackupTools(recorder, {} as BackupManager, adaptersMap);
    registerAuditSearchTool(recorder, {} as AuditLogger);
  } finally {
    clearToolScopes();
  }
  return serverRegistered;
}

function buildDocToolMetadata(
  nativeTools: ToolDefinition[],
  wasmTools: ToolDefinition[],
  serverRegistered: Array<{ name: string; description: string }>,
): DocToolMetadata {
  const auditTools = serverRegistered.filter((t) => t.name.startsWith("sqlite_"));
  const serverBuiltinCount = serverRegistered.filter((t) => !t.name.startsWith("sqlite_")).length;
  const codemodeTools = nativeTools.filter((t) => t.name === "sqlite_execute_code");
  const builtinCount = serverBuiltinCount + codemodeTools.length;

  const canonicalGroupToolNames = new Set(
    Object.entries(TOOL_GROUPS)
      .filter(([group]) => group !== "codemode")
      .flatMap(([, names]) => names.map((name) => `sqlite_${name}`)),
  );
  const wasmWindowToolNames = new Set(WASM_WINDOW_TOOLS.map((name) => `sqlite_${name}`));
  const nativeGroupTools = nativeTools.filter((t) => canonicalGroupToolNames.has(t.name));
  const wasmGroupTools = wasmTools.filter(
    (t) => canonicalGroupToolNames.has(t.name) || wasmWindowToolNames.has(t.name),
  );
  const domainGroupCount = ALL_TOOL_GROUPS.filter((g) => g !== "codemode").length;
  const nativeInventory = nativeGroupTools.length + auditTools.length;
  const wasmInventory = wasmGroupTools.length + auditTools.length;

  return {
    nativeTools,
    wasmTools,
    auditTools,
    builtinCount,
    domainGroupCount,
    nativeGroupTools,
    wasmGroupTools,
    wasmWindowToolNames,
    nativeTotal: nativeInventory + builtinCount,
    wasmTotal: wasmInventory + builtinCount,
  };
}

function buildTaxonomyBlock(meta: DocToolMetadata): string {
  const nativeInventory = meta.nativeGroupTools.length + meta.auditTools.length;
  const wasmInventory = meta.wasmGroupTools.length + meta.auditTools.length;
  return [
    "<!-- AUTO_GENERATED_COUNTS_START -->",
    "## Tool Count Taxonomy",
    "",
    "| Scope | What it includes | Native | WASM |",
    "| --- | --- | --- | --- |",
    `| **Group tools** | ${meta.domainGroupCount} domain groups (excluding Code Mode) | ${meta.nativeGroupTools.length} | ${meta.wasmGroupTools.length} |`,
    `| **Audit tools** | Server-level audit & admin tools | ${meta.auditTools.length} | ${meta.auditTools.length} |`,
    `| **Inventory** | Group + Audit | ${nativeInventory} | ${wasmInventory} |`,
    `| **Built-in** | server_info, server_health, list_adapters, sqlite_execute_code | ${meta.builtinCount} | ${meta.builtinCount} |`,
    `| **MCP total** | Inventory + Built-in | ${meta.nativeTotal} | ${meta.wasmTotal} |`,
    "",
    "<!-- AUTO_GENERATED_COUNTS_END -->",
  ].join("\n");
}

function renderGroupSection(
  group: (typeof ALL_TOOL_GROUPS)[number],
  meta: DocToolMetadata,
  wasmToolNames: ReadonlySet<string>,
): string {
  const groupToolNames = TOOL_GROUPS[group] ?? [];
  const actualGroupTools: ToolDefinition[] = [];
  for (const name of groupToolNames) {
    const found = meta.nativeTools.find(
      (t) => t.name === `sqlite_${name}` || t.name === name,
    );
    if (found) actualGroupTools.push(found);
  }
  const wasmGroupToolsForSection = meta.wasmGroupTools.filter((t) =>
    group === "stats"
      ? actualGroupTools.some((nt) => nt.name === t.name) || meta.wasmWindowToolNames.has(t.name)
      : actualGroupTools.some((nt) => nt.name === t.name),
  );
  const countSummary =
    actualGroupTools.length === wasmGroupToolsForSection.length
      ? `${actualGroupTools.length} tools + Code Mode`
      : `${actualGroupTools.length} Native / ${wasmGroupToolsForSection.length} WASM tools + Code Mode`;

  let out = `## ${group} (${countSummary})\n\n| MCP Tool Name | Code Mode Name | Description |\n| :--- | :--- | :--- |\n`;
  for (const t of actualGroupTools) {
    const cmName = `${BT}sqlite.${group}.${toolNameToMethodName(t.name, group)}${BT}`;
    let desc = (t.description ?? "").replace(/\n/g, " ").replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
    if (!wasmToolNames.has(t.name) && group !== "stats") desc += " _(Native only)_";
    out += `| ${BT}${t.name}${BT} | ${cmName} | ${desc} |\n`;
  }
  if (group === "stats") {
    out += `\n> **WASM (` + `${BT}--sqlite${BT}` + `):** In the WASM backend, the 6 SQL ${BT}sqlite_window_*${BT} tools are mapped to ${BT}WASM_WINDOW_TOOLS${BT}: `;
    out += WASM_WINDOW_TOOLS.map((n) => `${BT}sqlite_${n}${BT}`).join(", ");
    out += ` (same ${BT}sqlite.stats.window*${BT} Code Mode signatures).\n`;
  }
  return `${out}\n---\n\n`;
}

function renderToolReferenceMarkdown(meta: DocToolMetadata, taxonomyBlock: string): string {
  let content = `# Tool Reference\n\nComplete reference of all db-mcp tools organized by ${meta.domainGroupCount} domain groups + Code Mode (${meta.nativeTotal} Native / ${meta.wasmTotal} WASM total). Each group automatically includes Code Mode (${BT}sqlite_execute_code${BT}) unless explicitly excluded.\n\n${taxonomyBlock}\n\n`;
  content += `> Use Tool Filtering to select the groups you need. See Code Mode for the ${BT}sqlite.*${BT} API that exposes every group tool through sandboxed JavaScript.\n\n---\n\n`;
  content += `## codemode (1 tool)\n\nSandboxed JavaScript execution that exposes all enabled domain tool groups through the ${BT}sqlite.*${BT} API.\n\n`;
  content += `| MCP Tool Name | Code Mode Name | Description |\n| :--- | :--- | :--- |\n`;
  content += `| ${BT}sqlite_execute_code${BT} | _N/A_ | Execute JavaScript in a sandboxed environment with access to all SQLite tools via the ${BT}sqlite.*${BT} API. Enables complex multi-step operations in a single call with 70–90% token savings. |\n\n---\n\n`;

  const wasmToolNames = new Set(meta.wasmTools.map((t) => t.name));
  for (const group of ALL_TOOL_GROUPS) {
    if (group !== "codemode") {
      content += renderGroupSection(group, meta, wasmToolNames);
    }
  }
  if (meta.auditTools.length > 0) {
    content += `## Server Management & Audit Tools (${meta.auditTools.length} tools)\n\n> These tools manage runtime configuration and pre-mutation DDL snapshots. They are not exposed in Code Mode.\n\n`;
    content += `| MCP Tool Name | Code Mode Name | Description |\n| :--- | :--- | :--- |\n`;
    for (const t of meta.auditTools) {
      content += `| ${BT}${t.name}${BT} | — | ${t.description.replace(/\n/g, " ").replace(/\\/g, "\\\\").replace(/\|/g, "\\|")} |\n`;
    }
  }
  return content;
}

function writeGeneratedDocFile(refPath: string, toolReferenceContent: string): void {
  let existingRef = "";
  try {
    existingRef = readFileSync(refPath, "utf-8");
  } catch (err: unknown) {
    if (getErrnoCode(err) !== "ENOENT") {
      throw err;
    }
  }
  if (existingRef.includes("<!-- AUTO_GENERATED_DOCS_START -->")) {
    const startIdx = existingRef.indexOf("<!-- AUTO_GENERATED_DOCS_START -->");
    const endIdx = existingRef.indexOf("<!-- AUTO_GENERATED_DOCS_END -->");
    if (endIdx === -1 || startIdx >= endIdx) {
      throw new Error(`Missing or inverted <!-- AUTO_GENERATED_DOCS_END --> marker in ${refPath}`);
    }
    const updated = existingRef.replace(
      /<!-- AUTO_GENERATED_DOCS_START -->[\s\S]*?<!-- AUTO_GENERATED_DOCS_END -->/,
      () => `<!-- AUTO_GENERATED_DOCS_START -->\n${toolReferenceContent}\n<!-- AUTO_GENERATED_DOCS_END -->`,
    );
    writeFileSync(refPath, updated);
    return;
  }
  writeFileSync(
    refPath,
    `<!-- AUTO_GENERATED_DOCS_START -->\n${toolReferenceContent}\n<!-- AUTO_GENERATED_DOCS_END -->\n\n${existingRef}`,
  );
}

function updateCodeMapCounts(codeMapPath: string, taxonomyBlock: string): void {
  const existingCodeMap = readFileSync(codeMapPath, "utf-8");
  const countsStartIdx = existingCodeMap.indexOf("<!-- AUTO_GENERATED_COUNTS_START -->");
  const countsEndIdx = existingCodeMap.indexOf("<!-- AUTO_GENERATED_COUNTS_END -->");
  if (countsStartIdx === -1 || countsEndIdx === -1 || countsStartIdx >= countsEndIdx) {
    throw new Error(
      `Missing or inverted <!-- AUTO_GENERATED_COUNTS_START --> / <!-- AUTO_GENERATED_COUNTS_END --> markers in ${codeMapPath}`,
    );
  }
  const updated = existingCodeMap.replace(
    /<!-- AUTO_GENERATED_COUNTS_START -->[\s\S]*?<!-- AUTO_GENERATED_COUNTS_END -->/,
    () => taxonomyBlock,
  );
  writeFileSync(codeMapPath, updated);
}

export async function generateDocs(): Promise<void> {
  const nativeAdapter = createNativeSqliteAdapter();
  const wasmAdapter = createSqliteAdapter();
  let nativeConnected = false;
  let wasmConnected = false;

  try {
    await nativeAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    nativeConnected = true;
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    wasmConnected = true;

    const serverRegistered = collectRegisteredServerTools(nativeAdapter);
    const meta = buildDocToolMetadata(
      nativeAdapter.getToolDefinitions(),
      wasmAdapter.getToolDefinitions(),
      serverRegistered,
    );
    const taxonomyBlock = buildTaxonomyBlock(meta);
    const toolReferenceContent = renderToolReferenceMarkdown(meta, taxonomyBlock);

    writeGeneratedDocFile(resolve(testServerDir, "tool-reference.md"), toolReferenceContent);
    updateCodeMapCounts(resolve(testServerDir, "code-map.md"), taxonomyBlock);

    console.log(`✅ Generated docs for ${meta.nativeTotal} Native / ${meta.wasmTotal} WASM tools.`);
  } finally {
    await Promise.allSettled([
      nativeConnected ? nativeAdapter.disconnect() : Promise.resolve(),
      wasmConnected ? wasmAdapter.disconnect() : Promise.resolve(),
    ]);
  }
}

const invokedPath = process.argv[1];
if (
  invokedPath !== undefined &&
  (process.platform === "win32"
    ? pathToFileURL(resolve(invokedPath)).href.toLowerCase() ===
      import.meta.url.toLowerCase()
    : pathToFileURL(resolve(invokedPath)).href === import.meta.url)
) {
  generateDocs().catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
