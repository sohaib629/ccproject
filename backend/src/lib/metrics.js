// Central Prometheus registry. Every metric is registered here so /metrics has one source.
const client = require("prom-client");

const register = new client.Registry();

// Node process metrics: memory, CPU, event-loop lag, GC, open handles.
client.collectDefaultMetrics({ register });

// Labels are low-cardinality on purpose: method, route TEMPLATE (never the real URL, so no
// ids or emails), and status class. Do not add per-user or per-URL labels.
const labelNames = ["method", "route", "status_class"];

const httpRequestsTotal = new client.Counter({
  name: "http_requests_total",
  help: "HTTP requests handled, by method, route template and status class",
  labelNames,
  registers: [register],
});

const httpRequestDuration = new client.Histogram({
  name: "http_request_duration_seconds",
  help: "HTTP request latency in seconds, by method, route template and status class",
  labelNames,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [register],
});

module.exports = { client, register, httpRequestsTotal, httpRequestDuration };
