// The monitoring files (dashboard, alert rules, Compose services) must stay consistent with the API's metrics.
// No database needed. A renamed metric would otherwise leave a blank panel or a dead alert without any error.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
require("./helpers/setup"); // sets the environment and loads src/db.js, which registers the DB pool gauges
const { register } = require("../src/lib/metrics");

const root = path.resolve(__dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const dashboardPath = "monitoring/grafana/provisioning/dashboards/stocksync.json";
const dashboard = JSON.parse(read(dashboardPath));
const alertsText = read("monitoring/prometheus/alerts.yml");
const composeText = read("compose.yaml").replace(/\r\n/g, "\n"); // Windows checkouts (autocrlf) use CRLF

/** Metric names (our own http_* and stocksync_*) used in a piece of PromQL; histogram suffixes mapped to the base name. */
const metricsIn = (text) =>
  new Set((text.match(/\b(?:http|stocksync)_[a-z_]+/g) ?? []).map((n) => n.replace(/_(bucket|count|sum)$/, "")));

const exprs = dashboard.panels.flatMap((p) => (p.targets ?? []).map((t) => t.expr));

test("every metric used by the dashboard and the alert rules is exported by the API", async () => {
  const exported = new Set((await register.getMetricsAsJSON()).map((m) => m.name));
  const used = new Set([...metricsIn(exprs.join("\n")), ...metricsIn(alertsText)]);
  assert.ok(used.size >= 10, `expected to find the dashboard's metrics, found ${used.size}`);
  for (const name of used) assert.ok(exported.has(name), `"${name}" is used in monitoring/ but the API does not export it`);
});

test("the dashboard is valid: unique panel ids, a fixed uid, and the provisioned data source", () => {
  assert.equal(dashboard.uid, "stocksync-overview");
  const ids = dashboard.panels.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, "panel ids must be unique");
  assert.ok(exprs.length >= 10 && exprs.every((e) => typeof e === "string" && e.trim()), "every panel query must be non-empty");
  assert.match(read("monitoring/grafana/provisioning/datasources/prometheus.yml"), /uid:\s*prometheus\b/);
  for (const p of dashboard.panels.filter((p) => p.type !== "row")) assert.equal(p.datasource?.uid, "prometheus", p.title);
});

test("every alert rule has a duration, a severity and a summary", () => {
  const rules = alertsText.split(/^\s*- alert:/m).slice(1);
  assert.equal(rules.length, 4, "expected the 4 documented alert rules");
  for (const r of rules) {
    assert.match(r, /^\s*StockSync\w+/, "alert names start with StockSync");
    assert.match(r, /^\s*for:\s*\d+m/m, `missing "for:" in ${r.split("\n")[0]}`);
    assert.match(r, /^\s*severity:\s*(critical|warning)/m);
    assert.match(r, /^\s*summary:/m);
  }
});

test("Prometheus loads the alert file that Compose mounts", () => {
  assert.match(read("monitoring/prometheus/prometheus.yml"), /rule_files:\s*\n\s*- \/etc\/prometheus\/alerts\.yml/);
  assert.match(composeText, /\.\/monitoring\/prometheus\/alerts\.yml:\/etc\/prometheus\/alerts\.yml:ro/);
});

/** The text of one top-level service in compose.yaml. */
const service = (name) => composeText.match(new RegExp(`^  ${name}:\\n(?:(?:    .*|\\s*)\\n)+`, "m"))?.[0] ?? "";

for (const name of ["prometheus", "grafana"]) {
  test(`compose: ${name} is opt-in, pinned and only reachable from this machine`, () => {
    const block = service(name);
    assert.ok(block, `service ${name} not found in compose.yaml`);
    assert.match(block, /profiles:\s*\["monitoring"\]/, "must stay behind the monitoring profile (plain `docker compose up` must not start it)");
    const image = block.match(/image:\s*(\S+)/)?.[1] ?? "";
    assert.match(image, /:v?\d+\.\d+/,`image "${image}" must be pinned to a version`);
    const ports = [...block.matchAll(/^\s+- "(\d[^"]*)"/gm)].map((m) => m[1]);
    assert.ok(ports.length >= 1, "expected a published port");
    for (const p of ports) assert.ok(p.startsWith("127.0.0.1:"), `port "${p}" must be bound to 127.0.0.1 (no login on this UI)`);
  });
}
