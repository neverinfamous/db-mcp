import { TOOL_GROUPS } from '../../src/filtering/tool-constants.ts';
import { TEST_FILES } from './test-manifest.ts';

const requiredDirectories = [
  'test-advanced',
  'test-usability',
  'test-tool-groups',
  'test-usability-direct'
];

function runAudit() {
  const allValidTools = new Set(Object.values(TOOL_GROUPS).flat().map(t => 'sqlite_' + t));
  
  for (const dir of requiredDirectories) {
    const toolsInDir = new Set(
      TEST_FILES.filter(t => t.directory === dir).flatMap(t => t.tools)
    );
    
    const missing = [...allValidTools].filter(t => !toolsInDir.has(t));
    if (missing.length > 0) {
      console.log(`\nDirectory ${dir} is missing coverage for:`);
      missing.forEach(m => console.log(`  - ${m}`));
    } else {
      console.log(`\nDirectory ${dir} covers all tools.`);
    }
  }
}

runAudit();
