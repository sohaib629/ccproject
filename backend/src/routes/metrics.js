// Prometheus scrape endpoint. Not under /api and no auth, like /health: the Gateway
// and nginx only route /api/*, so it is never reachable from the internet.
const { Router } = require("express");
const { register } = require("../lib/metrics");

const router = Router();

router.get("/metrics", async (_req, res) => {
  res.set("Content-Type", register.contentType);
  res.send(await register.metrics());
});

module.exports = router;
