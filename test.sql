CREATE VIRTUAL TABLE t1 USING csv(filename='C:/Users/chris/Desktop/db-mcp/.agents/scratch/test.csv', header=no, schema='CREATE TABLE x(a, b, c, d, e, f)');
PRAGMA table_info(t1);
