CREATE TABLE complex_check_2 (
  id INTEGER,
  val TEXT,
  CONSTRAINT chk1 CHECK (val = ')' /* block ) comment */ AND val != ')' -- line ) comment
  )
);
