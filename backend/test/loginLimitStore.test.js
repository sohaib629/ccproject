// The shared login limit store: uses Redis, falls back to memory without it.
// The last test needs a real Redis and is skipped unless REDIS_TEST_URL is set.
const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PASSWORD ??= "unused";
process.env.JWT_SECRET ??= "test-only-secret-that-is-long-enough-0123456789";
process.env.LOG_LEVEL ??= "silent";
const { createLoginLimitStore, FallbackStore } = require("../src/lib/loginLimitStore");

const options = { windowMs: 60_000 };

/** A stand-in for Redis that can be switched off. */
function fakeRedis() {
  const counts = new Map();
  const fake = {
    up: true,
    check() {
      if (!fake.up) throw new Error("connection refused");
    },
    init() {},
    async increment(key) {
      fake.check();
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return { totalHits: counts.get(key), resetTime: new Date(Date.now() + 60_000) };
    },
    async decrement(key) {
      fake.check();
      counts.set(key, (counts.get(key) ?? 0) - 1);
    },
    async resetKey(key) {
      fake.check();
      counts.delete(key);
    },
  };
  return fake;
}

test("two replicas using the same Redis share one count", async (t) => {
  const redis = fakeRedis();
  const a = new FallbackStore(redis);
  const b = new FallbackStore(redis);
  a.init(options);
  b.init(options);
  t.after(() => { a.fallback.shutdown(); b.fallback.shutdown(); });

  for (let i = 0; i < 5; i++) await a.increment("ip");
  assert.equal((await b.increment("ip")).totalHits, 6);
});

test("while Redis is down each replica keeps counting in memory", async (t) => {
  const redis = fakeRedis();
  const store = new FallbackStore(redis);
  store.init(options);
  t.after(() => store.fallback.shutdown());

  for (let i = 0; i < 3; i++) await store.increment("ip");
  redis.up = false;
  // This replica's earlier attempts are not forgotten.
  assert.equal((await store.increment("ip")).totalHits, 4);
  await store.decrement("ip"); // e.g. a successful login: must not throw
  assert.equal((await store.increment("ip")).totalHits, 4);

  redis.up = true;
  assert.equal((await store.increment("ip")).totalHits, 4); // Redis again: its own 3 + 1
});

test("without a URL the library's in-memory store is used", () => {
  assert.equal(createLoginLimitStore(null).store, undefined);
});

test("real Redis: two stores share one count", { skip: !process.env.REDIS_TEST_URL }, async (t) => {
  const a = createLoginLimitStore(process.env.REDIS_TEST_URL);
  const b = createLoginLimitStore(process.env.REDIS_TEST_URL);
  a.store.init(options);
  b.store.init(options);
  t.after(() => {
    for (const s of [a, b]) {
      s.store.fallback.shutdown();
      s.close();
    }
  });
  await new Promise((resolve) => setTimeout(resolve, 500)); // let both connect

  const key = `test-${process.pid}-${Date.now()}`;
  for (let i = 0; i < 5; i++) await a.store.increment(key);
  assert.equal((await b.store.increment(key)).totalHits, 6);
  await b.store.decrement(key);
  assert.equal((await a.store.increment(key)).totalHits, 6);
  assert.equal(a.store.degraded, false);
  await a.store.resetKey(key);
});
