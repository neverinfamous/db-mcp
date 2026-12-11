import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WASM_WINDOW_TOOLS } from '../../../src/filtering/tool-constants.ts';
import type { DirectoryConfig, TestDirectory, TestFileEntry } from './types.ts';
import { toCodeModeName } from './namespace-transform.ts';
import { renderTestPrompt } from './render-template.ts';
import { renderCoordinatorContent as renderCoordinatorTemplate } from './coordinator-template.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SCRIPTS_DIR = path.resolve(__dirname, '..');
export const TEST_DIR = path.resolve(SCRIPTS_DIR, '..');
export const REPO_ROOT = path.resolve(TEST_DIR, '..');
export const CONTENT_DIR = path.join(SCRIPTS_DIR, 'content');
export const INSTRUCTIONS_MD_DIR = path.join(
  REPO_ROOT,
  'src',
  'constants',
  'server-instructions',
  'markdown',
);

export const ALL_TEST_DIRECTORIES: readonly TestDirectory[] = [
  'test-codemode',
  'test-advanced',
  'test-tool-groups',
  'test-usability',
  'test-usability-direct',
];

export const EXPECTED_PARTIAL_BY_DIR: Record<TestDirectory, string> = {
  'test-codemode': 'test-codemode.content.md',
  'test-advanced': 'test-advanced.content.md',
  'test-tool-groups': 'test-tool-groups.content.md',
  'test-usability': 'test-usability-fuzzing.content.md',
  'test-usability-direct': 'test-usability-direct.content.md',
};

export const ALLOWED_NON_MANIFEST_FILES = new Set([
  'coordinator-workflow.md',
  'AGENT_README.md',
]);

export const DIRECTORY_CONFIGS: Record<TestDirectory, DirectoryConfig> = {
  'test-advanced': {
    titleType: 'Advanced Stress Testing',
    executionMode:
      'Execute ALL tests below using ONLY Code Mode (`sqlite_execute_code`) with strict schema adherence (NO usability fuzzing). These are thorough second-pass deterministic stress tests — do not skip tools. Return an aggregated `failures` array.',
    coverageMatrixHeaders: ['Tool', 'Happy Path', 'Edge / Boundary', 'Structured Error'],
    commitScope: 'advanced',
    useCodeModeNamespace: true,
  },
  'test-usability': {
    titleType: 'Usability & Hallucination Test',
    executionMode:
      'Organically test the tool group using ONLY Code Mode (`sqlite_execute_code`), thoroughly fuzzing positional/alias/type/wrapper/identifier/readonly inputs across Layers 1–4 to uncover hallucinations and harden the codebase while preserving `*DirectValidationSchema` strictness.',
    coverageMatrixHeaders: ['Tool', 'Code Mode Fuzz Call', 'Hallucination / Gap', 'Fix & Regression Test'],
    commitScope: 'usability',
    useCodeModeNamespace: true,
  },
  'test-tool-groups': {
    titleType: 'Tool Group Audit',
    executionMode:
      'Systematically test EVERY tool below using ONLY direct MCP tool calls (`call_mcp_tool`) with strict schema adherence (NO usability fuzzing) across happy paths, options, boundary conditions, Direct-vs-Code-Mode isolation, and structured domain/Zod errors.',
    coverageMatrixHeaders: ['Tool', 'Happy Path', 'Edge / Boundary', 'Structured Error'],
    commitScope: 'tool-groups',
    useCodeModeNamespace: false,
  },
  'test-codemode': {
    titleType: 'Code Mode Integration Test',
    executionMode:
      'Test Code Mode (`sqlite_execute_code`) with strict schema adherence (NO usability fuzzing): V8 `isolated-vm` sandbox isolation, memory/timeout/result limits, fail-closed `readonly` barriers, multi-step workflows, JS-to-SQLite type fidelity, Native vs. WASM discovery, and structured errors.',
    coverageMatrixHeaders: ['Tool', 'Sandbox Isolation', 'Readonly & Types', 'Structured Error'],
    commitScope: 'codemode',
    useCodeModeNamespace: false,
  },
  'test-usability-direct': {
    titleType: 'Direct Usability & Hallucination Test',
    executionMode:
      'Organically test the tool group using ONLY direct MCP tool calls (`call_mcp_tool`), thoroughly fuzzing JSON payloads (aliases, case-drift, wrappers, type coercions, empty/malformed values, dotted identifiers) while enforcing the Direct vs. Code Mode boundary (`allowSwappedSchema = false`) and sentinel-free `buildValidatedPreprocessSchema()`.',
    coverageMatrixHeaders: ['Tool', 'Direct Fuzz Call', 'Hallucination / Boundary Gap', 'Fix & Regression Test'],
    commitScope: 'usability',
    useCodeModeNamespace: false,
  },
};

export function renderEntryMarkdown(entry: TestFileEntry): string {
  const dirConfig = DIRECTORY_CONFIGS[entry.directory];
  const toolNames = dirConfig.useCodeModeNamespace
    ? entry.tools.map((t) => toCodeModeName(t, entry.group))
    : entry.tools;

  const schemaRef =
    '> See `test-database.sql` in the `test-server/` directory for the complete test database schema, `code-map.md` for the source architecture map, and `tool-reference.md` for the tool inventory. For strict tool input schemas, rely on the native MCP tool definitions or read `src/adapters/sqlite/schemas/` (plus `src/adapters/sqlite-native/tools/` for Native-only `transactions` and `spatialite_*` input schemas).';

  let testContent = '';
  if (entry.contentPartial) {
    const partialPath = path.join(CONTENT_DIR, entry.contentPartial);
    if (!fs.existsSync(partialPath)) {
      throw new Error(`Missing content partial: ${partialPath}`);
    }
    testContent = fs.readFileSync(partialPath, 'utf-8').trim();
  }

  const tasks = toolNames.map((t) => `- [ ] Ensure full coverage for ${t}`).join('\n');
  testContent = testContent ? `${testContent}\n\n## Tasks\n\n${tasks}\n` : `## Tasks\n\n${tasks}\n`;

  const explicitToolsList =
    toolNames.length > 0
      ? '### Explicit Tool Coverage Requirements\n\n**CRITICAL**: You MUST rigorously test every single tool listed below in this test pass. Ensure that realistic data scenarios, edge cases, and all error paths are validated for each tool:\n\n' +
        toolNames.map((t) => `- \`${t}\``).join('\n') +
        '\n'
      : '';

  const { executionMode, coverageMatrixHeaders } = dirConfig;
  const emptyCols = Array(coverageMatrixHeaders.length - 1).fill('   ').join('|');
  const divider = '|' + Array(coverageMatrixHeaders.length).fill('---').join('|') + '|';
  const headerRow = '| ' + coverageMatrixHeaders.join(' | ') + ' |';
  const rows = toolNames.map((t) => `| \`${t}\` |${emptyCols}|`);
  const coverageMatrix =
    toolNames.length > 0
      ? `${headerRow}\n${divider}\n${rows.join('\n')}`
      : `${headerRow}\n${divider}`;

  return renderTestPrompt({
    titleType: dirConfig.titleType,
    groupName: entry.group,
    executionMode,
    schemaRef,
    coverageMatrix,
    explicitToolsList,
    testContent,
    commitScope: dirConfig.commitScope,
  });
}

export function renderCoordinatorContent(
  directory: TestDirectory,
  groups: Map<string, string[]>,
): string {
  return renderCoordinatorTemplate(directory, groups, DIRECTORY_CONFIGS);
}






export function groupManifestByDirectory(
  entries: readonly TestFileEntry[],
): Map<TestDirectory, Map<string, string[]>> {
  const byDir = new Map<TestDirectory, Map<string, string[]>>();

  for (const entry of entries) {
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

  return byDir;
}

export function validateManifestEntries(
  entries: readonly TestFileEntry[],
  groupsRecord: Record<string, string[]>,
): string[] {
  const issues: string[] = [];
  const validDirs = new Set<string>(ALL_TEST_DIRECTORIES);
  const allValidTools = new Set(Object.values(groupsRecord).flat());
  const seenFilesByDir = new Map<string, Set<string>>();
  const seenToolsByDir = new Map<string, Set<string>>();

  for (const entry of entries) {
    if (
      path.basename(entry.filename) !== entry.filename ||
      /[\\/]/.test(entry.filename) ||
      !entry.filename.endsWith('.md')
    ) {
      issues.push(
        `Invalid manifest filename '${entry.filename}' in directory '${String(entry.directory)}' (must be a single .md filename).`,
      );
    } else if (ALLOWED_NON_MANIFEST_FILES.has(entry.filename)) {
      issues.push(
        `Reserved non-manifest filename '${entry.filename}' cannot be used in manifest (${String(entry.directory)}).`,
      );
    }

    if (entry.tools.length === 0) {
      issues.push(
        `Manifest entry '${String(entry.directory)}/${entry.filename}' must list at least one tool.`,
      );
    }

    if (!validDirs.has(entry.directory)) {
      issues.push(
        `Unknown directory '${String(entry.directory)}' in file '${entry.filename}'.`,
      );
      continue;
    }

    let seenFiles = seenFilesByDir.get(entry.directory);
    if (!seenFiles) {
      seenFiles = new Set();
      seenFilesByDir.set(entry.directory, seenFiles);
    }
    if (seenFiles.has(entry.filename)) {
      issues.push(
        `Duplicate manifest filename '${entry.filename}' in directory '${entry.directory}'.`,
      );
    }
    seenFiles.add(entry.filename);

    const groupTools = Object.hasOwn(groupsRecord, entry.group)
      ? new Set(groupsRecord[entry.group])
      : null;
    if (!groupTools) {
      issues.push(`Unknown group '${entry.group}' in file '${entry.filename}'.`);
      continue;
    }

    let seenTools = seenToolsByDir.get(entry.directory);
    if (!seenTools) {
      seenTools = new Set();
      seenToolsByDir.set(entry.directory, seenTools);
    }

    for (const tool of entry.tools) {
      if (!tool.startsWith('sqlite_')) {
        issues.push(
          `Tool '${tool}' in '${entry.directory}/${entry.filename}' must start with 'sqlite_'.`,
        );
      }
      const stripped = tool.replace(/^sqlite_/, '');
      if (!allValidTools.has(stripped)) {
        issues.push(
          `Tool '${tool}' in '${entry.directory}/${entry.filename}' does not exist in TOOL_GROUPS.`,
        );
      } else if (!groupTools.has(stripped)) {
        issues.push(
          `Tool '${tool}' in '${entry.directory}/${entry.filename}' does not belong to group '${entry.group}'.`,
        );
      }
      if (seenTools.has(tool)) {
        issues.push(
          `Duplicate tool '${tool}' in '${entry.directory}' (${entry.filename}).`,
        );
      }
      seenTools.add(tool);
    }
  }

  return issues;
}

export function validateSuiteCompleteness(
  entries: readonly TestFileEntry[],
  groupsRecord: Record<string, string[]>,
): string[] {
  const issues: string[] = [];
  const allGroupTools = new Set(
    Object.values(groupsRecord)
      .flat()
      .filter((t) => t !== 'execute_code')
      .map((t) => `sqlite_${t}`),
  );

  for (const [dir, expectedPartial] of Object.entries(EXPECTED_PARTIAL_BY_DIR) as Array<
    [TestDirectory, string]
  >) {
    const dirEntries = entries.filter((t) => t.directory === dir);
    const toolsInDir = new Set(dirEntries.flatMap((t) => t.tools));
    const expectedTools =
      dir === 'test-codemode' ? new Set(['sqlite_execute_code']) : allGroupTools;

    for (const tool of expectedTools) {
      if (!toolsInDir.has(tool)) {
        issues.push(`Missing tool '${tool}' in '${dir}'.`);
      }
    }
    for (const tool of toolsInDir) {
      if (!expectedTools.has(tool)) {
        issues.push(`Unexpected tool '${tool}' in '${dir}'.`);
      }
    }
    for (const entry of dirEntries) {
      if (entry.contentPartial !== expectedPartial) {
        issues.push(
          `Taxonomy mismatch in '${dir}/${entry.filename}': '${entry.contentPartial ?? 'none'}' !== '${expectedPartial}'.`,
        );
      }
    }
  }

  return issues;
}

function toWasmWindowName(nativeWindowTool: string): string {
  const suffix = nativeWindowTool.replace(/^window_/, '');
  const pascalSuffix = suffix
    .split('_')
    .filter((part) => part.length > 0)
    .map((part) => `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`)
    .join('');
  return `stats_window${pascalSuffix}`;
}

export function validateToolGroupsIntegrity(
  groupsRecord: Record<string, readonly string[]>,
  allToolGroups: readonly string[],
): string[] {
  const issues: string[] = [];
  const groupKeys = new Set(Object.keys(groupsRecord));
  const allGroupSet = new Set(allToolGroups);

  for (const g of allToolGroups) {
    if (!groupKeys.has(g)) issues.push(`ALL_TOOL_GROUPS entry '${g}' missing from TOOL_GROUPS`);
  }
  for (const g of groupKeys) {
    if (!allGroupSet.has(g)) issues.push(`TOOL_GROUPS key '${g}' missing from ALL_TOOL_GROUPS`);
  }

  const seenToolToGroup = new Map<string, string>();
  for (const [group, tools] of Object.entries(groupsRecord)) {
    for (const tool of tools) {
      const prevGroup = seenToolToGroup.get(tool);
      if (prevGroup !== undefined) {
        issues.push(
          `Duplicate tool '${tool}' in TOOL_GROUPS ('${prevGroup}' and '${group}')`,
        );
      } else {
        seenToolToGroup.set(tool, group);
      }
    }
  }
  return issues;
}

export function validateWasmWindowParity(statsTools: readonly string[]): string[] {
  const issues: string[] = [];
  const wasmSet = new Set<string>(WASM_WINDOW_TOOLS);
  if (wasmSet.size !== WASM_WINDOW_TOOLS.length) {
    issues.push('WASM_WINDOW_TOOLS contains duplicate entries');
  }
  const expectedWasm = new Set(
    statsTools.filter((t) => t.startsWith('window_')).map(toWasmWindowName),
  );
  for (const expected of expectedWasm) {
    if (!wasmSet.has(expected)) {
      issues.push(`WASM_WINDOW_TOOLS missing WASM window parity entry for '${expected}'`);
    }
  }
  for (const actual of wasmSet) {
    if (!expectedWasm.has(actual)) {
      issues.push(
        `WASM_WINDOW_TOOLS has extra entry '${actual}' without matching TOOL_GROUPS.stats window_* tool`,
      );
    }
  }
  return issues;
}
