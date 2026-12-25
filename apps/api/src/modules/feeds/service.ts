import type { Logger } from "pino";
import { HttpError, request } from "../../lib/safe-http.js";
import { backoffMs } from "../../lib/retry.js";
import type { Metrics } from "../../lib/metrics.js";
import { FeedError, parseFeed } from "./parse.js";
import type { FeedJob, FeedRepository } from "./repository.js";

export interface FetchDeps {
  repo: FeedRepository;
  metrics: Metrics;
  log: Logger;
  fetch: { timeoutMs: number; maxBytes: number; allowPrivate: boolean };
}

/** Fetches one feed with a conditional GET, stores its new items and matches them. A failure only delays the next try. */
export async function runFeed(job: FeedJob, d: FetchDeps): Promise<void> {
  const headers: Record<string, string> = {
    accept: job.kind === "hibp" ? "application/json" : "application/rss+xml, application/atom+xml, application/xml, text/xml",
  };
  if (job.etag) headers["if-none-match"] = job.etag;
  if (job.lastModified) headers["if-modified-since"] = job.lastModified;
  try {
    const reply = await d.metrics.track(
      "feeds",
      () => request(job.url, { method: "GET", headers, ...d.fetch }),
      (e) => e instanceof HttpError && !e.retryable,
    );
    const items = reply.status === 304 ? [] : parseFeed(job.kind, reply.body);
    const header = (h: string | string[] | undefined) => (typeof h === "string" ? h.slice(0, 200) : null);
    const cache =
      reply.status === 304
        ? { etag: job.etag, lastModified: job.lastModified }
        : { etag: header(reply.headers.etag), lastModified: header(reply.headers["last-modified"]) };
    const done = await d.repo.succeeded(job, items, cache);
    d.metrics.feedFetches.inc({ status: reply.status === 304 ? "unchanged" : "ok" });
    if (done) {
      d.metrics.items.inc(done.added);
      d.metrics.matches.inc(done.matched);
      d.log.info({ feedId: job.id, ...done }, "feed fetched");
    }
  } catch (err) {
    if (!(err instanceof HttpError || err instanceof FeedError)) throw err;
    d.metrics.feedFetches.inc({ status: "failed" });
    d.log.warn({ feedId: job.id, err: err.message }, "feed fetch failed");
    await d.repo.failed(job, err.message, backoffMs(job.attempts) * 15);
  }
}
