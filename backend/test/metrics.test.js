// The registry exposes Prometheus text including default process metrics.
const test = require("node:test");
const assert = require("node:assert/strict");
const { register } = require("../src/lib/metrics");

test("registry renders default process metrics in Prometheus text format", async () => {
  const text = await register.metrics();
  assert.match(text, /^# HELP process_cpu_user_seconds_total/m);
  assert.match(text, /^# TYPE nodejs_eventloop_lag_seconds gauge/m);
  assert.equal(register.contentType.startsWith("text/plain"), true);
});

test("GET /metrics serves Prometheus text outside /api, without auth", async () => {
  const { startServer } = require("./helpers/setup");
  const server = await startServer();
  try {
    const res = await fetch(`${server.baseUrl}/metrics`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /^text\/plain/);
    assert.match(await res.text(), /^# TYPE process_cpu_user_seconds_total counter/m);
    // Under /api there is no metrics route, so it is a 404.
    assert.equal((await fetch(`${server.baseUrl}/api/metrics`)).status, 404);
  } finally {
    await server.close();
  }
});

test("labelled business counters exist at 0 from startup, so the first event is visible to rate()", async () => {
  const { values: failed } = await register.getSingleMetric("stocksync_sales_failed_total").get();
  assert.ok(failed.some((v) => v.labels.code === "OUT_OF_STOCK"));
  const { values: transfers } = await register.getSingleMetric("stocksync_transfers_total").get();
  for (const state of ["requested", "dispatched", "received", "cancelled"]) {
    assert.ok(transfers.some((v) => v.labels.state === state), state);
  }
});
