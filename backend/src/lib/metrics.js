// Central Prometheus registry. Every metric is registered here so /metrics has one source.
const client = require("@prometheus-io/client");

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

// Business metrics. Incremented only after the service call returns, i.e. after COMMIT,
// so a rolled-back operation is never counted.
const salesCompletedTotal = new client.Counter({
  name: "stocksync_sales_completed_total",
  help: "Sales committed to the database",
  registers: [register],
});

const restocksCompletedTotal = new client.Counter({
  name: "stocksync_restocks_completed_total",
  help: "Supplier deliveries (restocks) committed to the database",
  registers: [register],
});

const adjustmentsCompletedTotal = new client.Counter({
  name: "stocksync_adjustments_completed_total",
  help: "Manual stock adjustments (corrections) committed to the database",
  registers: [register],
});

// `code` is the API's fixed error code (OUT_OF_STOCK, FORBIDDEN, ...) or INTERNAL: a short list from the code, never user data.
const salesFailedTotal = new client.Counter({
  name: "stocksync_sales_failed_total",
  help: "Sales rejected or failed (nothing committed), by error code",
  labelNames: ["code"],
  registers: [register],
});

// One counter for the whole transfer lifecycle; `state` is one of requested | dispatched | received | cancelled.
const transfersTotal = new client.Counter({
  name: "stocksync_transfers_total",
  help: "Transfer state changes committed to the database, by new state",
  labelNames: ["state"],
  registers: [register],
});

// Create the known label values at 0 so Prometheus sees 0 -> 1 on the first event (rate()/increase() miss a series' first increment).
// Every code recordSale (and the sale route's validation and DB-error mapping) can produce.
const SALE_FAILURE_CODES = ["OUT_OF_STOCK", "BAD_REQUEST", "NOT_FOUND", "FORBIDDEN", "WRONG_LOCATION_TYPE", "PRODUCT_INACTIVE", "CONSTRAINT_VIOLATION", "INTERNAL"];
for (const code of SALE_FAILURE_CODES) salesFailedTotal.inc({ code }, 0);
for (const state of ["requested", "dispatched", "received", "cancelled"]) transfersTotal.inc({ state }, 0);

module.exports = {
  client, register, httpRequestsTotal, httpRequestDuration, salesCompletedTotal, salesFailedTotal, transfersTotal,
  restocksCompletedTotal, adjustmentsCompletedTotal,
};
