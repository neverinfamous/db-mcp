CREATE TABLE temp_table (id INT);
CREATE VIEW broken_view AS SELECT * FROM temp_table;
DROP TABLE temp_table;
