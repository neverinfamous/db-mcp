import { QueryError } from './src/utils/errors/index.ts';
const err = new QueryError("Error: filename 'foo' does not exist.", 'DB_QUERY_FAILED');
console.log(JSON.stringify({ code: err.code, category: err.category, responseCategory: err.toResponse().category }));
