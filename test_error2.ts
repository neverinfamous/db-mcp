import { QueryError } from './src/utils/errors/index.ts';
const err1 = new QueryError("Error: filename 'foo' does not exist.", 'DB_QUERY_FAILED');
console.log('err1:', err1.toResponse());

const err2 = new QueryError("Error: filename 'foo' does not exist.", 'FILE_NOT_FOUND');
console.log('err2:', err2.toResponse());
