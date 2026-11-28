# db-mcp Agent Skills

This directory contains AI agent skills (`agentskills.io` / SEP-2640) for operating `db-mcp` safely with SQLite, OpenTelemetry, and Datadog.

## Bundled vs. Repository-Only Skills

| Skill | npm Packaged (`package.json`) | Ownership | Description |
| --- | --- | --- | --- |
| **`sqlite`** | Yes (`skills/sqlite`) | Repo-owned (`db-mcp`) | SQLite & `db-mcp` production standards: WAL mode, `STRICT` tables, `foreign_keys=ON`, `trusted_schema=OFF`, WASM vs. Native capabilities, `sqlite_execute_code`, and `ALLOWED_IO_ROOTS` sandbox rules. |
| **`opentelemetry`** | Yes (`skills/opentelemetry`) | Repo-owned (`db-mcp`) | OpenTelemetry OTLP traces/metrics/logs (`http.request.method`, `db.system.name`, `gen_ai.*`), `sqlite://metrics`, `--metrics-export prometheus`, `ALLOWED_HOSTS`, and `stderr` stdio JSON framing. |
| **`datadog`** | Repository-only | Synced upstream | Datadog `pup` CLI, OpenMetrics v2 scraping, dashboard backups, and containerized Agent hardening (stripped of upstream dev/eval artifacts). |

## Installation

Copy the desired skill folders into your AI assistant's skills directory (Antigravity, Cursor, Claude Code, etc.):

```bash
cp -r skills/sqlite <your-agent-skills-directory>/
cp -r skills/opentelemetry <your-agent-skills-directory>/
cp -r skills/datadog <your-agent-skills-directory>/
```

```powershell
Copy-Item -Recurse skills/sqlite <your-agent-skills-directory>/
Copy-Item -Recurse skills/opentelemetry <your-agent-skills-directory>/
Copy-Item -Recurse skills/datadog <your-agent-skills-directory>/
```
