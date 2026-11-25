import fs from 'node:fs';
import path from 'node:path';
import { TOOL_GROUPS } from '../../src/filtering/tool-constants.ts';
import { TEST_FILES } from './test-manifest.ts';
import { TestDirectory } from './lib/types.ts';

const TEST_DIR = path.resolve('./test-server');
const CONTENT_DIR = path.join(TEST_DIR, 'scripts', 'content');
const INSTRUCTIONS_MD_DIR = path.resolve('./src/constants/server-instructions/markdown');

const EXPECTED_PARTIAL_BY_DIR: Record<TestDirectory, string> = {
  'test-codemode': 'test-codemode.content.md',
  'test-advanced': 'test-advanced.content.md',
  'test-tool-groups': 'test-tool-groups.content.md',
  'test-usability': 'test-usability-fuzzing.content.md',
  'test-usability-direct': 'test-usability-direct.content.md',
};

const ALLOWED_NON_MANIFEST_FILES = new Set(['coordinator-workflow.md', 'AGENT_README.md']);

function checkEntryGroupAndDuplicates(
  dir: TestDirectory,
  entries: typeof TEST_FILES,
  groupsRecord: Record<string, string[]>,
): string[] {
  const issues: string[] = [];
  const seenFiles = new Set<string>();
  const seenTools = new Set<string>();

  for (const entry of entries) {
    if (seenFiles.has(entry.filename)) {
      issues.push(`Duplicate manifest filename: ${entry.filename}`);
    }
    seenFiles.add(entry.filename);

    const groupTools = Object.hasOwn(groupsRecord, entry.group)
      ? new Set(groupsRecord[entry.group])
      : null;
    if (!groupTools) {
      issues.push(`Unknown group '${entry.group}' in ${entry.filename}`);
      continue;
    }

    const helpFile =
      entry.group === 'codemode'
        ? path.join(INSTRUCTIONS_MD_DIR, 'gotchas.md')
        : path.join(INSTRUCTIONS_MD_DIR, `${entry.group}.md`);
    if (!fs.existsSync(helpFile)) {
      issues.push(`Missing help markdown for group '${entry.group}': ${helpFile}`);
    }

    if (entry.contentPartial) {
      const partialPath = path.join(CONTENT_DIR, entry.contentPartial);
      if (!fs.existsSync(partialPath)) {
        issues.push(`Missing contentPartial '${entry.contentPartial}' for ${entry.filename}`);
      }
    }

    for (const tool of entry.tools) {
      const stripped = tool.replace(/^sqlite_/, '');
      if (!groupTools.has(stripped)) {
        issues.push(`Tool '${tool}' in ${entry.filename} does not belong to group '${entry.group}'`);
      }
      if (seenTools.has(tool)) {
        issues.push(`Duplicate tool '${tool}' in ${dir} (${entry.filename})`);
      }
      seenTools.add(tool);
    }
  }

  return issues;
}

function checkOnDiskParity(dir: TestDirectory, entries: typeof TEST_FILES): string[] {
  const issues: string[] = [];
  const dirPath = path.join(TEST_DIR, dir);
  const expectedFiles = new Set(entries.map((e) => e.filename));

  if (!fs.existsSync(dirPath)) {
    return [`Missing directory on disk: ${dirPath}`];
  }

  for (const expected of expectedFiles) {
    if (!fs.existsSync(path.join(dirPath, expected))) {
      issues.push(`Missing generated file on disk: ${dir}/${expected}`);
    }
  }

  for (const extraDoc of ALLOWED_NON_MANIFEST_FILES) {
    if (!fs.existsSync(path.join(dirPath, extraDoc))) {
      issues.push(`Missing guide/coordinator file on disk: ${dir}/${extraDoc}`);
    }
  }

  for (const onDisk of fs.readdirSync(dirPath)) {
    if (!onDisk.endsWith('.md')) continue;
    if (!expectedFiles.has(onDisk) && !ALLOWED_NON_MANIFEST_FILES.has(onDisk)) {
      issues.push(`Orphan markdown file on disk: ${dir}/${onDisk}`);
    }
  }

  return issues;
}

const HARDCODED_PATH_EXTS = new Set(['.md', '.ts', '.mts', '.cts', '.js', '.mjs', '.cjs']);
const HARDCODED_USER_PATH_RE =
  /(?:[A-Za-z]:[\\/]+Users[\\/]+|\/Users\/[A-Za-z0-9._-]+\/|\/home\/[A-Za-z0-9._-]+\/)/i;

/** Recursively collects auditable files under a root directory. */
function collectFilesForPathAudit(dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFilesForPathAudit(fullPath, out);
      continue;
    }
    if (entry.isFile() && HARDCODED_PATH_EXTS.has(path.extname(entry.name).toLowerCase())) {
      out.push(fullPath);
    }
  }
}

/** Ensures test templates, scripts, guides, and generated markdown contain no hardcoded user paths. */
function checkPathNeutrality(rootDir: string): string[] {
  const files: string[] = [];
  collectFilesForPathAudit(rootDir, files);
  const issues: string[] = [];

  for (const filePath of files) {
    const content = fs.readFileSync(filePath, 'utf-8');
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? '';
      const match = HARDCODED_USER_PATH_RE.exec(line);
      if (match !== null) {
        const rel = path.relative(rootDir, filePath).replace(/\\/g, '/');
        issues.push(`${rel}:${String(i + 1)}: ${match[0]}`);
        break;
      }
    }
  }

  return issues;
}

function runAudit(): void {
  const groupsRecord = TOOL_GROUPS as Record<string, string[]>;
  const allGroupTools = new Set(
    Object.values(TOOL_GROUPS)
      .flat()
      .filter((t) => t !== 'execute_code')
      .map((t) => `sqlite_${t}`),
  );
  let hasError = false;

  for (const [dir, expectedPartial] of Object.entries(EXPECTED_PARTIAL_BY_DIR) as Array<
    [TestDirectory, string]
  >) {
    const entries = TEST_FILES.filter((t) => t.directory === dir);
    const toolsInDir = new Set(entries.flatMap((t) => t.tools));
    const expectedTools =
      dir === 'test-codemode' ? new Set(['sqlite_execute_code']) : allGroupTools;

    const missing = [...expectedTools].filter((t) => !toolsInDir.has(t));
    const extra = [...toolsInDir].filter((t) => !expectedTools.has(t));
    const wrongPartials = entries
      .filter((t) => t.contentPartial !== expectedPartial)
      .map((t) => `${t.filename} (${t.contentPartial ?? 'none'} !== ${expectedPartial})`);
    const groupAndDupIssues = checkEntryGroupAndDuplicates(dir, entries, groupsRecord);
    const diskIssues = checkOnDiskParity(dir, entries);

    if (
      missing.length > 0 ||
      extra.length > 0 ||
      wrongPartials.length > 0 ||
      groupAndDupIssues.length > 0 ||
      diskIssues.length > 0
    ) {
      hasError = true;
      console.log(`\nDirectory ${dir} audit FAILED:`);
      for (const m of missing) console.log(`  Missing tool: ${m}`);
      for (const e of extra) console.log(`  Extra tool: ${e}`);
      for (const w of wrongPartials) console.log(`  Taxonomy mismatch: ${w}`);
      for (const g of groupAndDupIssues) console.log(`  Group/Duplicate/Doc issue: ${g}`);
      for (const d of diskIssues) console.log(`  On-disk parity issue: ${d}`);
    } else {
      console.log(
        `Directory ${dir}: OK (${entries.length} files, ${toolsInDir.size} tools, partial=${expectedPartial})`,
      );
    }
  }

  const pathIssues = checkPathNeutrality(TEST_DIR);
  if (pathIssues.length > 0) {
    hasError = true;
    console.log(`\nPath neutrality audit FAILED (${String(pathIssues.length)} file(s)):`);
    for (const issue of pathIssues.slice(0, 20)) {
      console.log(`  ${issue}`);
    }
    if (pathIssues.length > 20) {
      console.log(`  ... and ${String(pathIssues.length - 20)} more`);
    }
  } else {
    console.log('Path neutrality (test-server/): OK (0 hardcoded user paths)');
  }

  if (hasError) {
    process.exitCode = 1;
  }
}

runAudit();
