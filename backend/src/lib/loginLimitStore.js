// Where the login rate limiter keeps its counts.
//
// With REDIS_URL set, every API replica shares one count in Redis. Each replica
// also keeps its own count in memory and uses that while Redis is unreachable,
// so a Redis outage weakens the limit to "per replica" but never blocks logins.
//
// The limit itself (how many attempts, which window, what counts) is set where
// the limiter is created, in routes/auth.js.
const { MemoryStore } = require("express-rate-limit");
const { RedisStore } = require("rate-limit-redis");
const { createClient } = require("redis");
const logger = require("./logger");

const COMMAND_TIMEOUT_MS = 500;
const PREFIX = "stocksync:login:";

/** Reject if Redis is connected but not answering, so a login never hangs on it. */
function withTimeout(promise) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("Redis command timed out")), COMMAND_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

class FallbackStore {
  // Tells express-rate-limit that counts are not private to this process.
  localKeys = false;

  constructor(primary, fallback = new MemoryStore()) {
    this.primary = primary;
    this.fallback = fallback;
    this.degraded = false;
  }

  init(options) {
    this.fallback.init(options);
    // May fail if Redis is not up yet; the first successful command recovers.
    Promise.resolve(this.primary.init(options)).catch((err) => this.markDown(err));
  }

  async increment(key) {
    // Counted in memory every time, so the fallback already has this replica's
    // history at the moment Redis goes away.
    const local = await this.fallback.increment(key);
    try {
      const shared = await this.primary.increment(key);
      this.markUp();
      return shared;
    } catch (err) {
      this.markDown(err);
      return local;
    }
  }

  async decrement(key) {
    await this.fallback.decrement(key);
    try {
      await this.primary.decrement(key);
    } catch (err) {
      this.markDown(err);
    }
  }

  async resetKey(key) {
    await this.fallback.resetKey(key);
    try {
      await this.primary.resetKey(key);
    } catch (err) {
      this.markDown(err);
    }
  }

  // Log changes of state only, not every request during an outage.
  markDown(err) {
    if (this.degraded) return;
    this.degraded = true;
    logger.warn({ err: err.message }, "Redis unavailable: login limit is counted per replica");
  }

  markUp() {
    if (!this.degraded) return;
    this.degraded = false;
    logger.info("Redis available again: login limit is shared across replicas");
  }
}

/** Returns { store, close }. Without a URL, store is undefined (the library's in-memory default). */
function createLoginLimitStore(redisUrl) {
  if (!redisUrl) return { store: undefined, close: () => {} };

  const client = createClient({
    url: redisUrl,
    disableOfflineQueue: true, // fail at once while disconnected, do not queue
    socket: {
      connectTimeout: 1000,
      reconnectStrategy: (retries) => Math.min(retries * 200, 5000),
    },
  });
  // Without a listener an "error" event would crash the process.
  client.on("error", (err) => logger.debug({ err: err.message }, "Redis connection error"));
  client.connect().catch(() => {});

  const primary = new RedisStore({
    prefix: PREFIX,
    sendCommand: (...command) => withTimeout(client.sendCommand(command)),
  });

  const close = () => {
    if (client.isOpen) client.destroy();
  };
  return { store: new FallbackStore(primary), close };
}

module.exports = { createLoginLimitStore, FallbackStore };
