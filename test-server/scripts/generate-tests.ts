import fs from 'node:fs';
import path from 'node:path';
import { ALL_TOOL_GROUPS, TOOL_GROUPS } from '../../src/filtering/tool-constants.ts';
import { TEST_FILES } from './test-manifest.ts';
import { TestDirectory } from './lib/types.ts';
import {
  ALL_TEST_DIRECTORIES,
  ALLOWED_NON_MANIFEST_FILES,
  TEST_DIR,
  groupManifestByDirectory,
  renderCoordinatorContent,
  renderEntryMarkdown,
  validateManifestEntries,
  validateSuiteCompleteness,
  validateToolGroupsIntegrity,
  validateWasmWindowParity,
} from './lib/generator-core.ts';

function parseCliFlags(argv: readonly string[]): { isCheckMode: boolean } {
  let isCheckMode = false;
  let endOfOptions = false;
  for (const arg of argv) {
    if (!endOfOptions && arg === '--') {
      endOfOptions = true;
      continue;
    }
    if (!endOfOptions && arg === '--check') {
      isCheckMode = true;
      continue;
    }
    throw new Error(`Unknown argument: '${arg}'. Supported flags: --check`);
  }
  return { isCheckMode };
}

function validateSSoT(): void {
  const groupsRecord = TOOL_GROUPS as Record<string, string[]>;
  const issues = [
    ...validateToolGroupsIntegrity(groupsRecord, ALL_TOOL_GROUPS),
    ...validateManifestEntries(TEST_FILES, groupsRecord),
    ...validateSuiteCompleteness(TEST_FILES, groupsRecord),
    ...validateWasmWindowParity(TOOL_GROUPS.stats),
  ];
  if (issues.length > 0) {
    throw new Error(`SSoT Validation Failed:\n- ${issues.join('\n- ')}`);
  }
}

function syncFiles(isCheckMode: boolean): { drifted: string[]; pruned: string[] } {
  const drifted: string[] = [];
  const pruned: string[] = [];
  const expectedByDir = new Map<TestDirectory, Set<string>>();

  for (const dir of ALL_TEST_DIRECTORIES) {
    expectedByDir.set(dir, new Set());
  }

  for (const entry of TEST_FILES) {
    expectedByDir.get(entry.directory)?.add(entry.filename);
    const rendered = renderEntryMarkdown(entry);
    const outPath = path.join(TEST_DIR, entry.directory, entry.filename);

    if (isCheckMode) {
      const current = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf-8') : null;
      if (current !== rendered) {
        drifted.push(`${entry.directory}/${entry.filename}`);
      }
    } else {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, rendered);
    }
  }

  const byDir = groupManifestByDirectory(TEST_FILES);
  for (const [directory, groups] of byDir.entries()) {
    const content = renderCoordinatorContent(directory, groups);
    const outPath = path.join(TEST_DIR, directory, 'coordinator-workflow.md');
    if (isCheckMode) {
      const current = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf-8') : null;
      if (current !== content) {
        drifted.push(`${directory}/coordinator-workflow.md`);
      }
    } else {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, content);
    }
  }

  for (const [directory, expectedFiles] of expectedByDir.entries()) {
    const dirPath = path.join(TEST_DIR, directory);
    if (isCheckMode && !fs.existsSync(path.join(dirPath, 'AGENT_README.md'))) {
      drifted.push(`${directory}/AGENT_README.md (missing)`);
    }
    if (!fs.existsSync(dirPath)) continue;
    for (const onDisk of fs.readdirSync(dirPath).sort((a, b) => a.localeCompare(b))) {
      if (!onDisk.endsWith('.md')) {
        if (isCheckMode) {
          pruned.push(`${directory}/${onDisk}`);
        }
        continue;
      }
      if (!expectedFiles.has(onDisk) && !ALLOWED_NON_MANIFEST_FILES.has(onDisk)) {
        if (isCheckMode) {
          pruned.push(`${directory}/${onDisk}`);
        } else {
          fs.rmSync(path.join(dirPath, onDisk), { force: true });
          pruned.push(`${directory}/${onDisk}`);
        }
      }
    }
  }

  return { drifted, pruned };
}

async function main(): Promise<void> {
  const { isCheckMode } = parseCliFlags(process.argv.slice(2));
  validateSSoT();
  const { drifted, pruned } = syncFiles(isCheckMode);
  if (isCheckMode) {
    if (drifted.length > 0 || pruned.length > 0) {
      console.error(
        `Check failed: ${drifted.length} drifted file(s), ${pruned.length} orphan file(s).`,
      );
      for (const f of drifted) console.error(`  Drifted: ${f}`);
      for (const f of pruned) console.error(`  Orphan: ${f}`);
      process.exitCode = 1;
      return;
    }
    console.log('Tests check passed (0 drifted, 0 orphans).');
    return;
  }
  if (pruned.length > 0) {
    console.log(`Pruned ${pruned.length} orphan markdown file(s).`);
  }
  console.log('Tests generated successfully.');
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
