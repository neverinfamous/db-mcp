import Database from 'better-sqlite3';
const db = new Database('data/test.db');
db.exec(`
  DROP TABLE IF EXISTS test_check_comments;
  CREATE TABLE test_check_comments (
    id INTEGER CHECK(id > 0 /* CHECK (id < 10) */),
    col1 TEXT,
    col2 TEXT DEFAULT 'CHECK (col2=1)',
    CONSTRAINT table_check CHECK (length(col1) > 0 -- inline check
    )
  );
`);
db.close();
