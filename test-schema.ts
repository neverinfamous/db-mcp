import { createJsonCollectionTool } from './src/adapters/sqlite/tools/json-helpers/write.ts';
const mockAdapter = {
  executeReadQuery: async () => ({ rows: [] }),
  executeWriteQuery: async (sql) => { console.log('SQL:', sql); return {}; }
};
const tool = createJsonCollectionTool(mockAdapter as any);
tool.handler({
  tableName: 'products',
  indexes: [
    { path: '$.name' },
    { path: '$.category', name: 'idx_category' }
  ]
}, {} as any).then(res => console.log('RESULT:', JSON.stringify(res, null, 2))).catch(e => console.log('ERROR:', e));
