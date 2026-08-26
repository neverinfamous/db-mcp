# db-mcp Observability Examples

This directory contains production-ready observability configurations and sidecar templates for monitoring `db-mcp` deployments using Prometheus, Grafana, Datadog, or OpenTelemetry.

---

## 📁 Included Files

| File | Purpose |
|---|---|
| [`prometheus.yml`](./prometheus.yml) | Minimal Prometheus scrape configuration targeting `db-mcp:3100` on `/metrics`. |
| [`datadog-labels.yml`](./datadog-labels.yml) | Docker Compose service template with Datadog OpenMetrics Autodiscovery labels. |
| [`grafana-dashboard.json`](./grafana-dashboard.json) | Ready-to-import Grafana overview dashboard definition. |
| [`docker-compose.monitoring.yml`](./docker-compose.monitoring.yml) | Optional Prometheus + Grafana sidecar stack for local or self-hosted monitoring. |

---

## 🚀 Quick Start: Monitoring Sidecar Stack

You can run a complete Prometheus and Grafana monitoring stack alongside `db-mcp` using Docker Compose.

### 1. Start db-mcp with the Monitoring Sidecar

Combine your base Docker Compose configuration with the monitoring overlay:

```bash
docker compose -f docker-compose.prod.yml -f examples/observability/docker-compose.monitoring.yml up -d
```

### 2. Access Dashboards

- **Prometheus UI**: [http://localhost:9090](http://localhost:9090) — Run PromQL queries and verify scrape targets under **Status** → **Targets**.
- **Grafana UI**: [http://localhost:3001](http://localhost:3001)
  - **Username**: `admin`
  - **Password**: `admin`

### 3. Add Prometheus Data Source in Grafana

1. In Grafana, navigate to **Connections** → **Data Sources** → **Add data source**.
2. Select **Prometheus**.
3. Set the Prometheus server URL to `http://prometheus:9090`.
4. Click **Save & test**.

---

## 📄 File Descriptions

### `prometheus.yml`

A minimal Prometheus scrape configuration:

```yaml
global:
  scrape_interval: 15s

scrape_configs:
  - job_name: 'db-mcp'
    metrics_path: '/metrics'
    static_configs:
      - targets: ['db-mcp:3100']
```

This instructs Prometheus to poll `db-mcp:3100/metrics` every 15 seconds.

---

### `datadog-labels.yml`

For environments monitored with Datadog Agent, attach these OpenMetrics Autodiscovery labels to the `db-mcp` container in your `docker-compose.yml`:

```yaml
services:
  db-mcp:
    image: neverinfamous/db-mcp:latest
    command: >
      --transport http --port 3100
      --metrics-export prometheus
      --audit-log /data/audit.db
      --audit-reads
    labels:
      com.datadoghq.ad.check_names: '["openmetrics"]'
      com.datadoghq.ad.init_configs: '[{}]'
      com.datadoghq.ad.instances: |-
        [{
          "openmetrics_endpoint": "http://%%host%%:3100/metrics",
          "namespace": "db_mcp",
          "metrics": ["db_mcp*", "gen_ai*", "nodejs*"],
          "send_monotonic_counter": true,
          "timeout": 10,
          "min_collection_interval": 15,
          "tags": ["service:db_mcp", "env:development"]
        }]
      com.datadoghq.ad.logs: |-
        [{
          "source": "db_mcp",
          "service": "db_mcp"
        }]
```

**Datadog Metric Mapping:**
- Prometheus counters ending in `_total` (such as `db_mcp_tool_calls_total`) are automatically mapped to Datadog monotonic count metrics (`db_mcp.db_mcp_tool_calls.count`).
- Metrics matching `gen_ai*` and `nodejs*` prefixes are collected under the `db_mcp` namespace.

---

### `grafana-dashboard.json`

A Grafana dashboard definition visualizing:
- **Tool Invocations & Error Rates**: Per-tool call volume and error counts over time.
- **Latency Percentiles**: P50, P95, and P99 latency graphs per tool.
- **Token Bandwidth**: Prompt (input) vs. Completion (output) token breakdown and tokens-per-call gauges.
- **Schema Cache Performance**: Cache hits, misses, evictions, and current item count.
- **HTTP Health & Runtime**: HTTP 4xx/5xx status counts, Node.js V8 heap usage, RSS memory, and active handles.

To import:
1. Go to **Dashboards** → **New** → **Import** in Grafana.
2. Upload `grafana-dashboard.json` or paste the JSON text.
3. Select your Prometheus data source and click **Import**.

---

### `docker-compose.monitoring.yml`

Launches Prometheus (`prom/prometheus:v3.13.2`) and Grafana (`grafana/grafana:12.6.1`) on a shared `db-mcp-net` bridge network with persistent volume storage:

```yaml
services:
  prometheus:
    image: prom/prometheus:v3.13.2
    volumes:
      - ./prometheus.yml:/etc/prometheus/prometheus.yml:ro
      - prometheus_data:/prometheus
    ports:
      - "127.0.0.1:9090:9090"
    restart: unless-stopped
    networks:
      - db-mcp-net

  grafana:
    image: grafana/grafana:12.6.1
    environment:
      - GF_SECURITY_ADMIN_PASSWORD=admin
      - GF_USERS_ALLOW_SIGN_UP=false
    volumes:
      - grafana_data:/var/lib/grafana
    ports:
      - "127.0.0.1:3001:3000"
    restart: unless-stopped
    networks:
      - db-mcp-net

volumes:
  prometheus_data:
  grafana_data:

networks:
  db-mcp-net:
    driver: bridge
```

---

## 🔗 Related Documentation

- [Observability Wiki Page](../../../db-mcp.wiki/Observability.md) — Complete metrics reference, OpenTelemetry integration, and architecture details.
- [Audit Trail Wiki Page](../../../db-mcp.wiki/Audit-Trail.md) — Audit logging, SystemDb schemas, and pre-mutation backups.
- [Docker Deployment Wiki Page](../../../db-mcp.wiki/Docker-Deployment.md) — Production container deployment patterns.
