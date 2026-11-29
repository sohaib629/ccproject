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
