import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TEST_FILES } from './test-manifest.ts';
import {
  ALL_TEST_DIRECTORIES,
  validateManifestEntries,
  validateSuiteCompleteness,
} from './lib/generator-core.ts';
import { TOOL_GROUPS } from '../../src/filtering/tool-constants.ts';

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
  const nonCodemodeToolsInGroups = new Set<string>();
  const groupsRecord = TOOL_GROUPS as Record<string, string[]>;

  for (const [group, tools] of Object.entries(TOOL_GROUPS)) {
    for (const tool of tools) {
      const prefixed = `sqlite_${tool}`;
      allToolsInGroups.add(prefixed);
      if (group !== 'codemode') {
        nonCodemodeToolsInGroups.add(prefixed);
      }
    }
  }

  const toolsInManifest = new Set<string>();
  const toolsByDir = new Map<string, Set<string>>();
  const testFileMapping: Record<string, string[]> = {};
  const groupIssues: string[] = [];

  for (const entry of TEST_FILES) {
    if (!testFileMapping[entry.directory]) {
      testFileMapping[entry.directory] = [];
    }
    testFileMapping[entry.directory].push(entry.filename);

    const groupTools = Object.hasOwn(groupsRecord, entry.group)
      ? new Set(groupsRecord[entry.group])
      : null;
    if (!groupTools) {
      groupIssues.push(`${entry.filename}: unknown group '${entry.group}'`);
    }

    let dirSet = toolsByDir.get(entry.directory);
    if (!dirSet) {
      dirSet = new Set<string>();
      toolsByDir.set(entry.directory, dirSet);
    }
    for (const tool of entry.tools) {
      toolsInManifest.add(tool);
      dirSet.add(tool);
      if (groupTools && !groupTools.has(tool.replace(/^sqlite_/, ''))) {
        groupIssues.push(`${entry.filename}: '${tool}' not in group '${entry.group}'`);
      }
    }
  }

  const manifestIssues = [
    ...validateManifestEntries(TEST_FILES, groupsRecord),
    ...validateSuiteCompleteness(TEST_FILES, groupsRecord),
  ];

  const missingTools = [...allToolsInGroups].filter((t) => !toolsInManifest.has(t));
  const extraTools = [...toolsInManifest].filter((t) => !allToolsInGroups.has(t));

  const perDirIssues: string[] = [];
  for (const dir of ALL_TEST_DIRECTORIES) {
    const dirTools = toolsByDir.get(dir) ?? new Set<string>();
    const expected =
      dir === 'test-codemode'
        ? new Set(['sqlite_execute_code'])
        : nonCodemodeToolsInGroups;
    const dirMissing = [...expected].filter((t) => !dirTools.has(t));
    const dirExtra = [...dirTools].filter((t) => !expected.has(t));
    if (dirMissing.length > 0 || dirExtra.length > 0) {
      perDirIssues.push(
        `${dir}: missing=[${dirMissing.join(', ')}], extra=[${dirExtra.join(', ')}]`,
      );
    }
  }

  console.log('--- PARITY CHECK ---');
  console.log(`Tools in TOOL_GROUPS: ${allToolsInGroups.size}`);
  console.log(`Tools tested in TEST_FILES: ${toolsInManifest.size}`);
  console.log('Missing Tools (in constants, not in manifest):', missingTools);
  console.log('Extra Tools (in manifest, not in constants):', extraTools);
  if (perDirIssues.length > 0) {
    console.log('Per-Directory Parity Issues:', perDirIssues);
  }
  if (groupIssues.length > 0) {
    console.log('Group Membership Issues:', groupIssues);
  }
  if (manifestIssues.length > 0) {
    console.log('Manifest Integrity Issues:', manifestIssues);
  }

  if (
    missingTools.length > 0 ||
    extraTools.length > 0 ||
    perDirIssues.length > 0 ||
    groupIssues.length > 0 ||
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

try {
  main();
} catch (err: unknown) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
