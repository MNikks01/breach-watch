import { createServer } from "node:http";
import pino from "pino";
import { loadConfig } from "./config.js";
import { initErrorTracking } from "./lib/errors.js";
import { closeServer, installShutdown } from "./lib/lifecycle.js";
import { createMetrics } from "./lib/metrics.js";
import { migrate } from "./lib/migrate.js";
import { createPool } from "./lib/pool.js";
import { AlertRepository } from "./modules/alerts/repository.js";
import { deliver } from "./modules/alerts/webhook.js";
import { FeedRepository } from "./modules/feeds/repository.js";
import { runFeed } from "./modules/feeds/service.js";
import { ClaudeLlm, noLlm } from "./modules/judge/claude.js";
import { runJudge } from "./modules/judge/service.js";
import { VendorRepository } from "./modules/vendors/repository.js";

const config = loadConfig();
const log = pino({ level: config.LOG_LEVEL });
initErrorTracking({ dsn: config.SENTRY_DSN, environment: config.APP_ENV, release: config.GIT_SHA });
const pool = createPool(config, log, "breach-watch-worker");
await migrate(pool);
const metrics = createMetrics();
const stop = new AbortController();
const feeds = new FeedRepository(pool);
const alerts = new AlertRepository(pool);
const vendors = new VendorRepository(pool);
const llm = config.ANTHROPIC_API_KEY
  ? new ClaudeLlm(config.ANTHROPIC_API_KEY, config.MODEL, config.LLM_TIMEOUT_MS, config.ANTHROPIC_BASE_URL)
  : noLlm;
if (!llm.enabled) log.warn("ANTHROPIC_API_KEY is not set: matches are judged by rules");
const fetch = { timeoutMs: config.FETCH_TIMEOUT_MS, maxBytes: config.FETCH_MAX_BYTES, allowPrivate: config.ALLOW_PRIVATE_URLS };
const feedDeps = { repo: feeds, metrics, log, fetch };
const judgeDeps = { repo: alerts, llm, metrics, log, maxAttempts: config.JOB_MAX_ATTEMPTS, signal: stop.signal };
const deliveryDeps = { repo: alerts, metrics, log, fetch };
// Leases outlive the slowest job: a fetch, or a model call with the SDK's 2 retries.
const feedLeaseMs = config.FETCH_TIMEOUT_MS + 60_000;
const judgeLeaseMs = config.LLM_TIMEOUT_MS * 3 + 30_000;

let lastLoop = Date.now();

const health = createServer((req, res) => {
  void (async () => {
    if (req.url === "/metrics") {
      res.writeHead(200, { "content-type": metrics.registry.contentType }).end(await metrics.registry.metrics());
      return;
    }
    if (req.url !== "/healthz") return void res.writeHead(404).end();
    // Unhealthy if the loop has not polled for a minute (or 20 poll intervals, if longer).
    const stalled = Date.now() - lastLoop > Math.max(60_000, config.POLL_INTERVAL_MS * 20);
    res.writeHead(stalled ? 503 : 200, { "content-type": "application/json" }).end(JSON.stringify({ status: stalled ? "stalled" : "ok" }));
  })();
});
health.listen(config.WORKER_PORT, config.HOST);

const inFlight = new Set<Promise<void>>();
let loopDone: Promise<void> = Promise.resolve();
installShutdown(log, config.SHUTDOWN_TIMEOUT_MS, [
  // Stop claiming and let in-flight jobs finish; an interrupted one is claimed again when its lease runs out.
  async () => {
    stop.abort();
    await loopDone;
    await Promise.allSettled(inFlight);
  },
  () => closeServer(health),
  () => pool.end(),
]);

function start(p: Promise<void>, what: object) {
  const tracked = p
    .catch((err: unknown) => log.error({ err, ...what }, "job failed; it is retried after its lease"))
    .finally(() => {
      inFlight.delete(tracked);
      wake();
    });
  inFlight.add(tracked);
}

let wake = () => {};
let lastBacklog = 0;

async function tick() {
  let claimed = 0;
  const free = () => config.WORKER_CONCURRENCY - inFlight.size;
  // Deliveries first: an alert is waiting to reach someone. Then judging, then fetching.
  for (const j of free() > 0 ? await alerts.claimDeliveries(free(), feedLeaseMs) : []) {
    start(deliver(j, deliveryDeps), { deliveryId: j.id });
    claimed++;
  }
  for (const j of free() > 0 ? await alerts.claimJudging(free(), judgeLeaseMs) : []) {
    start(runJudge(j, judgeDeps), { matchId: j.id });
    claimed++;
  }
  for (const j of free() > 0 ? await feeds.claim(free(), feedLeaseMs) : []) {
    start(runFeed(j, feedDeps), { feedId: j.id });
    claimed++;
  }
  // A vendor that was added or changed is checked against recent items, one at a time, in this loop.
  if (inFlight.size < config.WORKER_CONCURRENCY) {
    const scanned = await feeds.scanOne(config.BACKFILL_DAYS, 5_000);
    if (scanned) {
      metrics.matches.inc(scanned.matched);
      claimed += 1;
    }
  }
  if (Date.now() - lastBacklog >= config.POLL_INTERVAL_MS) {
    lastBacklog = Date.now();
    const [due, backlog, scans] = await Promise.all([feeds.backlog(), alerts.backlog(), vendors.pendingScans()]);
    metrics.queueBacklog.set({ queue: "feeds" }, due);
    metrics.queueBacklog.set({ queue: "judging" }, backlog.judging);
    metrics.queueBacklog.set({ queue: "deliveries" }, backlog.deliveries);
    metrics.queueBacklog.set({ queue: "scans" }, scans);
  }
  return claimed;
}

async function loop() {
  while (!stop.signal.aborted) {
    let claimed = 0;
    try {
      claimed = await tick();
    } catch (err) {
      log.error({ err }, "worker tick failed");
    }
    lastLoop = Date.now();
    metrics.workerLastLoop.set(lastLoop / 1000);
    if (claimed > 0 && inFlight.size < config.WORKER_CONCURRENCY) continue;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        stop.signal.removeEventListener("abort", done);
        wake = () => {};
        resolve();
      };
      const timer = setTimeout(done, config.POLL_INTERVAL_MS);
      stop.signal.addEventListener("abort", done);
      wake = done;
    });
  }
}

loopDone = loop();
await loopDone;
