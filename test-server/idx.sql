CREATE TABLE idx_test (a INT); CREATE UNIQUE INDEX idx_expr ON idx_test (a, a+1);
