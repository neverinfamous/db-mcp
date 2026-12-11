# db-mcp Observability Examples

This directory contains production-ready observability configurations and sidecar templates for monitoring `db-mcp` deployments using Prometheus, Grafana, Datadog, or OpenTelemetry.

---

## 📁 Included Files

| File | Purpose |
|---|---|
| [`docker-compose.monitoring.yml`](./docker-compose.monitoring.yml) | Self-hosted `db-mcp-monitoring` (`127.0.0.1:3120:3100`), Prometheus (`prom/prometheus:v3.16.0` on `127.0.0.1:9099:9090`), and Grafana (`grafana/grafana:13.4.0` on `127.0.0.1:3011:3000`) standalone dev stack with auto-provisioned datasource and dashboard. |
| [`prometheus.yml`](./prometheus.yml) | Prometheus scrape configuration targeting both host `db-mcp` stdio metrics listeners (`host.docker.internal:3130` for `adapter: 'native'` and `host.docker.internal:3121` for `adapter: 'wasm'` on `/metrics`, or `db-mcp:3100` for container-only scraping). |
| [`up.ps1`](./up.ps1) | Windows PowerShell launcher for WSL2 `docker-ce`: detects the WSL default gateway, passes it to `docker compose` as `WINDOWS_HOST_IP`, and runs `docker compose up -d` inside WSL (`-Build` to build the image). |
| [`datadog-labels.yml`](./datadog-labels.yml) | Docker Compose service template with Datadog OpenMetrics Autodiscovery labels. |
| [`grafana-dashboard.json`](./grafana-dashboard.json) | Pre-provisioned 13-panel Grafana overview dashboard (`db-mcp Overview`). |
| [`datadog-dashboard.json`](./datadog-dashboard.json) | Portable 21-widget Datadog overview dashboard synced via `scripts/upload-dashboard.mjs` / `scripts/backup-dashboard.mjs`. |
| [`provisioning/`](./provisioning/) | Grafana datasource (`prometheus.yml`) and dashboard provider (`dashboards.yml`) auto-provisioning configs. |
| [`scripts/`](../../scripts/) | Helper scripts for uploading (`upload-dashboard.mjs`) and backing up (`backup-dashboard.mjs`) the Datadog dashboard via `pup`. |

---

## 🚀 Quick Start: Monitoring Stack

You can run the complete `db-mcp-monitoring` + Prometheus + Grafana stack directly via Docker Compose:

### 1. Start the Monitoring Stack

```bash
docker network create unified-database-ecosystem-net 2>/dev/null || true
docker compose -f examples/observability/docker-compose.monitoring.yml up -d
```

### 2. Access Endpoints & Auto-Provisioned Dashboards

- **`db-mcp-monitoring` Health / Metrics**: [http://localhost:3120/health](http://localhost:3120/health) | [http://localhost:3120/metrics](http://localhost:3120/metrics)
- **Host Stdio `db-mcp` Metrics** *(when IDE runs `--transport stdio --port 3130 --metrics-export prometheus`)*: `http://localhost:3130/metrics` (`http://host.docker.internal:3130/metrics` from Docker; on WSL2 `docker-ce`, set `WINDOWS_HOST_IP` so `docker-compose.monitoring.yml` maps `host.docker.internal:${WINDOWS_HOST_IP:-host-gateway}`)
- **Prometheus UI**: [http://localhost:9099](http://localhost:9099) — Run PromQL queries and verify scrape targets under **Status** → **Targets**.
- **Grafana UI**: [http://localhost:3011](http://localhost:3011) (`admin` / `admin`)

> **WSL2 `docker-ce` hosts:** the host-gateway default (the Docker bridge address) cannot reach a Windows-side `db-mcp` listener on `:3130`. Before `docker compose up`, set `WINDOWS_HOST_IP` to the WSL default gateway (the Windows host as seen from WSL, from `ip route | awk '/default/{print $3}'`; it can change after a WSL restart). Run `.\examples\observability\up.ps1` (add `-Build` to build the image) to detect it and recreate the stack in one step, or set `WINDOWS_HOST_IP` yourself in the environment (or an untracked env file) before running `docker compose`. If `http://localhost:3011` or `:9099` is unreachable from Windows while the containers are healthy, check `netsh interface portproxy show all` for stale `127.0.0.1` rules on those ports (they shadow WSL localhost forwarding) and delete them from an elevated shell.
  - Both the **Prometheus** datasource (`http://prometheus:9090`) and the **`db-mcp Overview`** dashboard are **auto-provisioned** on startup via `./provisioning/`.
  - *(Browser cache tip: After upgrading Grafana container versions, press `Ctrl+Shift+R` if cached SPA panel chunks show `"Error loading: stat"`.)*

---

## 📄 File Descriptions

### `prometheus.yml`

Configures Prometheus (`:9099`) to poll `/metrics` every 15 seconds:

```yaml
global:
  scrape_interval: 15s

scrape_configs:
  - job_name: 'db-mcp'
    honor_labels: true
    metrics_path: '/metrics'
    static_configs:
      # Scrapes both host stdio /metrics listeners from Docker (native :3130 + WASM :3121).
      # Override with ['db-mcp:3100'] for container-only scraping.
      - targets: ['host.docker.internal:3130']
        labels:
          adapter: 'native'
      - targets: ['host.docker.internal:3121']
        labels:
          adapter: 'wasm'
```

---

### `datadog-labels.yml`

For environments monitored with Datadog Agent, attach these OpenMetrics Autodiscovery labels to the `db-mcp` container in your `docker-compose.yml`:

```yaml
services:
  db-mcp:
    image: writenotenow/db-mcp:latest
    command: >
      --transport http --port 3100 --server-host 0.0.0.0
      --metrics-export prometheus
      --no-auth-enforcement
      --allowed-io-roots /app/data
      --sqlite-native /app/data/database.db
      --audit-log /app/data/audit.db
      --audit-reads
    environment:
      - NODE_ENV=development # In production, set REDIS_URL (or FORCE_IN_MEMORY_RATE_LIMIT=true)
      - ALLOWED_HOSTS=localhost,127.0.0.1,db-mcp
      - MCP_ALLOW_INSECURE_NON_LOOPBACK=true # Dev-only; use MCP_AUTH_TOKEN or OAuth in production
    labels:
      tags.datadoghq.com/env: development
      tags.datadoghq.com/service: db-mcp
      tags.datadoghq.com/version: 6.1.0
      com.datadoghq.ad.check_names: '["openmetrics"]'
      com.datadoghq.ad.init_configs: '[{}]'
      com.datadoghq.ad.instances: |-
        [{
          "reported_hostname": "${DD_REPORTED_HOSTNAME:-db-mcp-host}",
          "openmetrics_endpoint": "http://db-mcp:3100/metrics",
          "namespace": "db_mcp",
          "metrics": ["db_mcp*", "gen_ai*", "nodejs*"],
          "max_returned_metrics": 10000,
          "send_monotonic_counter": true,
          "timeout": 10,
          "min_collection_interval": 15,
          "tags": ["service:db-mcp", "env:development"]
        }]
      com.datadoghq.ad.logs: |-
        [{
          "source": "db_mcp",
          "service": "db-mcp"
        }]
```

> **Note:** In `docker-compose.monitoring.yml`, a parallel 2-element Datadog Agent Autodiscovery v2 check targets both `"http://${WINDOWS_HOST_IP:-host.docker.internal}:3130/metrics"` (`adapter:native`) and `"http://${WINDOWS_HOST_IP:-host.docker.internal}:3121/metrics"` (`adapter:wasm`) with `"reported_hostname": "${DD_REPORTED_HOSTNAME:-db-mcp-host}"`, scraping live tool/token metrics from host IDEs running `db-mcp` in `stdio` mode (`--metrics-export prometheus --port 3130 --audit-log <path> --audit-reads`, plus optional WASM stdio on `:3121`). Do **not** pair Docker AD labels with a static `openmetrics.d/conf.yaml` file (duplicate scraping emits conflicting v1/v2 metrics). In production HTTP deployments, replace `--no-auth-enforcement` with `--oauth-enabled` (and add `/metrics` to `oauth.publicPaths` or configure scraper bearer auth).

**Host Validation, Audit Sync & Error Tracking:**
- Both HTTP mode and the stdio `/metrics` listener serve `text/plain; version=0.0.4; charset=utf-8` and enforce `Host` header validation (`ALLOWED_HOSTS`; `docker-compose.monitoring.yml` includes `db-mcp,db-mcp-monitoring,host.docker.internal,${WINDOWS_HOST_IP:-host.docker.internal}`, while stdio on `0.0.0.0` requires `MCP_ALLOW_UNAUTHENTICATED_METRICS=true` and auto-allows loopback, `host.docker.internal`, and RFC1918 IPv4 literals when `ALLOWED_HOSTS` is unset).
- Prometheus `/metrics` and `/health` bypass HTTP rate limiting; HTTP 4xx/5xx error tracking sits ahead of Host/auth/rate-limit middleware so all rejections count.
- Tool metrics always record read-scoped calls (even when `--audit-reads` is off) and inspect wrapped MCP payloads (`structuredContent`, `isError`, `<database_output>` JSON), while `SystemDb` `audit_logs` sync deduplicates local `requestId`s to prevent 2x double-counting.

**Datadog Metric Mapping:**
- Prometheus counters ending in `_total` (such as `db_mcp_tool_calls_total`) are automatically mapped to Datadog monotonic count metrics (`db_mcp.db_mcp_tool_calls.count`).
- Metrics matching `gen_ai*` and `nodejs*` prefixes are collected under the `db_mcp` namespace.

---

### `grafana-dashboard.json` & `datadog-dashboard.json`

- **`grafana-dashboard.json`** (auto-provisioned in Grafana `:3011`, 13 panels): Tool Call Rate, Error Rate & Success Ratio, P95 Execution Latency, GenAI Token Usage (`gen_ai_usage_prompt_tokens_total` vs. `gen_ai_usage_completion_tokens_total`), Schema Cache Hit Ratio, HTTP Errors by Status Code, Node.js Heap/RSS Memory, Tool Execution Time, Tool Errors by Category, Resource Read Volume (Bytes/s), HTTP Bandwidth (RX / TX), Redis Rate-Limit & Lua P95, and Node.js Active Handles/Requests & Server Info.
- **`datadog-dashboard.json`** (21 widgets across `Tool Performance`, `Token Analytics (gen_ai.*)`, and `Infrastructure`): Includes P50/P95/P99 latencies, cumulative tool execution time, categorized tool errors, weighted Avg Tokens/Call, resource read byte volume, HTTP RX/TX bandwidth, Redis connection/Lua P95/fallbacks/rejections, cache evictions/items, active handles & requests, and server uptime. Sync via `DD_DASHBOARD_ID=<id> node scripts/upload-dashboard.mjs`.

---

### `docker-compose.monitoring.yml`

Launches `db-mcp-monitoring` (`127.0.0.1:3120:3100`), Prometheus (`prom/prometheus:v3.16.0` on `127.0.0.1:9099:9090`), and Grafana (`grafana/grafana:13.4.0` on `127.0.0.1:3011:3000`) across `db-mcp-net` and `unified-database-ecosystem-net` with healthchecks and auto-provisioned Grafana resources (standalone local dev stack; do not combine with `docker-compose.prod.yml`).

---

## 🔗 Related Documentation

- [Observability Wiki Page](https://github.com/neverinfamous/db-mcp/wiki/Observability) — Complete metrics reference, OpenTelemetry integration, and architecture details.
- [Audit Trail Wiki Page](https://github.com/neverinfamous/db-mcp/wiki/Audit-Trail) — Audit logging, SystemDb schemas, and pre-mutation backups.
- [Docker Deployment Wiki Page](https://github.com/neverinfamous/db-mcp/wiki/Docker-Deployment) — Production container deployment patterns.
