// Transfer counters move once per committed state change, never on a failed attempt.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("./helpers/setup");
const { register } = require("../src/lib/metrics");

let server, api, tok, DT, NY, MBA;

before(async () => {
  await h.resetDatabase();
  server = await h.startServer();
  api = h.apiClient(server.baseUrl);
  tok = {
    managerDT: await api.login("manager.dt@stocksync.dev"),
    staffNY: await api.login("staff.ny@stocksync.dev"),
    staffDT: await api.login("staff.dt@stocksync.dev"),
  };
  const ids = await h.ids("DT", "LAP-MBA13-M4"); // 5 units at Downtown
  [DT, MBA] = [ids.storeId, ids.productId];
  NY = (await h.ids("NY", "LAP-MBA13-M4")).storeId;
});

after(async () => {
  await server.close();
});

/** Current value of stocksync_transfers_total{state} (0 if not created yet). */
async function count(state) {
  const { values } = await register.getSingleMetric("stocksync_transfers_total").get();
  return values.find((v) => v.labels.state === state)?.value ?? 0;
}

const request = (quantity) =>
  api.post("/api/transfers", {
    token: tok.staffNY, body: { productId: MBA, fromStoreId: DT, toStoreId: NY, quantity },
  });

test("requesting and dispatching a transfer each count once", async () => {
  const [requested0, dispatched0] = [await count("requested"), await count("dispatched")];
  const created = await request(1);
  assert.equal(created.status, 201);
  assert.equal(await count("requested"), requested0 + 1);
  assert.equal(await count("dispatched"), dispatched0, "dispatch has not happened yet");

  const dispatch = await api.post(`/api/transfers/${created.body.transfer.id}/dispatch`, { token: tok.managerDT });
  assert.equal(dispatch.status, 200);
  assert.equal(await count("dispatched"), dispatched0 + 1);
});

test("rejected requests and dispatches do not count", async () => {
  const [requested0, dispatched0] = [await count("requested"), await count("dispatched")];
  assert.equal((await request(0)).status, 400); // invalid quantity
  const created = await request(1);
  assert.equal(created.status, 201);
  // Staff may not dispatch (managers only) -> 403, nothing committed.
  const denied = await api.post(`/api/transfers/${created.body.transfer.id}/dispatch`, { token: tok.staffDT });
  assert.equal(denied.status, 403);
  assert.equal(await count("requested"), requested0 + 1, "only the valid request counted");
  assert.equal(await count("dispatched"), dispatched0);
});
