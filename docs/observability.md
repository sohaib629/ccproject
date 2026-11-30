# Observability (Prometheus + Grafana)

Optional, **local-only** monitoring for the Docker Compose stack. It adds metrics to the API, a Prometheus server that
collects them, alert rules, and a Grafana dashboard. It is **not deployed to Kubernetes** and plain `docker compose up`
does not start it, so the live site is unaffected.

## Why

The DigitalOcean node alerts and uptime check ([`monitoring/setup-alerts.sh`](../monitoring/setup-alerts.sh)) say whether
the machines and site are up. They cannot say what the *application* is doing: how many requests fail, how slow they are,
whether sales are being rejected, or whether the database pool is exhausted. These metrics answer that.

## What reaches the live site

Only the API code: the `/metrics` endpoint and the counters. It is not under `/api`, so the Gateway and nginx never route
it publicly; inside the cluster it exposes counts and timings only, no user data. Prometheus and Grafana run only in
Docker Compose, so no production data is collected (running them on DigitalOcean would add cost). Deploying them to the
cluster is possible follow-up work.

## Start and stop

```bash
# one-time: a password for Grafana's "admin" user (secrets/ is git-ignored, like the other local secrets)
openssl rand -hex 16 | tr -d '\r\n' > secrets/grafana_admin_password.txt   # no trailing newline or Windows \r: you cannot type those at the login

docker compose --profile monitoring up -d --build --wait    # start everything + monitoring
docker compose --profile monitoring down                     # stop everything (plain "down" leaves monitoring running)
```

| What | Where | Login |
|---|---|---|
| Grafana dashboard "StockSync overview" | http://localhost:3001 | `admin` + the password above |
| Prometheus (queries, targets, alerts) | http://localhost:9090 | none (bound to 127.0.0.1 only) |
| Raw API metrics | http://localhost:3000/metrics | none, not under `/api`, never routed publicly |

Prometheus keeps 7 days of data in the `prometheus-data` volume. Images are pinned (`prom/prometheus:v3.5.0`,
`grafana/grafana:11.6.0`).

## Metrics

Collected every 15 s from `GET /metrics` (served by [`backend/src/routes/metrics.js`](../backend/src/routes/metrics.js),
defined in [`backend/src/lib/metrics.js`](../backend/src/lib/metrics.js) and [`backend/src/db.js`](../backend/src/db.js)).

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `http_requests_total` | counter | method, route, status_class | API requests (`/health`, `/ready`, `/api/health`, `/metrics` excluded) |
| `http_request_duration_seconds` | histogram | method, route, status_class | time to answer a request |
| `stocksync_sales_completed_total` | counter | | sales committed to the database |
| `stocksync_sales_failed_total` | counter | code | sales rejected, by API error code (e.g. `OUT_OF_STOCK`) or `INTERNAL` |
| `stocksync_restocks_completed_total` | counter | | supplier deliveries committed |
| `stocksync_adjustments_completed_total` | counter | | manual stock adjustments committed |
| `stocksync_transfers_total` | counter | state | transfer steps: requested, dispatched, received, cancelled |
| `stocksync_db_pool_connections` | gauge | state (total, idle) | DB pool connections open / idle |
| `stocksync_db_pool_waiting_requests` | gauge | | requests queued for a DB connection |
| `stocksync_db_pool_max_connections` | gauge | | pool limit (`DB_POOL_MAX`) |

Plus the default Node.js process metrics (memory, CPU, event loop).

**Rules the code follows**
- Business counters increase only **after the database transaction commits**, so a rolled-back operation is never counted.
- Labels are **low-cardinality only**: method, route *template* (`/api/transfers/:id/dispatch`, never the real URL),
  status class (`2xx`, `4xx`, `5xx`), and a fixed list of error codes. No IDs, emails, URLs or SQL, so nothing private
  leaks into metrics and the number of series stays small.
- Requests that match no route are labelled `unmatched`; 401s answered by the router before a route matches also show as
  `unmatched`.

## Dashboard

Provisioned from [`monitoring/grafana/provisioning/`](../monitoring/grafana/provisioning/) when Grafana starts (read-only
in the UI; edit the JSON file to change it). Colour meaning is consistent: **green** = success, **orange** = rejected by
the API (4xx), **red** = server fault (5xx), **blue/purple** = neutral quantities. Axes start at 0.

| Section | Panels |
|---|---|
| API traffic | API status, requests/s, alerts firing, 5xx error rate, p95 latency, requests/s by status, error rate %, latency p50/p95 |
| Business activity | sales per minute (completed vs failed), failed sales by reason, restocks and adjustments per minute |
| Transfers and database | transfers per minute by state, DB connections in use vs max, requests waiting for a DB connection |

Bars show events per minute and are exact while the API keeps running (one minute is dropped after an API restart).
Latency is estimated from histogram buckets, so it is approximate. Error-rate and latency lines use a 5-minute window and
show a gap when there was no traffic, because there is nothing to measure.

## Alerts

Rules are in [`monitoring/prometheus/alerts.yml`](../monitoring/prometheus/alerts.yml). Firing alerts show in the
dashboard's **Alerts firing** tile and on http://localhost:9090/alerts. **No notifications are sent** (no email or chat):
that would need Alertmanager, which is out of scope for a local demo.

| Alert | Fires when | Severity |
|---|---|---|
| `StockSyncApiDown` | Prometheus cannot scrape the API for 1 min | critical |
| `StockSyncHighServerErrorRate` | at least 5 server errors **and** over 5% of requests, over 5 min, for 2 min | critical |
| `StockSyncHighLatency` | p95 over 1 s with at least 20 requests, over 5 min, for 5 min | warning |
| `StockSyncDbPoolSaturated` | requests queued for a DB connection for 2 min | warning |

The minimum-traffic conditions stop one stray error (which is "100%" of a quiet period) or one slow request from raising
an alarm. The 1 s latency threshold sits far above the measured local baseline (most routes p95 10-35 ms, login about
240 ms because of bcrypt).

### How the alerts were tested

1. **Unit tests** replay fake metric history and check what fires and when, including the cases that must *not* fire (a
   restart under a minute, one stray error, a few errors on a busy API, slow requests at very low traffic, a short queue).
   They also fail if a rule is broken (checked by changing a threshold):
   ```bash
   docker run --rm -v "$PWD/monitoring/prometheus:/p" --entrypoint promtool prom/prometheus:v3.5.0 test rules /p/alerts.test.yml
   docker run --rm -v "$PWD/monitoring/prometheus:/p" --entrypoint promtool prom/prometheus:v3.5.0 check rules /p/alerts.yml
   ```
2. **Live drills** on the local stack, each reaching *firing* and clearing afterwards:

   | Drill | Result |
   |---|---|
   | `docker compose stop api` | API down: pending, then firing at about 2 min |
   | `docker compose stop db` while sending requests | server errors firing; latency firing after about 9.5 min; API down correctly did **not** fire (the process is up) |
   | `docker compose stop db` with 20 parallel requests | DB pool saturated firing |

## Known limits

- Requests the client abandons before the response finishes are not counted.
- While the database is down each request waits about 5 s (pool timeout) before failing, so clients that give up sooner
  are not counted: the error rate can look lower than reality.
- A flood of 4xx responses dilutes the 5xx share, and one small endpoint failing can stay under 5% of total traffic.
- Counts and latency are Prometheus estimates over time windows; exact figures are in the database (History page).
- Alerts are visible only in Prometheus and Grafana; nobody is notified. If Prometheus itself is down, nothing fires.
- Failed restocks and adjustments are not counted by error code (only sales are).
- Each bar covers one dashboard interval: one minute up to about 24 hours of range, longer on wider ranges (a 7-day view
  is about 7 minutes per bar), so on long ranges "per minute" panels show the count for that whole interval.
- Not wired into CI or Kubernetes.

## Files

| Path | Purpose |
|---|---|
| `backend/src/lib/metrics.js`, `backend/src/db.js` | metric definitions |
| `backend/src/middleware/httpMetrics.js` | request count and latency |
| `backend/src/routes/metrics.js` | `GET /metrics` |
| `compose.yaml` | `prometheus` and `grafana` services (profile `monitoring`) |
| `monitoring/prometheus/prometheus.yml` | scrape config |
| `monitoring/prometheus/alerts.yml`, `alerts.test.yml` | alert rules and their unit tests |
| `monitoring/grafana/provisioning/` | Grafana data source and dashboard |
| `backend/test/metrics.test.js`, `httpMetrics.test.js`, `businessMetrics.test.js`, `transferMetrics.test.js`, `monitoringConfig.test.js` | backend tests for the metrics, dashboard, alert rules and compose config |
