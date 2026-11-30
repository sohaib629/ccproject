// Records request count and latency for Prometheus (see lib/metrics.js for the label policy).
const { httpRequestsTotal, httpRequestDuration } = require("../lib/metrics");

// Probes and scrapes would drown out real traffic (and Prometheus would count its own scrapes).
const SKIP = new Set(["/health", "/ready", "/api/health", "/metrics"]);

function httpMetrics(req, res, next) {
  // Express also serves these as /Health or /health/ (case-insensitive, trailing slash allowed).
  if (SKIP.has(req.path.toLowerCase().replace(/\/+$/, ""))) return next();
  const end = httpRequestDuration.startTimer();
  // baseUrl + route path = full template, e.g. /api/products/:id (req.route.path alone is just "/:id").
  // Express resets req.baseUrl after the router returns (and errors answer from the central handler),
  // so record the template at the moment Express assigns req.route. No match
  // (404, or rejected by a router-level auth check) => "unmatched".
  let route = "unmatched";
  let matched;
  Object.defineProperty(req, "route", {
    configurable: true,
    get: () => matched,
    set(value) {
      matched = value;
      // baseUrl keeps the caller's spelling and Express matches case-insensitively; our mount paths are all lowercase.
      if (value) route = req.baseUrl.toLowerCase() + value.path;
    },
  });
  // shortcut: a request aborted by the client never fires "finish", so it is not counted; add a "close" handler if that matters.
  res.on("finish", () => {
    const labels = { method: req.method, route, status_class: `${Math.floor(res.statusCode / 100)}xx` };
    end(labels);
    httpRequestsTotal.inc(labels);
  });
  next();
}

module.exports = httpMetrics;
