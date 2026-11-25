// Run via: pnpm exec tsx test-server/scripts/scaffold-manifest.mjs
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
import { TOOL_GROUPS } from '../../src/filtering/tool-constants.ts';

const newFiles = [];
for (const [group, tools] of Object.entries(TOOL_GROUPS)) {
    if (group === 'codemode') continue; // Handled specially
    
    // Chunk tools into groups of 2 (aligned with test-manifest.ts)
    const chunkSize = 2;
    let part = 1;
    for (let i = 0; i < tools.length; i += chunkSize) {
        const chunk = tools.slice(i, i + chunkSize).map(t => `sqlite_${t}`);
        
        newFiles.push({
            filename: `test-usability-${group}-part${part}.md`,
            directory: "test-usability",
            group: group,
            tools: chunk,
            contentPartial: "test-usability-fuzzing.content.md"
        });
        newFiles.push({
            filename: `test-advanced-${group}-part${part}.md`,
            directory: "test-advanced",
            group: group,
            tools: chunk,
            contentPartial: "test-advanced.content.md"
        });
        newFiles.push({
            filename: `test-tool-groups-${group}-part${part}.md`,
            directory: "test-tool-groups",
            group: group,
            tools: chunk,
            contentPartial: "test-tool-groups.content.md"
        });
        newFiles.push({
            filename: `test-usability-direct-${group}-part${part}.md`,
            directory: "test-usability-direct",
            group: group,
            tools: chunk,
            contentPartial: "test-usability-direct.content.md"
        });
        part++;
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
