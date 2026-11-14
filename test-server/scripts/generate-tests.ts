import fs from 'fs';
import path from 'path';
import { TOOL_GROUPS } from '../../src/filtering/tool-constants.ts';
import { TEST_FILES } from './test-manifest.ts';
import { DirectoryConfig, TestDirectory } from './lib/types.ts';
import { toCodeModeName } from './lib/namespace-transform.ts';
import { renderTestPrompt } from './lib/render-template.ts';

const TEST_DIR = path.resolve('./test-server');

const DIRECTORY_CONFIGS: Record<TestDirectory, DirectoryConfig> = {
  "test-advanced": {
    titleType: "Advanced Stress Testing",
    executionMode: "Execute ALL tests below using ONLY code mode (`sqlite_execute_code`) with strict schema adherence (no usability fuzzing). These are second-pass stress tests — basic checklists must pass first. Do not skip tests. Return an aggregated `failures` array.",
    coverageMatrixHeaders: ["Tool", "Code Mode (Happy Path)", "Code Mode (Domain Error/Zod Error)"],
    commitScope: "advanced",
    useCodeModeNamespace: true,
  },
  "test-usability": {
    titleType: "Usability & Hallucination Test",
    executionMode: "Organically test the tool group using ONLY code mode (`sqlite_execute_code`), intentionally fuzzing the inputs to discover agent hallucinations, and permanently hardening the codebase against them.",
    coverageMatrixHeaders: ["Tool", "Fuzz Call", "Hallucination Found", "Fix Applied"],
    commitScope: "usability",
    useCodeModeNamespace: true,
  },
  "test-tool-groups": {
    titleType: "Tool Group Audit",
    executionMode: "Systematically test each tool in the group using direct MCP tool calls with strict schema adherence (no usability fuzzing) for boundary conditions, edge cases, and proper domain error throwing.",
    coverageMatrixHeaders: ["Tool", "Happy Path", "Edge Case", "Domain Error/Zod Error"],
    commitScope: "tool-groups",
    useCodeModeNamespace: false,
  },
  "test-codemode": {
    titleType: "Code Mode Integration Test",
    executionMode: "Test Code Mode sandbox isolation, complex logic execution, and return type fidelity.",
    coverageMatrixHeaders: ["Test Case", "Sandbox Secure", "Logic Verified"],
    commitScope: "codemode",
    useCodeModeNamespace: false,
  },
  "test-usability-direct": {
    titleType: "Direct Usability & Hallucination Test",
    executionMode: "Organically test the tool group using ONLY direct MCP tool calls, intentionally fuzzing the inputs to discover agent hallucinations, and permanently hardening the codebase against them.",
    coverageMatrixHeaders: ["Tool", "Fuzz Call", "Hallucination Found", "Fix Applied"],
    commitScope: "usability",
    useCodeModeNamespace: false,
  }
};

function validateSSoT() {
  const allValidTools = new Set(Object.values(TOOL_GROUPS).flat());
  
  for (const entry of TEST_FILES) {
    for (const tool of entry.tools) {
      const stripped = tool.replace(/^sqlite_/, '');
      if (!allValidTools.has(stripped) && tool !== 'sqlite_execute_code') {
        throw new Error(`SSoT Validation Failed: Tool '${tool}' in file '${entry.filename}' does not exist in TOOL_GROUPS.`);
      }
    }
  }
}



function generateFiles() {
  for (const entry of TEST_FILES) {
    const dirConfig = DIRECTORY_CONFIGS[entry.directory];

    
    // Tools list
    const toolNames = dirConfig.useCodeModeNamespace
      ? entry.tools.map(t => toCodeModeName(t, entry.group))
      : entry.tools;
    
    // Schema Ref
    let schemaRef = `> See \`code-map.md\` in the \`test-server/\` directory for the complete test database schema, and \`tool-reference.md\` for the tool inventory. For strict tool input schemas, rely on the native MCP tool definitions or read \`src/adapters/sqlite/schemas/\`.`;
    
    // Test Content & Tasks
    let testContent = "";
    if (entry.contentPartial) {
      const partialPath = path.join(TEST_DIR, 'scripts', 'content', entry.contentPartial);
      if (fs.existsSync(partialPath)) {
        testContent = fs.readFileSync(partialPath, 'utf-8').trim();
      } else {
        throw new Error(`Missing content partial: ${partialPath}`);
      }
    } else {
      testContent = ``;
    }

    // Add tasks
    const tasks = toolNames.map(t => `- [ ] Ensure full coverage for ${t}`).join('\n');
    if (testContent) {
        testContent += `\n\n## Tasks\n\n${tasks}\n`;
    } else {
        testContent = `## Tasks\n\n${tasks}\n`;
    }

    // Explicit Tools List
    let explicitToolsList = "";
    if (toolNames.length > 0) {
      explicitToolsList = `### Explicit Tool Coverage Requirements\n\n**CRITICAL**: You MUST rigorously test every single tool listed below in this test pass. Ensure that realistic data scenarios, edge cases, and all error paths are validated for each tool:\n\n` + toolNames.map(t => `- \`${t}\``).join("\n") + "\n";
    }

    // Execution Mode
    let executionMode = dirConfig.executionMode;
    let coverageMatrixHeaders = dirConfig.coverageMatrixHeaders;
    
    if (entry.executionModeOverride === 'sessions') {
      executionMode = "Execute the tool checklist using pure terminal HTTP endpoints (`curl` or `Invoke-RestMethod`). Do NOT use `sqlite_execute_code`. Ensure the session ID works for multiple requests.";
      coverageMatrixHeaders = ["Tool", "HTTP Endpoint (Happy Path)", "HTTP Endpoint (Error)"];
    }

    // Coverage Matrix
    const emptyCols = Array(coverageMatrixHeaders.length - 1).fill("   ").join("|");
    const divider = "|" + Array(coverageMatrixHeaders.length).fill("---").join("|") + "|";
    const headerRow = "| " + coverageMatrixHeaders.join(" | ") + " |";
    const rows = toolNames.map(t => `| \`${t}\` |${emptyCols}|`);
    
    let coverageMatrix = "";
    if (toolNames.length > 0) {
      coverageMatrix = headerRow + "\n" + divider + "\n" + rows.join("\n");
    } else {
      coverageMatrix = headerRow + "\n" + divider;
    }

    // Render
    const rendered = renderTestPrompt({
      titleType: dirConfig.titleType,
      groupName: entry.group,
      executionMode,
      schemaRef,
      coverageMatrix,
      explicitToolsList,
      testContent,
      commitScope: dirConfig.commitScope,
    });

    const outPath = path.join(TEST_DIR, entry.directory, entry.filename);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, rendered);
  }
}
function buildTransportRule(
  isDirectExecution: boolean,
  isFuzzSuite: boolean,
): string {
  if (isDirectExecution && !isFuzzSuite) {
    return '1. **Direct MCP Tool Testing (Deterministic):** Test tools using direct MCP tool calls (`call_mcp_tool` on `db-mcp`). DO NOT use `sqlite_execute_code` or `run_command` scripts as a substitute for direct MCP tools. Strictly adhere to documented tool schemas — NO usability fuzzing or undocumented parameter/type coercions.';
  }
  if (isDirectExecution && isFuzzSuite) {
    return '1. **Direct MCP Tool Testing (Usability Fuzzing):** Test tools using direct MCP tool calls (`call_mcp_tool` on `db-mcp`). DO NOT use `sqlite_execute_code` or `run_command` scripts as a substitute for direct MCP tools. Intentionally fuzz JSON payloads (parameter aliases, type coercions, wrapper objects, and qualified/dotted identifiers) to uncover agent hallucinations and harden schemas/handlers.';
  }
  if (!isDirectExecution && !isFuzzSuite) {
    return '1. **Code Mode Testing (Deterministic):** Test tools using ONLY Code Mode (`call_mcp_tool` -> `sqlite_execute_code` on `db-mcp`). DO NOT call individual `sqlite_*` MCP tools directly or use `run_command` scripts as a substitute for MCP tools. Strictly adhere to documented Code Mode signatures and tool schemas — NO usability fuzzing.';
  }
  return '1. **Code Mode Testing (Usability Fuzzing):** Test tools using ONLY Code Mode (`call_mcp_tool` -> `sqlite_execute_code` on `db-mcp`). DO NOT call individual `sqlite_*` MCP tools directly or use `run_command` scripts as a substitute for MCP tools. Intentionally fuzz Code Mode calls (positional argument permutations, parameter aliases, type coercions, iterable/boxed wrappers, and qualified/dotted identifiers) to uncover agent hallucinations and harden normalization/schemas/handlers.';
}

function renderCoordinatorContent(
  directory: TestDirectory,
  groups: Map<string, string[]>,
): string {
  const dirConfig = DIRECTORY_CONFIGS[directory];
  const { titleType, commitScope } = dirConfig;
  const sortedGroups = Array.from(groups.keys()).sort();
  const totalFiles = sortedGroups.reduce(
    (sum, group) => sum + (groups.get(group)?.length ?? 0),
    0,
  );
  const isDirectExecution =
    directory === 'test-tool-groups' || directory === 'test-usability-direct';
  const isFuzzSuite =
    directory === 'test-usability' || directory === 'test-usability-direct';

  const phaseBoundaryRule = isDirectExecution
    ? '3. **Phase-Boundary MCP Server Refresh Rule:** Because only one tool group can be enabled at a time in `mcp_config.json` (`--tool-filter`) for direct MCP tool testing and agents CANNOT restart or refresh MCP servers in Antigravity, you **MUST STOP at the end of each phase (`## Phase: <group>`)**, report the phase summary and cumulative running tally (`X Prompt Fixes / Y Code Fixes`), and ask the user to enable the next tool group in `mcp_config.json` and manually click **Refresh** in the Antigravity UI before starting the next phase. Do NOT stop to refresh mid-phase unless strictly unavoidable.'
    : '3. **Phase-Boundary MCP Server Refresh Rule:** Code Mode (`sqlite_execute_code`, `codemode` group) injects all capability-supported `sqlite.<group>.*` namespaces via `adapter.getAvailableToolDefinitions()` regardless of `--tool-filter`, so `mcp_config.json` does not require per-group switching between phases once `sqlite_execute_code` is enabled. Continue sequentially across phases unless the user\'s starter prompt requests phase-end stops or live-server code reload is explicitly needed; if a live MCP server refresh is ever needed, pause at a phase boundary and ask the user to click **Refresh** in the Antigravity UI (agents CANNOT restart MCP servers).';

  const lines: string[] = [
    `# db-mcp ${titleType} - Workflow Coordinator`,
    '',
    '> [!WARNING]',
    '> **DO NOT EDIT THIS FILE DIRECTLY.** This file is auto-generated by `test-server/scripts/generate-tests.ts`. Do NOT mark `[ ]` checkboxes in this file on disk — track live progress in `<Artifact Directory>/task.md` so the git working tree stays clean.',
    '',
    `This directory contains **${totalFiles}** test checklist file(s) across **${sortedGroups.length}** phase(s) for the ${titleType} suite. SQLite test databases live in \`C:\\Users\\chris\\Desktop\\db-mcp\\data\`, and \`db-mcp\` is registered in \`memory-journal-mcp\` as \`workspace_id: "db-mcp"\`, \`project_number: 15\`.`,
    '',
    '## Coordinator Execution Rules',
    '',
    `1. **Session Orientation & Artifact State Management:** Read \`memory://briefing/db-mcp\` once at session start (\`workspace_id: "db-mcp"\`, \`project_number: 15\`). Initialize \`<Artifact Directory>/task.md\` with all ${totalFiles} \`[ ]\` checkboxes grouped by phase and a top-level \`**Running Tally:** **0 Prompt Fixes / 0 Code Fixes / 0 Infrastructure Absent**\` header. Keep \`coordinator-workflow.md\` and all \`test-server/${directory}/*.md\` checklists **strictly read-only** on disk.`,
    '2. **Sequential Subagent Chaining (Intra-Phase):** Execute tests **strictly sequentially** (one active subagent at a time because tests share live `.db` files in `C:\\Users\\chris\\Desktop\\db-mcp\\data` and the git working tree). Do not execute test files directly in the main coordinator thread. Invoke a fresh `self` subagent (`Model: "inherit"`) for each file and wait reactively for its completion (never poll `manage_subagents list` in a loop). As soon as each subagent reports back: (a) kill it via `manage_subagents` (`Action: "kill"`, `ConversationIds: ["<id>"]`), (b) update `[x]` and inline counts in `<Artifact Directory>/task.md` plus the cumulative running tally, and (c) immediately launch the next file in the active phase **without** stopping or handing back to plan mode mid-phase (unless an unrecoverable blocker occurs).',
    phaseBoundaryRule,
    `4. **Running Tally & Reporting Format:** Always maintain and report the cumulative running tally in \`X Prompt Fixes / Y Code Fixes\` format alongside per-file results:`,
    `   \`Test X (<filename>) out of ${totalFiles}: A Prompt Fixes / B Code Fixes / C Infrastructure Absent | Running Tally: TotalA Prompt Fixes / TotalB Code Fixes\``,
    `5. **Final Post-Suite Validation & Session Summary:** Once all ${totalFiles} files across all phases finish, run full repository validation **sequentially** (never concurrently, never \`pnpm run check\`, never \`bun test\`): \`pnpm test\`, \`pnpm run lint\`, and \`pnpm run typecheck\`. Fix and commit any cross-suite regressions, confirm \`fileCount: 0\` uncommitted files via \`bun C:\\Users\\chris\\Desktop\\adamic\\.agents\\scripts\\get-git-history-json.ts --cwd C:\\Users\\chris\\Desktop\\db-mcp --uncommitted --stats\`, and record a \`session-summary\` (\`entry_type: "retrospective"\` with exact H2 headers \`## Accomplished\`, \`## Unfinished / Blocked\`, \`## Context for Next Session\`, \`## Commits\`) in \`memory-journal-mcp\` (\`workspace_id: "db-mcp"\`, \`project_number: 15\`).`,
    '',
    '## Subagent Instructions',
    '',
    'When calling `invoke_subagent`, you MUST use the following exact prompt template (replacing `{test_file}` with the active checklist filename):',
    '',
    '<subagent_prompt>',
    '',
    '<task>',
    '',
    `Read and execute the test checklist: \`{test_file}\` (located in \`C:\\Users\\chris\\Desktop\\db-mcp\\test-server\\${directory}\\{test_file}\`). The SQLite \`.db\` files are in \`C:\\Users\\chris\\Desktop\\db-mcp\\data\`.`,
    '',
    '</task>',
    '',
    '<instructions>',
    '',
    'Follow the setup prerequisites and reporting rules inside `{test_file}` and `test-server/AGENT_README.md`, subject to these strict execution rules:',
    '',
    buildTransportRule(isDirectExecution, isFuzzSuite),
    '',
    '2. **Skills & Architecture Guardrails:**',
    '   - Read `sqlite` (`C:\\Users\\chris\\Desktop\\adamic\\skills\\sqlite\\SKILL.md`) and `zod` (`C:\\Users\\chris\\Desktop\\adamic\\skills\\zod\\SKILL.md`) skills before writing test queries or modifying schemas/handlers.',
    '   - **Dual-Schema MCP Registration Rule:** NEVER wrap exported MCP `inputSchema` objects in top-level `z.preprocess(...)`, `.transform(...)`, or `.default({})` — `McpServer` requires a top-level `.strict()` `ZodObject` to preserve `tools/list` JSON Schema property descriptions and types. Pair a pure `.strict()` `ZodObject` registration schema with a handler-side `*ValidationSchema` when input preprocessing or alias mapping is needed.',
    '   - **Structured Domain Errors & File Limits:** Return structured `{ success: false, error, code, category, recoverable }` error payloads (or format Zod errors via `formatHandlerError`) instead of leaking raw unhandled exceptions or MCP `-32602` frames where domain errors are expected. Keep all `src/` files `<= 500` lines. In Vitest unit tests that call `adapter.registerTools(...)` with partial group filters, call `clearToolScopes()` from `src/auth/scopes/enforcement.js` in `afterEach` so shared `isolate: false` workers are not polluted.',
    '',
    '3. **Environment Immutability & Artifact Cleanup:** DO NOT modify `mcp_config.json` or run server restart scripts (e.g., `restart-mcp.ts`). Write temporary scripts/notes only to `<Artifact Directory>/scratch/` (never repository root). If `ALLOWED_IO_ROOTS` requires `.agents/scratch` or `C:\\Users\\chris\\Desktop\\db-mcp\\data` for file import/export/backup tool tests, delete all temporary `.db`, `.csv`, `.json`, and backup artifacts immediately after testing and NEVER stage scratch files.',
    '',
    '4. **Code Fixes & Sequential `pnpm` Verification (No Mid-Phase Refresh Pause):** This project uses **`pnpm`** exclusively (NEVER `bun install` or `bun test`). Do NOT run full `pnpm test`, `pnpm run check`, or `pnpm run build` (the coordinator runs the full suite at the end). Whenever you modify code or tests, verify fixes via Vitest unit/integration tests (using direct handlers or `McpServer` + `InMemoryTransport`, since the live MCP server runs pre-edit code until refreshed). Run **sequentially** (never concurrently):',
    '   1. `pnpm vitest run <corresponding_test_files>`',
    '   2. `pnpm run lint`',
    '   3. `pnpm run typecheck`',
    '   Do **NOT** pause mid-file to ask the user to click Refresh in the Antigravity UI unless live-server re-verification cannot be covered in Vitest.',
    '',
    '5. **Read-Only Checklists & SSoT Prompt Fixes:** `{test_file}` and `coordinator-workflow.md` are **strictly read-only** — NEVER edit generated `.md` files directly or check `[ ]` boxes inside them. For genuine prompt defects, fix the SSoT partial in `test-server/scripts/content/*.content.md` (or `test-server/scripts/test-manifest.ts`) and run `pnpm exec tsx test-server/scripts/generate-tests.ts` (if editing `src/constants/server-instructions/markdown/*.md`, also run `pnpm run generate:instructions`).',
    '',
    '6. **Infrastructure Absent:** If a tool\'s primary happy path cannot execute due to missing external binaries, extensions (e.g., SpatiaLite in WASM), or credentials, count it as `Infrastructure Absent` (`+1 Infrastructure Absent`) even if you also harden graceful fallback/error handling (`+1 Code Fixes`).',
    '',
    '7. **Conditional Memory Journal Entry & Explicit-Path Commit:** If **`0 Prompt Fixes / 0 Code Fixes`** were made, verify `fileCount: 0` uncommitted changes and skip committing and `memory-journal-mcp` logging. If fixes were made:',
    '   1. Log a 7-dimension `memory-journal-mcp` entry via `call_mcp_tool` (`ServerName: "memory-journal-mcp"`, `ToolName: "mj_execute_code"`) passing explicit `workspace_id: "db-mcp"` and `project_number: 15` at BOTH the top level of `mj_execute_code` AND inside `mj.core.createEntry` (with valid canonical `entry_type`: `"bug_fix" | "technical_note" | "project_decision" | "feature_implementation" | "maintenance"` — NEVER `"decision"`, `"architecture"`, or `"retrospective"`):',
    '      ```javascript',
    '      // mj_execute_code arguments:',
    '      // { workspace_id: "db-mcp", project_number: 15, context: { content: "..." }, code: "..." }',
    '      await mj.core.createEntry({',
    '        workspace_id: "db-mcp",',
    '        project_number: 15,',
    '        session_id: "<conversation_id>",',
    '        entry_type: "bug_fix",',
    '        content: context.content,',
    '        impact_score: 0.4,',
    '        trust_score: 0.95,',
    '        validation_status: "passed",',
    `        tags: ["testing", "db-mcp", "${commitScope}"]`,
    '      });',
    '      ```',
    '   2. Stage and commit **explicit file paths** locally via `commit.ts` (NEVER raw `git commit`, NEVER `git push`, NEVER stage scratch files), then confirm `fileCount: 0` uncommitted changes:',
    '      ```powershell',
    `      bun C:\\Users\\chris\\Desktop\\adamic\\.agents\\scripts\\commit.ts --cwd C:\\Users\\chris\\Desktop\\db-mcp --msg "fix(${commitScope}): concise summary" --history "- Root cause and fix summary" --impact 0.4 --confidence 0.95 --validation passed --journal --journal-project 15 --session-id <conversation_id> --add <explicit_file_paths>`,
    '      bun C:\\Users\\chris\\Desktop\\adamic\\.agents\\scripts\\get-git-history-json.ts --cwd C:\\Users\\chris\\Desktop\\db-mcp --uncommitted --stats',
    '      ```',
    '',
    '8. **Final Summary & Handoff:** Read `sqlite://metrics` (`read_resource` on `db-mcp`) and include token usage in your report. Put the exact bold summary header at the very top of your final reply:',
    '   **`A Prompt Fixes / B Code Fixes / C Infrastructure Absent`**',
    '   followed by `STATUS: SUCCESS` and concise bullets of findings/fixes (omit `✅` passing noise), then stop calling tools immediately.',
    '',
    '</instructions>',
    '</subagent_prompt>',
    '',
  ];

  for (const group of sortedGroups) {
    lines.push(`## Phase: ${group}`);
    const files = groups.get(group) ?? [];
    for (const file of files) {
      lines.push(`- [ ] \`${file}\``);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function generateCoordinators() {
  const byDir = new Map<TestDirectory, Map<string, string[]>>();

  for (const entry of TEST_FILES) {
    let dirMap = byDir.get(entry.directory);
    if (!dirMap) {
      dirMap = new Map();
      byDir.set(entry.directory, dirMap);
    }
    let groupFiles = dirMap.get(entry.group);
    if (!groupFiles) {
      groupFiles = [];
      dirMap.set(entry.group, groupFiles);
    }
    groupFiles.push(entry.filename);
  }

  for (const [directory, groups] of byDir.entries()) {
    const content = renderCoordinatorContent(directory, groups);
    const outPath = path.join(TEST_DIR, directory, 'coordinator-workflow.md');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, content);
  }
}

async function main() {
  validateSSoT();
  generateFiles();
  generateCoordinators();
  console.log("Tests generated successfully.");
}

main().catch(console.error);
