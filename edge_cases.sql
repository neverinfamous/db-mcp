CREATE TABLE IF NOT EXISTS test_edge_cases (id INTEGER PRIMARY KEY, text_col TEXT, blob_col BLOB, json_col JSON, num_col INTEGER, null_col TEXT);
INSERT INTO test_edge_cases (text_col, blob_col, json_col, num_col, null_col) VALUES (
  \ this is a very long string with a lot of words to test tokenizer limit and performance \,
  randomblob(100),
  \ "a": {"b": {"c": {"d": {"e": "laptop"}}}} \,
  1234567890,
  NULL
);
