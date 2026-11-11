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
    const titleType = DIRECTORY_CONFIGS[directory].titleType;
    let content = `# db-mcp ${titleType} - Master Index\n\n`;
    content += `This directory contains the ${titleType} suite.\n\n`;
    content += `## Execution Rules\n\n`;
    content += `1. **State Management:** Track progress directly in THIS file by updating the \`[ ]\` checkboxes to \`[x]\` as each subagent completes its task.\n`;
    content += `2. **Execution:** Execute tests sequentially. Invoke a single \`self\` subagent for each test. Do not execute the test files yourself in the main thread.\n`;
    content += `3. **Reporting:** When a subagent finishes, kill it to save context. You MUST report progress to me using this exact format:\n`;
    content += `   \`Test X (<name>) out of Y: A Prompt Fixes / B Code Fixes / C Infrastructure Absent\`\n\n`;
    content += `## Subagent Instructions\n\n`;
    content += `When calling \`invoke_subagent\`, you MUST use the following exact prompt (replacing \`{test_file}\`):\n\n`;
    content += `<subagent_prompt>\n\n<task>\n\nRead and execute the test: {test_file} (located in \`test-server/${directory}/\`).\n\n</task>\n\n<instructions>\n\n`;
    const isDirectExecution = directory === 'test-tool-groups' || directory === 'test-usability-direct';
    const isFuzzSuite = directory === 'test-usability' || directory === 'test-usability-direct';
    content += `Follow the rules in \`coordinator-workflow.md\`, subject to these strict overrides:\n\n`;
    if (isDirectExecution) {
      content += `1. **Direct MCP Tool Testing:** Test tools using direct MCP tool calls (\`call_mcp_tool\`). DO NOT use \`sqlite_execute_code\` or \`run_command\` to execute bash scripts as a substitute for direct MCP tools.${isFuzzSuite ? ' Intentionally fuzz JSON payloads (parameter aliases, type coercions, wrapper objects, and qualified/dotted identifiers).' : ' Strictly adhere to documented tool schemas (no usability fuzzing).'}\n\n`;
    } else {
      content += `1. **Code Mode Testing:** Test tools using Code Mode (\`sqlite_execute_code\`). DO NOT use \`call_mcp_tool\` directly or \`run_command\` to execute bash scripts as a substitute for MCP tools.${isFuzzSuite ? ' Intentionally fuzz Code Mode calls (positional argument permutations, parameter aliases, type coercions, iterable/boxed wrappers, and qualified/dotted identifiers).' : ' Strictly adhere to documented Code Mode signatures and tool schemas (no usability fuzzing).'}\n\n`;
    }
    content += `2. **Environment Immutability:** DO NOT modify \`mcp_config.json\` manually to change ports or environment variables. You must test against the default environment provided.\n\n`;
    content += `3. **No Full Validation:** DO NOT run \`pnpm run check\` or \`pnpm run test\` manually. The main coordinator agent will handle full test suite verification at the end.\n\n`;
    content += `4. **Code Fixes & TDD Verification:** If you make a code fix to resolve an issue, you MUST verify it. First, run \`pnpm run lint\`, \`pnpm run typecheck\`, and the corresponding unit test file (\`pnpm vitest run tests/adapters/sqlite/tools/...\`) to ensure your code is clean and does not regress existing tests. Then, PAUSE and ask the user to manually click the "Refresh" button in the IDE UI to restart the server before you continue testing. DO NOT attempt to run any scripts like \`restart-mcp.ts\` as they will not work.\n\n`;
    content += `5. **Infrastructure Absent:** If a tool's primary execution (the "happy path") cannot be completed due to missing infrastructure, credentials, or binaries, you MUST count it as "Infrastructure Absent" (e.g., +1 Infrastructure Absent). You may fix the code to handle the missing infrastructure gracefully, but you MUST still report it as Infrastructure Absent.\n\n`;
    content += `6. **Handoff:** When complete, stop calling tools to await further instructions. DO NOT loop.\n\n`;
    content += `7. **DO NOT Edit the Test Markdown File:** The \`{test_file}\` is strictly read-only. DO NOT check the \`[ ]\` task boxes or fill out the markdown tables inside it, as your manual edits will be wiped out by the generator script. Track all your findings, test payloads, and results strictly via \`mj_execute_code\` in your \`memory-journal-mcp\` entry and your final summary.\n\n`;
    content += `* Note: db-mcp is project #15 in the memory-journal-mcp system/database.\n\n`;
    content += `When creating memory journal entries via \`mj_execute_code\`, use this exact format to ensure success:\n`;
    content += `\`\`\`javascript\n`;
    content += `mj.core.createEntry({\n`;
    content += `  content: "Your concise summary of findings/bug fixes here...",\n`;
    content += `  entry_type: "bug_fix", // or "decision", "architecture" (do NOT use "retrospective")\n`;
    content += `  tags: ["testing", "db-mcp"],\n`;
    content += `  project_number: 15\n`;
    content += `});\n`;
    content += `\`\`\`\n\n`;
    content += `</instructions>\n</subagent_prompt>\n\n`;
    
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
