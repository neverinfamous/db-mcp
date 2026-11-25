// Run via: pnpm exec tsx test-server/scripts/scaffold-manifest.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
import { TOOL_GROUPS } from '../../src/filtering/tool-constants.ts';

const SUITE_SPECS = [
    { directory: 'test-usability', contentPartial: 'test-usability-fuzzing.content.md' },
    { directory: 'test-advanced', contentPartial: 'test-advanced.content.md' },
    { directory: 'test-tool-groups', contentPartial: 'test-tool-groups.content.md' },
    { directory: 'test-usability-direct', contentPartial: 'test-usability-direct.content.md' },
];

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
    tools: ["sqlite_execute_code"],
    contentPartial: "test-codemode.content.md"
});

const content = `import { TestFileEntry } from './lib/types.js';\n\nexport const TEST_FILES: TestFileEntry[] = ${JSON.stringify(newFiles, null, 2)};\n`;

fs.writeFileSync(path.join(__dirname, 'test-manifest.ts'), content);
console.log('test-manifest.ts scaffolded.');
