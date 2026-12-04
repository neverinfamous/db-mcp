# Monitoring Group

Tools for observing database runtime metrics, health, and configurations.

## Core Capabilities

- **Metrics**: `sqlite_wal_size`, `sqlite_memory_usage`, `sqlite_database_stats`
- **Locks**: `sqlite_active_locks`
- **Configuration**: `sqlite_pragma_compile_options`

## Best Practices

1. **Locks**: Use `sqlite_active_locks` when debugging `SQLITE_BUSY` or locking issues, especially in high-concurrency environments.
2. **WAL Size**: Use `sqlite_wal_size` to ensure the Write-Ahead Log is not growing unbounded. A continuously growing WAL file may indicate long-running read transactions blocking checkpoints. You can pass an optional `database` parameter to check the WAL size of attached databases (defaults to 'main').
3. **Memory Usage**: Monitor `sqlite_memory_usage` when working with very large datasets or large cache sizes. You can pass an optional `database` parameter to check a specific attached database (defaults to 'main').
4. **Compile Options**: Use `sqlite_pragma_compile_options` with the `filter` parameter to check for specific capabilities (e.g., `THREADSAFE` or `FTS5`) without pulling the full ~50+ option list.
5. **Database Stats**: Use `sqlite_database_stats` to get general database statistics and compilation info. You can pass an optional `database` parameter to check a specific attached database (defaults to 'main').
