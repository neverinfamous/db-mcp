# db-mcp (SQLite MCP Server)

## Quick Access

| Purpose            | Action                     |
| ------------------ | -------------------------- |
| Health check       | `server_health` tool       |
| Live server health | `sqlite://health` resource |
| Server info        | `server_info` tool         |
| Database schema    | `sqlite://schema` resource |
| Tool help          | `sqlite://help` resource   |

## Built-in Tools

`server_info`, `server_health`, `list_adapters` (plus `sqlite_execute_code` unless excluded via `-codemode` / `-all`).

## Help Resources

Read `sqlite://help` for gotchas and critical usage patterns.
Read `sqlite://help/{group}` for group-specific tool reference (core, json, text, stats, vector, geo, admin, transactions, introspection, migration, schema, performance, monitoring).
Only help resources for your enabled tool groups are registered (except when `codemode` is enabled alone, which registers all 13 group help resources for Code Mode discovery).
