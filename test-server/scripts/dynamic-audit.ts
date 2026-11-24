import { TOOL_GROUPS } from '../../src/filtering/tool-constants.ts';
import { TEST_FILES } from './test-manifest.ts';
import { TestDirectory } from './lib/types.ts';

const EXPECTED_PARTIAL_BY_DIR: Record<TestDirectory, string> = {
  'test-codemode': 'test-codemode.content.md',
  'test-advanced': 'test-advanced.content.md',
  'test-tool-groups': 'test-tool-groups.content.md',
  'test-usability': 'test-usability-fuzzing.content.md',
  'test-usability-direct': 'test-usability-direct.content.md',
};

function runAudit() {
  const allGroupTools = new Set(
    Object.values(TOOL_GROUPS)
      .flat()
      .filter((t) => t !== 'execute_code')
      .map((t) => `sqlite_${t}`)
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

    if (missing.length > 0 || extra.length > 0 || wrongPartials.length > 0) {
      hasError = true;
      console.log(`\nDirectory ${dir} audit FAILED:`);
      if (missing.length > 0) {
        console.log('  Missing tools:');
        missing.forEach((m) => console.log(`    - ${m}`));
      }
      if (extra.length > 0) {
        console.log('  Extra tools:');
        extra.forEach((e) => console.log(`    - ${e}`));
      }
      if (wrongPartials.length > 0) {
        console.log('  Taxonomy / contentPartial mismatches:');
        wrongPartials.forEach((w) => console.log(`    - ${w}`));
      }
    } else {
      console.log(
        `Directory ${dir}: OK (${entries.length} files, ${toolsInDir.size} tools, partial=${expectedPartial})`
      );
    }
  }

  if (hasError) {
    process.exitCode = 1;
  }
}

runAudit();
