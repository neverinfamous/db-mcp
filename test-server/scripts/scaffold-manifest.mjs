// Run via: pnpm exec tsx test-server/scripts/scaffold-manifest.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parseCliArgs(argv) {
    let endOfOptions = false;
    for (const arg of argv) {
        if (!endOfOptions && arg === '--') {
            endOfOptions = true;
            continue;
        }
        throw new Error(
            `Unknown or unexpected argument: ${arg}. Usage: pnpm exec tsx test-server/scripts/scaffold-manifest.mjs`,
        );
    }
}

let parseOk = true;
try {
    parseCliArgs(process.argv.slice(2));
} catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
    parseOk = false;
}

if (parseOk) {
const { TOOL_GROUPS } = await import('../../src/filtering/tool-constants.ts');
const { EXPECTED_PARTIAL_BY_DIR } = await import('./lib/generator-core.ts');

const PER_GROUP_DIRS = ['test-usability', 'test-advanced', 'test-tool-groups'];
const SUITE_SPECS = PER_GROUP_DIRS.map((directory) => ({
    directory,
    contentPartial: EXPECTED_PARTIAL_BY_DIR[directory],
}));

const newFiles = [];
for (const [group, tools] of Object.entries(TOOL_GROUPS)) {
    if (group === 'codemode') continue; // Handled specially

    // Chunk tools into groups of 2 and group parts by directory per group (aligned with test-manifest.ts)
    const chunkSize = 2;
    for (const spec of SUITE_SPECS) {
        let part = 1;
        for (let i = 0; i < tools.length; i += chunkSize) {
            const chunk = tools.slice(i, i + chunkSize).map(t => `sqlite_${t}`);
            newFiles.push({
                filename: `${spec.directory}-${group}-part${part}.md`,
                directory: spec.directory,
                group: group,
                tools: chunk,
                contentPartial: spec.contentPartial
            });
            part++;
        }
    }
}

newFiles.push({
    filename: `test-codemode-codemode-part1.md`,
    directory: "test-codemode",
    group: "codemode",
    tools: TOOL_GROUPS.codemode.map((t) => `sqlite_${t}`),
    contentPartial: EXPECTED_PARTIAL_BY_DIR['test-codemode']
});

for (const [group, tools] of Object.entries(TOOL_GROUPS)) {
    if (group === 'codemode') continue;
    const chunkSize = 2;
    let part = 1;
    for (let i = 0; i < tools.length; i += chunkSize) {
        const chunk = tools.slice(i, i + chunkSize).map(t => `sqlite_${t}`);
        newFiles.push({
            filename: `test-usability-direct-${group}-part${part}.md`,
            directory: "test-usability-direct",
            group: group,
            tools: chunk,
            contentPartial: EXPECTED_PARTIAL_BY_DIR['test-usability-direct']
        });
        part++;
    }
}

const content = `import { TestFileEntry } from './lib/types.ts';\n\nexport const TEST_FILES: TestFileEntry[] = ${JSON.stringify(newFiles, null, 2)};\n`;

fs.writeFileSync(path.join(__dirname, 'test-manifest.ts'), content);
console.log('test-manifest.ts scaffolded.');
}
