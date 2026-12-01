// PostgreSQL connection pool plus a transaction helper.
const { Pool, types } = require("pg");
const config = require("./config");
const logger = require("./lib/logger");
const { client: promClient, register } = require("./lib/metrics");

// BIGINT (e.g. stock_movements.id) arrives as a string by default because it can
// exceed JavaScript's safe integer range. Our ids never get near 2^53, so parse
// them as numbers.
types.setTypeParser(types.builtins.INT8, (value) => Number.parseInt(value, 10));

const pool = new Pool({
  host: config.db.host,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  database: config.db.database,
  max: config.db.poolMax,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  application_name: `stocksync-api@${config.instance}`, // visible in pg_stat_activity
});

// An idle client can error if the database restarts (e.g. the postgres pod is
// rescheduled). Log it; the pool drops that client and opens a fresh one later.
pool.on("error", (err) => {
  logger.error({ err }, "idle PostgreSQL client error");
});

// Pool gauges for Prometheus, read from the pool at scrape time. "in use" = total - idle.
new promClient.Gauge({
  name: "stocksync_db_pool_connections",
  help: "Open DB connections in this API pod's pool, by state (total or idle)",
  labelNames: ["state"],
  registers: [register],
  collect() {
    this.set({ state: "total" }, pool.totalCount);
    this.set({ state: "idle" }, pool.idleCount);
  },
});

new promClient.Gauge({
  name: "stocksync_db_pool_waiting_requests",
  help: "Requests queued waiting for a free DB connection (non-zero means the pool is saturated)",
  registers: [register],
  collect() {
    this.set(pool.waitingCount);
  },
});

new promClient.Gauge({
  name: "stocksync_db_pool_max_connections",
  help: "Configured maximum size of this pod's DB pool (DB_POOL_MAX)",
  registers: [register],
  collect() {
    this.set(config.db.poolMax);
  },
});

/**
 * Run `work(client)` inside a single database transaction.
 * Commits if `work` resolves, rolls back if it throws, and always releases the
 * client back to the pool. All stock changes and their audit rows go through
 * this, so they commit together or not at all.
 */
async function withTransaction(work) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackErr) {
      logger.error({ err: rollbackErr }, "rollback failed");
    }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  pool,
  query: (text, params) => pool.query(text, params),
  withTransaction,
};
