// Redis configured but unreachable: login still works and the limit still applies.
process.env.REDIS_URL = "redis://127.0.0.1:1"; // nothing listens on port 1

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("./helpers/setup");
const { closeLoginLimitStore } = require("../src/routes/auth");

let server, api;

before(async () => {
  await h.resetDatabase();
  server = await h.startServer();
  api = h.apiClient(server.baseUrl);
});

after(async () => {
  closeLoginLimitStore();
  await server.close();
});

const attempt = (password) => api.post("/api/auth/login", { body: { email: "staff.dt@stocksync.dev", password } });

test("login works, and the 11th attempt after 10 wrong passwords is refused", async () => {
  assert.equal((await attempt("StockSync!2026")).status, 200);
  for (let i = 0; i < 10; i++) {
    assert.equal((await attempt("wrong-password")).status, 401);
  }
  const blocked = await attempt("wrong-password");
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error.code, "TOO_MANY_ATTEMPTS");
});
