CREATE TABLE complex_check (
  id INTEGER,
  val INTEGER,
  CONSTRAINT chk1 CHECK (val > 0 /* block comment */ AND val < 100 -- line comment
  )
);
