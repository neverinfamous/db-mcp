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
    executionMode: "Execute ALL tests below using ONLY code mode (`sqlite_execute_code`). These are second-pass stress tests — basic checklists must pass first. Do not skip tests. Return an aggregated `failures` array.",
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
    executionMode: "Systematically test each tool in the group for boundary conditions, edge cases, and proper domain error throwing.",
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
function generateCoordinators() {
  const byDir = new Map<TestDirectory, Map<string, string[]>>();
  
  for (const entry of TEST_FILES) {
    if (!byDir.has(entry.directory)) {
      byDir.set(entry.directory, new Map());
    }
    const dirMap = byDir.get(entry.directory)!;
    if (!dirMap.has(entry.group)) {
      dirMap.set(entry.group, []);
    }
    dirMap.get(entry.group)!.push(entry.filename);
  }

  for (const [directory, groups] of byDir.entries()) {
    let content = `# Workflow Coordinator\n\n> **Agent Directives for Execution:**\n> 1. **Act as Orchestrator:** Do not execute the test files yourself in the main thread.\n> 2. **Delegate via Subagents:** For each file below, use the \`invoke_subagent\` tool to spawn a \`self\` subagent. Instruct it to: "Execute the test plan in [test file path]. Perform tests using sqlite_execute_code. Fix any logic bugs, commit changes using the commit.ts script, and provide a final summary."\n> 3. **Run Sequentially:** Run one test at a time. Wait for the subagent to finish before proceeding to the next file. Only proceed to the next phase when all tests in the current phase pass.\n> 4. **Track Progress:** Update the \`[ ]\` checkboxes to \`[x]\` directly in THIS file as each subagent completes its task.\n\n`;
    
    // Sort groups for stable output
    const sortedGroups = Array.from(groups.keys()).sort();
    
    for (const group of sortedGroups) {
      content += `## Phase: ${group}\n`;
      const files = groups.get(group)!;
      for (const file of files) {
        content += `- [ ] \`${file}\`\n`;
      }
      content += `\n`;
    }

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
