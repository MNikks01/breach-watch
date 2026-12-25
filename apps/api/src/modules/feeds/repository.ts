import type pg from "pg";
import { transaction } from "../../lib/tx.js";
import { matcher, type Watched } from "../vendors/matching.js";
import type { FeedItem, FeedKind } from "./parse.js";

export interface NewFeed {
  kind: FeedKind;
  name: string;
  url: string;
  intervalMinutes: number;
}
export interface Feed extends NewFeed {
  id: number;
  lastOkAt: string | null;
  lastError: string | null;
  nextRun: string;
  itemsSeen: number;
}
interface Row extends Omit<Feed, "lastOkAt" | "nextRun"> {
  lastOkAt: Date | null;
  nextRun: Date;
}
/** A feed claimed by the worker. claim numbers the claim: a worker whose lease was taken over writes nothing. */
export interface FeedJob {
  id: number;
  apiKeyId: number;
  kind: FeedKind;
  url: string;
  intervalMinutes: number;
  etag: string | null;
  lastModified: string | null;
  attempts: number;
  claim: number;
}

const COLUMNS = `id::int, kind, name, url, interval_minutes AS "intervalMinutes", last_ok_at AS "lastOkAt", last_error AS "lastError",
  next_run AS "nextRun", items_seen AS "itemsSeen"`;
const toFeed = (r: Row): Feed => ({ ...r, lastOkAt: r.lastOkAt?.toISOString() ?? null, nextRun: r.nextRun.toISOString() });

/** Inserts the matches of new items; the unique (vendor, item) pair makes a repeat a no-op. Returns how many were new. */
export async function insertMatches(
  db: pg.PoolClient,
  apiKeyId: number,
  items: { id: number; title: string; summary: string; domain: string | null }[],
  vendors: Watched[],
): Promise<number> {
  const find = matcher(vendors);
  const rows = items.flatMap((i) => find(i).map((h) => ({ v: h.vendorId, i: i.id, on: h.on })));
  if (rows.length === 0) return 0;
  const { rowCount } = await db.query(
    `INSERT INTO matches (api_key_id, vendor_id, item_id, matched_on)
     SELECT $1, x.v, x.i, x.on FROM json_to_recordset($2::json) AS x(v bigint, i bigint, "on" text)
     ON CONFLICT (vendor_id, item_id) DO NOTHING`,
    [apiKeyId, JSON.stringify(rows)],
  );
  return rowCount ?? 0;
}

export class FeedRepository {
  constructor(private readonly pool: pg.Pool) {}

  async list(apiKeyId: number): Promise<Feed[]> {
    const { rows } = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM feeds WHERE api_key_id = $1 AND active ORDER BY id`, [apiKeyId]);
    return rows.map(toFeed);
  }

  async create(apiKeyId: number, f: NewFeed): Promise<Feed | "taken"> {
    const { rows } = await this.pool.query<Row>(
      `INSERT INTO feeds (api_key_id, kind, name, url, interval_minutes) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (api_key_id, url) WHERE active DO NOTHING RETURNING ${COLUMNS}`,
      [apiKeyId, f.kind, f.name, f.url, f.intervalMinutes],
    );
    return rows[0] ? toFeed(rows[0]) : "taken";
  }

  async remove(apiKeyId: number, id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query("UPDATE feeds SET active = false WHERE id = $1 AND api_key_id = $2 AND active", [
      id,
      apiKeyId,
    ]);
    return rowCount === 1;
  }

  /** Asks the worker to fetch the feed at its next poll. */
  async fetchNow(apiKeyId: number, id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      "UPDATE feeds SET next_run = LEAST(next_run, now()) WHERE id = $1 AND api_key_id = $2 AND active",
      [id, apiKeyId],
    );
    return rowCount === 1;
  }

  async claim(limit: number, leaseMs: number): Promise<FeedJob[]> {
    const { rows } = await this.pool.query<FeedJob>(
      `WITH due AS (SELECT id FROM feeds WHERE active AND next_run <= now() ORDER BY next_run LIMIT $1 FOR UPDATE SKIP LOCKED)
       UPDATE feeds f SET next_run = now() + make_interval(secs => $2::float8 / 1000), attempts = f.attempts + 1, claims = f.claims + 1
       FROM due WHERE f.id = due.id
       RETURNING f.id::int, f.api_key_id::int AS "apiKeyId", f.kind, f.url, f.interval_minutes AS "intervalMinutes", f.etag,
         f.last_modified AS "lastModified", f.attempts, f.claims::int AS claim`,
      [limit, leaseMs],
    );
    return rows;
  }

  /**
   * Stores what the feed published and matches the new items against the key's vendors, in one transaction with the feed's
   * next run. False if another worker took the feed over: nothing is written.
   */
  async succeeded(
    job: FeedJob,
    items: FeedItem[],
    cache: { etag: string | null; lastModified: string | null },
  ): Promise<{ added: number; matched: number } | false> {
    return transaction(this.pool, async (db) => {
      const { rowCount } = await db.query(
        `UPDATE feeds SET next_run = now() + make_interval(mins => interval_minutes), attempts = 0, last_ok_at = now(), last_error = NULL,
           etag = $3, last_modified = $4
         WHERE id = $1 AND claims = $2`,
        [job.id, job.claim, cache.etag, cache.lastModified],
      );
      if (rowCount !== 1) return false;
      if (items.length === 0) return { added: 0, matched: 0 };
      const { rows } = await db.query<{ id: number; title: string; summary: string; domain: string | null }>(
        `INSERT INTO items (feed_id, api_key_id, guid_hash, title, link, summary, domain, published_at)
         SELECT $1, $2, x."guidHash", x.title, x.link, x.summary, x.domain, x."publishedAt"
         FROM json_to_recordset($3::json) AS x("guidHash" text, title text, link text, summary text, domain text, "publishedAt" timestamptz)
         ON CONFLICT (feed_id, guid_hash) DO NOTHING
         RETURNING id::int, title, summary, domain`,
        [job.id, job.apiKeyId, JSON.stringify(items)],
      );
      await db.query("UPDATE feeds SET items_seen = items_seen + $2 WHERE id = $1", [job.id, rows.length]);
      if (rows.length === 0) return { added: 0, matched: 0 };
      const vendors = await db.query<Watched>("SELECT id::int, name, domains, aliases FROM vendors WHERE api_key_id = $1 AND active", [
        job.apiKeyId,
      ]);
      return { added: rows.length, matched: await insertMatches(db, job.apiKeyId, rows, vendors.rows) };
    });
  }

  /** A failed fetch: try again after a backoff that never exceeds the feed's own interval. */
  async failed(job: FeedJob, error: string, delayMs: number): Promise<void> {
    await this.pool.query(
      `UPDATE feeds SET last_error = $3,
         next_run = now() + LEAST(make_interval(secs => $4::float8 / 1000), make_interval(mins => interval_minutes))
       WHERE id = $1 AND claims = $2`,
      [job.id, job.claim, error.slice(0, 300), delayMs],
    );
  }

  /**
   * Checks recent items against one vendor that was added or changed, then marks it scanned. The vendor row stays locked
   * while this runs, so two workers never scan it at once. False when no vendor is waiting.
   */
  async scanOne(days: number, maxItems: number): Promise<{ vendorId: number; matched: number } | false> {
    return transaction(this.pool, async (db) => {
      const { rows } = await db.query<Watched & { apiKeyId: number }>(
        `SELECT id::int, api_key_id::int AS "apiKeyId", name, domains, aliases FROM vendors
         WHERE active AND scanned_at IS NULL ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`,
      );
      const v = rows[0];
      if (!v) return false;
      // shortcut: only the newest maxItems items are checked; a prefilter in SQL would be needed for much larger histories.
      const items = await db.query<{ id: number; title: string; summary: string; domain: string | null }>(
        `SELECT id::int, title, summary, domain FROM items
         WHERE api_key_id = $1 AND created_at > now() - make_interval(days => $2) ORDER BY created_at DESC LIMIT $3`,
        [v.apiKeyId, days, maxItems],
      );
      const matched = await insertMatches(db, v.apiKeyId, items.rows, [v]);
      await db.query("UPDATE vendors SET scanned_at = now() WHERE id = $1", [v.id]);
      return { vendorId: v.id, matched };
    });
  }

  async backlog(): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM feeds WHERE active AND next_run <= now()");
    return rows[0]!.n;
  }
}
