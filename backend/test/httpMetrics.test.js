// HTTP request metrics: counted by route template, no ids in labels, probes skipped.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("./helpers/setup");

let server, api, admin;

before(async () => {
  await h.resetDatabase();
  server = await h.startServer();
  api = h.apiClient(server.baseUrl);
  admin = await api.login("admin@stocksync.dev");
});

after(async () => {
  await server.close();
});

const scrape = async () => (await fetch(`${server.baseUrl}/metrics`)).text();

test("counts requests by method, route template and status class, with latency", async () => {
  await api.get("/api/products/999999", { token: admin }); // matched route, not found
  await api.get("/no/such/path/12345"); // no route matches
  const text = await scrape();
  assert.match(text, /http_requests_total\{method="GET",route="\/api\/products\/:id",status_class="4xx"\} [1-9]/);
  assert.match(text, /http_requests_total\{method="GET",route="unmatched",status_class="4xx"\} [1-9]/);
  assert.match(text, /http_request_duration_seconds_count\{method="GET",route="\/api\/products\/:id",status_class="4xx"\} [1-9]/);
  assert.match(text, /http_request_duration_seconds_bucket\{le="0\.005",method="GET"/);
});

test("the route label ignores the letter case of the URL", async () => {
  // Express matches routes case-insensitively, so a caller could otherwise mint a new label per spelling.
  await api.get("/API/Products/999999", { token: admin });
  await api.get("/api/pRoDuCtS/999999", { token: admin });
  const routes = [...(await scrape()).matchAll(/route="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(routes.includes("/api/products/:id"));
  assert.ok(!routes.some((r) => r !== r.toLowerCase()), `labels with capitals: ${routes.filter((r) => r !== r.toLowerCase())}`);
});

test("counts requests rejected by the JSON body parser", async () => {
  const count = async () => {
    const m = (await scrape()).match(/http_requests_total\{method="POST",route="unmatched",status_class="4xx"\} (\d+)/);
    return m ? Number(m[1]) : 0;
  };
  const before = await count();
  const res = await fetch(`${server.baseUrl}/api/sales`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${admin}` },
    body: "{not json",
  });
  assert.equal(res.status, 400);
  assert.equal(await count(), before + 1);
});

test("labels never contain ids or raw URLs", async () => {
  // Check only the route label values: the rest of the output is full of numbers
  // (memory, timings) that can contain any digit sequence by chance.
  const routes = [...(await scrape()).matchAll(/route="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(routes.length > 0);
  for (const route of routes) {
    assert.match(route, /^(unmatched|(\/(:?[a-z-]+))+)$/, `route label "${route}" is not a template`);
  }
});

test("health, readiness and metrics requests are not counted", async () => {
  for (const p of ["/health", "/ready", "/api/health", "/Health", "/health/", "/READY", "/metrics/"]) await fetch(server.baseUrl + p);
  const text = await scrape();
  for (const p of ["/health", "/ready", "/api/health", "/metrics"]) {
    assert.ok(!text.includes(`route="${p}"`), `${p} should not be in the HTTP metrics`);
  }
});
