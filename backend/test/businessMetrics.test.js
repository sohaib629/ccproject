// Business metrics move only after the database commits.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("./helpers/setup");
const { register } = require("../src/lib/metrics");

let server, api, staffDT, staffNY, MBA;

before(async () => {
  await h.resetDatabase();
  server = await h.startServer();
  api = h.apiClient(server.baseUrl);
  [staffDT, staffNY] = await Promise.all([api.login("staff.dt@stocksync.dev"), api.login("staff.ny@stocksync.dev")]);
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

const sell = (quantity, token = staffDT) =>
  api.post("/api/sales", { token, body: { storeId: MBA.storeId, productId: MBA.productId, quantity } });
const failed = (code) => value("stocksync_sales_failed_total", { code });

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

test("failed sales are counted by error code, and successes are not", async () => {
  const [outOfStock, forbidden, badRequest] = await Promise.all(["OUT_OF_STOCK", "FORBIDDEN", "BAD_REQUEST"].map(failed));

  assert.equal((await sell(50)).status, 409); // not enough units
  assert.equal((await sell(1, staffNY)).status, 403); // another store's staff
  assert.equal((await sell(0)).status, 400); // invalid quantity
  assert.equal((await sell(1)).status, 201); // success: no failure counted

  assert.equal(await failed("OUT_OF_STOCK"), outOfStock + 1);
  assert.equal(await failed("FORBIDDEN"), forbidden + 1);
  assert.equal(await failed("BAD_REQUEST"), badRequest + 1);
  const { values } = await register.getSingleMetric("stocksync_sales_failed_total").get();
  assert.deepEqual(values.map((v) => v.labels.code).sort(), ["BAD_REQUEST", "CONSTRAINT_VIOLATION", "FORBIDDEN", "INTERNAL", "NOT_FOUND", "OUT_OF_STOCK", "PRODUCT_INACTIVE", "WRONG_LOCATION_TYPE"]); // the pre-created codes only: no new label from these requests
});

test("DB pool gauge reports total and idle connections", async () => {
  await h.sql("SELECT 1"); // make sure the pool has opened at least one connection
  const total = await value("stocksync_db_pool_connections", { state: "total" });
  const idle = await value("stocksync_db_pool_connections", { state: "idle" });
  assert.ok(total >= 1, `expected an open connection, got ${total}`);
  assert.ok(idle >= 0 && idle <= total, `idle ${idle} must be within total ${total}`);
});

test("DB pool gauges report the configured maximum and queued requests", async () => {
  assert.equal(await value("stocksync_db_pool_max_connections"), h.config.db.poolMax);
  assert.equal(await value("stocksync_db_pool_waiting_requests"), 0, "nothing is queued when the API is idle");
});

test("a committed restock counts; a rejected one (store, not the distribution centre) does not", async () => {
  const staffWH = await api.login("staff.wh@stocksync.dev");
  const wh = await h.ids("WH", "CON-PS5-SLIM");
  const before = await value("stocksync_restocks_completed_total");

  const ok = await api.post("/api/restocks", {
    token: staffWH, body: { storeId: wh.storeId, productId: wh.productId, quantity: 4 },
  });
  assert.equal(ok.status, 201);
  assert.equal(await value("stocksync_restocks_completed_total"), before + 1);

  const rejected = await api.post("/api/restocks", {
    token: staffDT, body: { storeId: MBA.storeId, productId: MBA.productId, quantity: 4 },
  });
  assert.equal(rejected.status, 409); // WRONG_LOCATION_TYPE
  assert.equal(await value("stocksync_restocks_completed_total"), before + 1);
});

test("a committed adjustment counts; a rejected one (staff may not adjust) does not", async () => {
  const managerDT = await api.login("manager.dt@stocksync.dev");
  const body = { storeId: MBA.storeId, productId: MBA.productId, change: 1, reason: "Metrics test" };
  const before = await value("stocksync_adjustments_completed_total");

  assert.equal((await api.post("/api/adjustments", { token: managerDT, body })).status, 201);
  assert.equal(await value("stocksync_adjustments_completed_total"), before + 1);

  assert.equal((await api.post("/api/adjustments", { token: staffDT, body })).status, 403);
  assert.equal(await value("stocksync_adjustments_completed_total"), before + 1);
});
