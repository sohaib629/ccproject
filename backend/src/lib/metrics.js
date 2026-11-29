// Central Prometheus registry. Every metric is registered here so /metrics has one source.
const client = require("prom-client");

const register = new client.Registry();

// Node process metrics: memory, CPU, event-loop lag, GC, open handles.
client.collectDefaultMetrics({ register });

module.exports = { client, register };
