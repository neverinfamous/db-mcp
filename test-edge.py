import sqlite3
conn = sqlite3.connect('data/backup_edge.db')
conn.execute('CREATE TABLE test_edge (id INTEGER PRIMARY KEY, attach TEXT, detach TEXT, pragma TEXT)')
conn.execute('INSERT INTO test_edge (attach) VALUES ("test")')
conn.commit()
conn.close()
