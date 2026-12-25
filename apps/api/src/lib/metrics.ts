import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from "prom-client";

/** Process, per-route latency, per-dependency health and worker metrics. One registry per process. */
export function createMetrics() {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  const httpDuration = new Histogram({
    name: "http_request_duration_seconds",
    help: "HTTP request duration",
    labelNames: ["method", "route", "status_code"],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });
  const dependencyUp = new Gauge({
    name: "dependency_up",
    help: "1 if the last call to the dependency succeeded",
    labelNames: ["dependency"],
    registers: [registry],
  });
  const dependencyLatency = new Histogram({
    name: "dependency_latency_seconds",
    help: "Latency of calls to a dependency",
    labelNames: ["dependency"],
    buckets: [0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 30],
    registers: [registry],
  });

  /** Times a call to a dependency and records whether it worked. answered: an error that is a proper answer, such as "not found". */
  async function track<T>(dependency: string, fn: () => Promise<T>, answered: (err: unknown) => boolean = () => false): Promise<T> {
    const end = dependencyLatency.startTimer({ dependency });
    try {
      const result = await fn();
      dependencyUp.set({ dependency }, 1);
      return result;
    } catch (err) {
      dependencyUp.set({ dependency }, answered(err) ? 1 : 0);
      throw err;
    } finally {
      end();
    }
  }

  const feedFetches = new Counter({
    name: "feed_fetches_total",
    help: "Feed fetches by outcome (ok, unchanged, failed)",
    labelNames: ["status"],
    registers: [registry],
  });
  const items = new Counter({ name: "feed_items_total", help: "New items stored from feeds", registers: [registry] });
  const matches = new Counter({ name: "vendor_matches_total", help: "Items that named a watched vendor", registers: [registry] });
  const judged = new Counter({
    name: "matches_judged_total",
    help: "Matches judged, by verdict (incident, possible, mention) and judge (claude, rules)",
    labelNames: ["verdict", "by"],
    registers: [registry],
  });
  const deliveries = new Counter({
    name: "webhook_deliveries_total",
    help: "Alert webhook deliveries by outcome (sent, retry, failed)",
    labelNames: ["status"],
    registers: [registry],
  });
  const llmCalls = new Counter({
    name: "llm_calls_total",
    help: "Model calls by outcome (ok, failed)",
    labelNames: ["status"],
    registers: [registry],
  });
  const queueBacklog = new Gauge({
    name: "job_queue_backlog",
    help: "Work waiting for the worker, by queue (feeds, scans, judging, deliveries)",
    labelNames: ["queue"],
    registers: [registry],
  });
  const workerLastLoop = new Gauge({
    name: "worker_last_loop_timestamp_seconds",
    help: "Unix time the worker last completed a poll",
    registers: [registry],
  });

  return { registry, httpDuration, track, feedFetches, items, matches, judged, deliveries, llmCalls, queueBacklog, workerLastLoop };
}

export type Metrics = ReturnType<typeof createMetrics>;
