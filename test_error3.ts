import { translateSqliteError } from './src/adapters/sqlite/query-executor.ts';
import { createModuleLogger } from './src/utils/logger/index.ts';

const log = createModuleLogger("TEST");
try {
  translateSqliteError(new Error("filename 'foo' does not exist"), "CREATE VIRTUAL TABLE...", "Write query", log);
} catch (err: any) {
  console.log(JSON.stringify({ code: err.code, category: err.category, responseCategory: err.toResponse().category }));
}
