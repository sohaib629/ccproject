// Business metrics move only after the database commits.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("./helpers/setup");
const { register } = require("../src/lib/metrics");

let server, api, staffDT, MBA;

before(async () => {
  await h.resetDatabase();
  server = await h.startServer();
  api = h.apiClient(server.baseUrl);
  staffDT = await api.login("staff.dt@stocksync.dev");
  MBA = await h.ids("DT", "LAP-MBA13-M4"); // seeded with 5 units at Downtown
});

after(async () => {
  await server.close();
});

/** Current value of a metric series (0 if it has not been created yet). */
async function value(name, labels = {}) {
  const { values } = await register.getSingleMetric(name).get();
  const series = values.find((v) => Object.entries(labels).every(([k, l]) => v.labels[k] === l));
  return series?.value ?? 0;
}

const sell = (quantity) =>
  api.post("/api/sales", { token: staffDT, body: { storeId: MBA.storeId, productId: MBA.productId, quantity } });

test("a committed sale increments sales_completed by exactly 1", async () => {
  const before = await value("stocksync_sales_completed_total");
  assert.equal((await sell(1)).status, 201);
  assert.equal(await value("stocksync_sales_completed_total"), before + 1);
});

test("a rolled-back sale (OUT_OF_STOCK) does not increment sales_completed", async () => {
  const before = await value("stocksync_sales_completed_total");
  assert.equal((await sell(50)).status, 409);
  assert.equal(await value("stocksync_sales_completed_total"), before);
});
