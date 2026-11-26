import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEST_FILES } from './test-manifest.ts';
import {
  validateManifestEntries,
  validateSuiteCompleteness,
} from './lib/generator-core.ts';
import { TOOL_GROUPS, WASM_WINDOW_TOOLS } from '../../src/filtering/tool-constants.ts';

function toWasmWindowName(nativeWindowTool: string): string {
  const suffix = nativeWindowTool.replace(/^window_/, '');
  const pascalSuffix = suffix
    .split('_')
    .filter((part) => part.length > 0)
    .map((part) => `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`)
    .join('');
  return `stats_window${pascalSuffix}`;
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
      issues.push(`WASM_WINDOW_TOOLS missing JS-emulated parity entry for '${expected}'`);
    }
  }
  for (const actual of wasmSet) {
    if (!expectedWasm.has(actual)) {
      issues.push(`WASM_WINDOW_TOOLS has extra entry '${actual}' without matching TOOL_GROUPS.stats window_* tool`);
    }
  }
  return issues;
}

function parseOutPathArg(argv: string[]): string {
  const positional: string[] = [];
  let endOfOptions = false;
  for (const arg of argv) {
    if (!endOfOptions && arg === '--') {
      endOfOptions = true;
      continue;
    }
    if (!endOfOptions && arg.startsWith('-')) {
      throw new Error(`verify-ssot.ts: unknown flag '${arg}'.`);
    }
    positional.push(arg);
  }
  if (positional.length > 1) {
    throw new Error(`verify-ssot.ts: unexpected extra arguments: ${positional.slice(1).join(' ')}`);
  }
  const rawOutArg = positional[0];
  if (rawOutArg !== undefined && rawOutArg.trim() === '') {
    throw new Error('verify-ssot.ts: output path argument cannot be blank.');
  }
  return rawOutArg ?? path.join(os.tmpdir(), 'db-mcp-ssot-mapping.md');
}

function main(): void {
  const outPath = parseOutPathArg(process.argv.slice(2));

  const allToolsInGroups = new Set<string>();
  const groupsRecord = TOOL_GROUPS as Record<string, string[]>;

  for (const tools of Object.values(TOOL_GROUPS)) {
    for (const tool of tools) {
      allToolsInGroups.add(`sqlite_${tool}`);
    }
  }

  const toolsInManifest = new Set<string>();
  const testFileMapping: Record<string, string[]> = {};

  for (const entry of TEST_FILES) {
    if (!testFileMapping[entry.directory]) {
      testFileMapping[entry.directory] = [];
    }
    testFileMapping[entry.directory].push(entry.filename);

    for (const tool of entry.tools) {
      toolsInManifest.add(tool);
    }
  }

  const manifestIssues = [
    ...validateManifestEntries(TEST_FILES, groupsRecord),
    ...validateSuiteCompleteness(TEST_FILES, groupsRecord),
    ...validateWasmWindowParity(TOOL_GROUPS.stats),
  ];

  const missingTools = [...allToolsInGroups].filter((t) => !toolsInManifest.has(t));
  const extraTools = [...toolsInManifest].filter((t) => !allToolsInGroups.has(t));

  console.log('--- PARITY CHECK ---');
  console.log(`Tools in TOOL_GROUPS: ${allToolsInGroups.size}`);
  console.log(`WASM_WINDOW_TOOLS: ${WASM_WINDOW_TOOLS.length}`);
  console.log(`Tools tested in TEST_FILES: ${toolsInManifest.size}`);
  console.log('Missing Tools (in constants, not in manifest):', missingTools);
  console.log('Extra Tools (in manifest, not in constants):', extraTools);
  if (manifestIssues.length > 0) {
    console.log('Manifest Integrity Issues:', manifestIssues);
  }

  if (
    missingTools.length > 0 ||
    extraTools.length > 0 ||
    manifestIssues.length > 0
  ) {
    process.exitCode = 1;
  } else {
    let ssotContent = `# SSoT Master Mapping\n\n`;
    ssotContent += `## TOOL_GROUPS (from src/filtering/tool-constants.ts)\n\n`;
    for (const [group, tools] of Object.entries(TOOL_GROUPS)) {
      ssotContent += `### ${group}\n`;
      for (const tool of tools) {
        ssotContent += `- \`${tool}\`\n`;
      }
      ssotContent += `\n`;
    }

    ssotContent += `## WASM_WINDOW_TOOLS (from src/filtering/tool-constants.ts)\n\n`;
    for (const tool of WASM_WINDOW_TOOLS) {
      ssotContent += `- \`${tool}\`\n`;
    }
    ssotContent += `\n`;

    ssotContent += `## TEST_FILES Manifest Alignment\n\n`;
    for (const [directory, files] of Object.entries(testFileMapping)) {
      ssotContent += `### ${directory}\n`;
      for (const file of files) {
        ssotContent += `- \`${file}\`\n`;
      }
      ssotContent += `\n`;
    }

    const dir = path.dirname(outPath);
    if (dir !== '.') {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(outPath, ssotContent, 'utf8');

    console.log(`\nSSoT mapping written to ${outPath}`);
  }
}

const resolvedArgv = process.argv[1] ? path.resolve(process.argv[1]) : '';
const resolvedSelf = fileURLToPath(import.meta.url);
const isEntrypoint =
  process.platform === 'win32'
    ? resolvedArgv.toLowerCase() === resolvedSelf.toLowerCase()
    : resolvedArgv === resolvedSelf;

if (isEntrypoint) {
  try {
    main();
  } catch (err: unknown) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
