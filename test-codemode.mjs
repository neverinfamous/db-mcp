import { execSync } from 'child_process';
import { readFileSync, writeFileSync } from 'fs';

function executeCodeMode(query) {
  const request = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'sqlite_execute_code',
      arguments: { code: query }
    }
  };
  writeFileSync('test-req.json', JSON.stringify(request) + '\n');
  try {
    const out = execSync('node dist/cli.js start < test-req.json', { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    const lines = out.split('\n');
    for (const line of lines) {
      if (line.includes('"jsonrpc"')) {
        const parsed = JSON.parse(line);
        if (parsed.id === 1) return parsed.result.content[0].text;
      }
    }
  } catch(e) {
    console.error("Execution failed", e.message);
    if(e.stderr) console.error(e.stderr);
  }
}

async function runTests() {
  const q1 = `
    const res = await sqlite.stats.statsHypothesis({ table: "test_measurements", column: "temperature", testType: "ttest_one", expectedMean: 10 });
    return res;
  `;
  const out1 = executeCodeMode(q1);
  console.log("Hypo 1 (ttest_one):", out1);

  const q2 = `
    const res = await sqlite.stats.statsHypothesis({ table: "test_measurements", column: "temperature", column2: "humidity", testType: "ttest_two" });
    return res;
  `;
  const out2 = executeCodeMode(q2);
  console.log("Hypo 2 (ttest_two):", out2);

  const q3 = `
    const res = await sqlite.stats.windowRowNumber({ table: "test_measurements", partitionBy: "sensor_id", orderBy: "measured_at ASC" });
    return res;
  `;
  const out3 = executeCodeMode(q3);
  console.log("Window 1:", out3);

  const q4 = `
    const res = await sqlite.stats.statsHypothesis({ table: "zero_var", column: "col1", column2: "col2", testType: "ttest_two" });
    return res;
  `;
  const out4 = executeCodeMode(q4);
  console.log("Hypo Zero Var:", out4);

  const q5 = `
    const res = await sqlite.stats.windowRowNumber({ table: "test_measurements", orderBy: "measured_at ASC" });
    return res;
  `;
  const out5 = executeCodeMode(q5);
  console.log("Window No Part:", out5);
}

runTests();
