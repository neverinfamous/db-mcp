import fs from 'node:fs';
import path from 'node:path';
import { TOOL_GROUPS } from '../../src/filtering/tool-constants.ts';
import { TEST_FILES } from './test-manifest.ts';
import { TestDirectory } from './lib/types.ts';
import {
  ALL_TEST_DIRECTORIES,
  ALLOWED_NON_MANIFEST_FILES,
  TEST_DIR,
  groupManifestByDirectory,
  renderCoordinatorContent,
  renderEntryMarkdown,
} from './lib/generator-core.ts';

const isCheckMode = process.argv.includes('--check');

function validateSSoT(): void {
  const allValidTools = new Set(Object.values(TOOL_GROUPS).flat());
  const groupsRecord = TOOL_GROUPS as Record<string, string[]>;

  for (const entry of TEST_FILES) {
    const groupTools = Object.hasOwn(groupsRecord, entry.group)
      ? new Set(groupsRecord[entry.group])
      : null;
    if (!groupTools) {
      throw new Error(
        `SSoT Validation Failed: Unknown group '${entry.group}' in file '${entry.filename}'.`,
      );
    }
    for (const tool of entry.tools) {
      const stripped = tool.replace(/^sqlite_/, '');
      if (!allValidTools.has(stripped)) {
        throw new Error(
          `SSoT Validation Failed: Tool '${tool}' in file '${entry.filename}' does not exist in TOOL_GROUPS.`,
        );
      }
      if (!groupTools.has(stripped)) {
        throw new Error(
          `SSoT Validation Failed: Tool '${tool}' in file '${entry.filename}' does not belong to group '${entry.group}'.`,
        );
      }
    }
  }
}

function syncFiles(): { drifted: string[]; pruned: string[] } {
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
    if (!fs.existsSync(dirPath)) continue;
    for (const onDisk of fs.readdirSync(dirPath)) {
      if (!onDisk.endsWith('.md')) continue;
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
  validateSSoT();
  const { drifted, pruned } = syncFiles();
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
