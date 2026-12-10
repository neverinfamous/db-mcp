import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_TOOL_GROUPS, TOOL_GROUPS, WASM_WINDOW_TOOLS } from '../../src/filtering/tool-constants.ts';
import { createSqliteAdapter } from '../../src/adapters/sqlite/sqlite-adapter.ts';
import { createNativeSqliteAdapter } from '../../src/adapters/sqlite-native/native-sqlite-adapter.ts';
import { TEST_FILES } from './test-manifest.ts';
import { TestDirectory } from './lib/types.ts';
import {
  ALLOWED_NON_MANIFEST_FILES,
  CONTENT_DIR,
  EXPECTED_PARTIAL_BY_DIR,
  INSTRUCTIONS_MD_DIR,
  TEST_DIR,
  groupManifestByDirectory,
  renderCoordinatorContent,
  renderEntryMarkdown,
  validateManifestEntries,
  validateToolGroupsIntegrity,
  validateWasmWindowParity,
} from './lib/generator-core.ts';

function checkEntryDocsAndPartials(entries: typeof TEST_FILES): string[] {
  const issues: string[] = [];

  for (const entry of entries) {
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
  }

  return issues;
}

export function checkOnDiskParity(
  dir: TestDirectory,
  entries: typeof TEST_FILES,
  groupsForDir: Map<string, string[]>,
): string[] {
  const issues: string[] = [];
  const dirPath = path.join(TEST_DIR, dir);
  const expectedFiles = new Set(entries.map((e) => e.filename));

  if (!fs.existsSync(dirPath)) {
    return [`Missing directory on disk: ${dirPath}`];
  }

  for (const entry of entries) {
    const filePath = path.join(dirPath, entry.filename);
    if (!fs.existsSync(filePath)) {
      issues.push(`Missing generated file on disk: ${dir}/${entry.filename}`);
      continue;
    }
    if (
      entry.contentPartial &&
      !fs.existsSync(path.join(CONTENT_DIR, entry.contentPartial))
    ) {
      continue;
    }
    let expectedContent: string;
    try {
      expectedContent = renderEntryMarkdown(entry);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      issues.push(`Failed to render ${dir}/${entry.filename}: ${msg}`);
      continue;
    }
    const onDisk = fs.readFileSync(filePath, 'utf-8');
    if (onDisk !== expectedContent) {
      issues.push(`Stale generated checklist on disk: ${dir}/${entry.filename}`);
    }
  }

  for (const extraDoc of ALLOWED_NON_MANIFEST_FILES) {
    const docPath = path.join(dirPath, extraDoc);
    if (!fs.existsSync(docPath)) {
      issues.push(`Missing guide/coordinator file on disk: ${dir}/${extraDoc}`);
      continue;
    }
    if (extraDoc === 'coordinator-workflow.md') {
      const onDisk = fs.readFileSync(docPath, 'utf-8');
      const expectedCoordinator = renderCoordinatorContent(dir, groupsForDir);
      if (onDisk !== expectedCoordinator) {
        issues.push(`Stale generated coordinator on disk: ${dir}/${extraDoc}`);
      }
    }
  }

  for (const onDisk of fs.readdirSync(dirPath).sort((a, b) => a.localeCompare(b))) {
    if (!onDisk.endsWith('.md')) {
      issues.push(`Stray non-markdown artifact on disk: ${dir}/${onDisk}`);
      continue;
    }
    if (!expectedFiles.has(onDisk) && !ALLOWED_NON_MANIFEST_FILES.has(onDisk)) {
      issues.push(`Orphan markdown file on disk: ${dir}/${onDisk}`);
    }
  }

  return issues;
}

export function checkUnusedPartials(): string[] {
  if (!fs.existsSync(CONTENT_DIR)) return [];
  const referenced = new Set(
    TEST_FILES.map((e) => e.contentPartial).filter((p): p is string => Boolean(p)),
  );
  const issues: string[] = [];
  for (const file of fs.readdirSync(CONTENT_DIR).sort((a, b) => a.localeCompare(b))) {
    if (file.endsWith('.md') && !referenced.has(file)) {
      issues.push(`Unused content partial in test-server/scripts/content/: ${file}`);
    }
  }
  return issues;
}

const HARDCODED_PATH_EXTS = new Set([
  '.md',
  '.ts',
  '.mts',
  '.cts',
  '.js',
  '.mjs',
  '.cjs',
  '.sql',
  '.json',
  '.yaml',
  '.yml',
  '.ps1',
  '.sh',
]);
const HARDCODED_USER_PATH_RE =
  /(?:[A-Za-z]:[\\/]+Users[\\/]+|\/Users\/[A-Za-z0-9._-]+\/|\/home\/[A-Za-z0-9._-]+\/)/i;

/** Recursively collects auditable files under a root directory. */
function collectFilesForPathAudit(dir: string, out: string[]): void {
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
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

export function checkLiveAdapterParity(allGroupToolsWithCodemode: Set<string>): string[] {
  const issues: string[] = [];
  const wasmTools = createSqliteAdapter().getToolDefinitions();
  const nativeTools = createNativeSqliteAdapter().getToolDefinitions();

  const seenNative = new Set<string>();
  for (const tool of nativeTools) {
    if (seenNative.has(tool.name)) {
      issues.push(`Duplicate live Native tool registration: ${tool.name}`);
    }
    seenNative.add(tool.name);
    if (!allGroupToolsWithCodemode.has(tool.name)) {
      issues.push(`Live Native tool '${tool.name}' missing from TOOL_GROUPS`);
    } else {
      const bare = tool.name.startsWith('sqlite_') ? tool.name.slice(7) : tool.name;
      const expectedList = TOOL_GROUPS[tool.group];
      if (!expectedList?.includes(bare)) {
        issues.push(
          `Live Native tool '${tool.name}' group '${tool.group}' mismatches TOOL_GROUPS`,
        );
      }
    }
  }
  for (const expected of allGroupToolsWithCodemode) {
    if (!seenNative.has(expected)) {
      issues.push(`TOOL_GROUPS tool '${expected}' missing from live NativeSqliteAdapter`);
    }
  }

  const wasmWindowFullNames = new Set<string>(WASM_WINDOW_TOOLS.map((w) => `sqlite_${w}`));
  const expectedWasmTools = new Set<string>();
  for (const [group, tools] of Object.entries(TOOL_GROUPS)) {
    if (group === 'transactions') continue;
    for (const t of tools) {
      if (group === 'text' && t.startsWith('fts_')) continue;
      if (group === 'geo' && t.startsWith('spatialite_')) continue;
      if (group === 'stats' && t.startsWith('window_')) continue;
      expectedWasmTools.add(`sqlite_${t}`);
    }
  }
  for (const w of wasmWindowFullNames) {
    expectedWasmTools.add(w);
  }

  const seenWasm = new Set<string>();
  for (const tool of wasmTools) {
    if (seenWasm.has(tool.name)) {
      issues.push(`Duplicate live WASM tool registration: ${tool.name}`);
    }
    seenWasm.add(tool.name);
    if (!expectedWasmTools.has(tool.name)) {
      issues.push(`Unexpected live WASM tool '${tool.name}' outside expected WASM set`);
    } else if (wasmWindowFullNames.has(tool.name)) {
      if (tool.group !== 'stats') {
        issues.push(`Live WASM window tool '${tool.name}' must belong to group 'stats' (got '${tool.group}')`);
      }
    } else {
      const bare = tool.name.slice(7);
      if (!TOOL_GROUPS[tool.group]?.includes(bare)) {
        issues.push(
          `Live WASM tool '${tool.name}' group '${tool.group}' mismatches TOOL_GROUPS`,
        );
      }
    }
  }
  for (const expected of expectedWasmTools) {
    if (!seenWasm.has(expected)) {
      issues.push(`Expected WASM tool '${expected}' missing from live SqliteAdapter`);
    }
  }

  return issues;
}

function runAudit(): void {
  const groupsRecord = TOOL_GROUPS as Record<string, string[]>;
  const allGroupToolsWithCodemode = new Set(
    Object.values(TOOL_GROUPS)
      .flat()
      .map((t) => `sqlite_${t}`),
  );
  const allGroupTools = new Set(
    Object.values(TOOL_GROUPS)
      .flat()
      .filter((t) => t !== 'execute_code')
      .map((t) => `sqlite_${t}`),
  );
  const groupedManifest = groupManifestByDirectory(TEST_FILES);
  const manifestIssues = [
    ...validateToolGroupsIntegrity(groupsRecord, ALL_TOOL_GROUPS),
    ...validateManifestEntries(TEST_FILES, groupsRecord),
    ...validateWasmWindowParity(TOOL_GROUPS.stats),
    ...checkLiveAdapterParity(allGroupToolsWithCodemode),
  ];
  let hasError = false;

  if (manifestIssues.length > 0) {
    hasError = true;
    console.log('\nManifest integrity audit FAILED:');
    for (const issue of manifestIssues) console.log(`  ${issue}`);
  }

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
    const docAndPartialIssues = checkEntryDocsAndPartials(entries);
    const diskIssues = checkOnDiskParity(
      dir,
      entries,
      groupedManifest.get(dir) ?? new Map<string, string[]>(),
    );

    if (
      missing.length > 0 ||
      extra.length > 0 ||
      wrongPartials.length > 0 ||
      docAndPartialIssues.length > 0 ||
      diskIssues.length > 0
    ) {
      hasError = true;
      console.log(`\nDirectory ${dir} audit FAILED:`);
      for (const m of missing) console.log(`  Missing tool: ${m}`);
      for (const e of extra) console.log(`  Extra tool: ${e}`);
      for (const w of wrongPartials) console.log(`  Taxonomy mismatch: ${w}`);
      for (const g of docAndPartialIssues) console.log(`  Doc/Partial issue: ${g}`);
      for (const d of diskIssues) console.log(`  On-disk parity issue: ${d}`);
    } else {
      console.log(
        `Directory ${dir}: OK (${entries.length} files, ${toolsInDir.size} tools, partial=${expectedPartial})`,
      );
    }
  }

  const unusedPartials = checkUnusedPartials();
  if (unusedPartials.length > 0) {
    hasError = true;
    console.log('\nContent partial audit FAILED:');
    for (const issue of unusedPartials) console.log(`  ${issue}`);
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

function parseCliArgs(argv: readonly string[]): void {
  let endOfOptions = false;
  for (const arg of argv) {
    if (!endOfOptions && arg === '--') {
      endOfOptions = true;
      continue;
    }
    throw new Error(`Unknown argument: '${arg}'. dynamic-audit.ts accepts no flags or positional arguments.`);
  }
}

const isEntrypoint = (): boolean => {
  const entryArg = process.argv[1];
  if (entryArg === undefined) return false;
  const resolvedEntry = path.resolve(entryArg);
  const currentFile = fileURLToPath(import.meta.url);
  return process.platform === 'win32'
    ? resolvedEntry.toLowerCase() === currentFile.toLowerCase()
    : resolvedEntry === currentFile;
};

if (isEntrypoint()) {
  try {
    parseCliArgs(process.argv.slice(2));
    runAudit();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
  }
}
