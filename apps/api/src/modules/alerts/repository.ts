import type pg from "pg";
import { transaction } from "../../lib/tx.js";
import type { Watched } from "../vendors/matching.js";
import type { Judgement, Story, Verdict } from "../judge/rules.js";

export const STATUSES = ["judging", "new", "acknowledged", "dismissed", "mention"] as const;
export type Status = (typeof STATUSES)[number];
export interface Alert {
  id: number;
  status: Status;
  verdict: Verdict | null;
  reason: string | null;
  judgedBy: "claude" | "rules" | null;
  matchedOn: "domain" | "name";
  note: string | null;
  createdAt: string;
  updatedAt: string;
  vendor: { id: number; name: string; criticality: string; owner: string };
  item: { title: string; link: string | null; summary: string; domain: string | null; publishedAt: string | null; feed: string };
}
interface Row {
  id: number;
  status: Status;
  verdict: Verdict | null;
  reason: string | null;
  judgedBy: "claude" | "rules" | null;
  matchedOn: "domain" | "name";
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
  vendorId: number;
  vendorName: string;
  criticality: string;
  owner: string;
  title: string;
  link: string | null;
  summary: string;
  domain: string | null;
  publishedAt: Date | null;
  feed: string;
}
const SELECT = `SELECT m.id::int, m.status, m.verdict, m.reason, m.judged_by AS "judgedBy", m.matched_on AS "matchedOn", m.note,
  m.created_at AS "createdAt", m.updated_at AS "updatedAt", v.id::int AS "vendorId", v.name AS "vendorName", v.criticality, v.owner,
  i.title, i.link, i.summary, i.domain, i.published_at AS "publishedAt", f.name AS feed
  FROM matches m JOIN vendors v ON v.id = m.vendor_id JOIN items i ON i.id = m.item_id JOIN feeds f ON f.id = i.feed_id`;
const toAlert = (r: Row): Alert => ({
  id: r.id,
  status: r.status,
  verdict: r.verdict,
  reason: r.reason,
  judgedBy: r.judgedBy,
  matchedOn: r.matchedOn,
  note: r.note,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
  vendor: { id: r.vendorId, name: r.vendorName, criticality: r.criticality, owner: r.owner },
  item: {
    title: r.title,
    link: r.link,
    summary: r.summary,
    domain: r.domain,
    publishedAt: r.publishedAt?.toISOString() ?? null,
    feed: r.feed,
  },
});

export interface JudgeJob {
  id: number;
  apiKeyId: number;
  attempts: number;
  matchedOn: "domain" | "name";
  story: Story;
  vendor: Watched;
}
export interface DeliveryJob {
  id: number;
  attempts: number;
  url: string | null;
  secret: string | null;
  alert: Alert;
}
export type Decision = "acknowledged" | "dismissed";

export class AlertRepository {
  constructor(private readonly pool: pg.Pool) {}

  /** Newest first; before is the id of the last alert on the previous page. */
  async list(
    apiKeyId: number,
    o: { status: Status; vendorId?: number | undefined; limit: number; before?: number | undefined },
  ): Promise<Alert[]> {
    const { rows } = await this.pool.query<Row>(
      `${SELECT} WHERE m.api_key_id = $1 AND m.status = $2 AND ($3::bigint IS NULL OR m.vendor_id = $3) AND ($4::bigint IS NULL OR m.id < $4)
       ORDER BY m.id DESC LIMIT $5`,
      [apiKeyId, o.status, o.vendorId ?? null, o.before ?? null, o.limit],
    );
    return rows.map(toAlert);
  }

  async get(apiKeyId: number, id: number): Promise<Alert | undefined> {
    const { rows } = await this.pool.query<Row>(`${SELECT} WHERE m.id = $1 AND m.api_key_id = $2`, [id, apiKeyId]);
    return rows[0] && toAlert(rows[0]);
  }

  async counts(apiKeyId: number): Promise<Record<Status, number>> {
    const { rows } = await this.pool.query<{ status: Status; n: number }>(
      "SELECT status, count(*)::int AS n FROM matches WHERE api_key_id = $1 GROUP BY status",
      [apiKeyId],
    );
    const counts: Record<Status, number> = { judging: 0, new: 0, acknowledged: 0, dismissed: 0, mention: 0 };
    for (const r of rows) counts[r.status] = r.n;
    return counts;
  }

  /** Acknowledge or dismiss an open alert. Dismissing an acknowledged one is allowed too; nothing reopens a dismissed one. */
  async decide(apiKeyId: number, id: number, to: Decision, note: string | null): Promise<Alert | "missing" | "closed"> {
    const from = to === "acknowledged" ? ["new"] : ["new", "acknowledged"];
    const { rowCount } = await this.pool.query(
      "UPDATE matches SET status = $3, note = COALESCE($4, note), updated_at = now() WHERE id = $1 AND api_key_id = $2 AND status = ANY($5)",
      [id, apiKeyId, to, note, from],
    );
    const alert = await this.get(apiKeyId, id);
    if (!alert || alert.status === "judging" || alert.status === "mention") return "missing";
    return rowCount === 1 ? alert : "closed";
  }

  async claimJudging(limit: number, leaseMs: number): Promise<JudgeJob[]> {
    const { rows } = await this.pool.query<{
      id: number;
      apiKeyId: number;
      attempts: number;
      matchedOn: "domain" | "name";
      title: string;
      summary: string;
      domain: string | null;
      vendorId: number;
      name: string;
      domains: string[];
      aliases: string[];
    }>(
      `WITH due AS (SELECT id FROM matches WHERE status = 'judging' AND run_after <= now() ORDER BY run_after LIMIT $1 FOR UPDATE SKIP LOCKED)
       UPDATE matches m SET attempts = m.attempts + 1, run_after = now() + make_interval(secs => $2::float8 / 1000)
       FROM due, items i, vendors v WHERE m.id = due.id AND i.id = m.item_id AND v.id = m.vendor_id
       RETURNING m.id::int, m.api_key_id::int AS "apiKeyId", m.attempts, m.matched_on AS "matchedOn", i.title, i.summary, i.domain,
         v.id::int AS "vendorId", v.name, v.domains, v.aliases`,
      [limit, leaseMs],
    );
    return rows.map((r) => ({
      id: r.id,
      apiKeyId: r.apiKeyId,
      attempts: r.attempts,
      matchedOn: r.matchedOn,
      story: { title: r.title, summary: r.summary, domain: r.domain },
      vendor: { id: r.vendorId, name: r.name, domains: r.domains, aliases: r.aliases },
    }));
  }

  /**
   * Stores the judgement. An incident or possible incident becomes an open alert and, if the key has a webhook, a delivery
   * in the same transaction. False if another worker took the job over.
   */
  async judged(job: JudgeJob, j: Judgement, by: "claude" | "rules"): Promise<boolean> {
    return transaction(this.pool, async (db) => {
      const status: Status = j.verdict === "mention" ? "mention" : "new";
      const { rowCount } = await db.query(
        `UPDATE matches SET status = $3, verdict = $4, reason = $5, judged_by = $6, updated_at = now()
         WHERE id = $1 AND status = 'judging' AND attempts = $2`,
        [job.id, job.attempts, status, j.verdict, j.reason, by],
      );
      if (rowCount !== 1) return false;
      if (status === "new")
        await db.query(
          `INSERT INTO deliveries (api_key_id, match_id) SELECT $1, $2 FROM settings WHERE api_key_id = $1 AND webhook_url IS NOT NULL
           ON CONFLICT (match_id) DO NOTHING`,
          [job.apiKeyId, job.id],
        );
      return true;
    });
  }

  async retryJudging(job: JudgeJob, delayMs: number): Promise<void> {
    await this.pool.query(
      "UPDATE matches SET run_after = now() + make_interval(secs => $3::float8 / 1000) WHERE id = $1 AND status = 'judging' AND attempts = $2",
      [job.id, job.attempts, delayMs],
    );
  }

  async claimDeliveries(limit: number, leaseMs: number): Promise<DeliveryJob[]> {
    const { rows } = await this.pool.query<{ id: number; attempts: number; matchId: number; apiKeyId: number }>(
      `WITH due AS (SELECT id FROM deliveries WHERE status IN ('queued', 'sending') AND run_after <= now() ORDER BY run_after LIMIT $1 FOR UPDATE SKIP LOCKED)
       UPDATE deliveries d SET status = 'sending', attempts = d.attempts + 1, run_after = now() + make_interval(secs => $2::float8 / 1000)
       FROM due WHERE d.id = due.id RETURNING d.id::int, d.attempts, d.match_id::int AS "matchId", d.api_key_id::int AS "apiKeyId"`,
      [limit, leaseMs],
    );
    return Promise.all(
      rows.map(async (r) => {
        const [alert, settings] = await Promise.all([
          this.get(r.apiKeyId, r.matchId),
          this.pool.query<{ url: string | null; secret: string | null }>(
            "SELECT webhook_url AS url, webhook_secret AS secret FROM settings WHERE api_key_id = $1",
            [r.apiKeyId],
          ),
        ]);
        return {
          id: r.id,
          attempts: r.attempts,
          url: settings.rows[0]?.url ?? null,
          secret: settings.rows[0]?.secret ?? null,
          alert: alert!,
        };
      }),
    );
  }

  /** Records a delivery's outcome; retry: send again after delayMs. Only the current attempt writes. */
  async delivered(
    job: DeliveryJob,
    outcome: { status: "sent" | "failed" | "skipped"; error?: string } | { retryInMs: number; error: string },
  ) {
    if ("retryInMs" in outcome)
      await this.pool.query(
        `UPDATE deliveries SET status = 'queued', error = $3, run_after = now() + make_interval(secs => $4::float8 / 1000)
         WHERE id = $1 AND attempts = $2 AND status = 'sending'`,
        [job.id, job.attempts, outcome.error.slice(0, 300), outcome.retryInMs],
      );
    else
      await this.pool.query("UPDATE deliveries SET status = $3, error = $4 WHERE id = $1 AND attempts = $2 AND status = 'sending'", [
        job.id,
        job.attempts,
        outcome.status,
        outcome.error?.slice(0, 300) ?? null,
      ]);
  }

  async backlog(): Promise<{ judging: number; deliveries: number }> {
    const { rows } = await this.pool.query<{ judging: number; deliveries: number }>(
      `SELECT (SELECT count(*)::int FROM matches WHERE status = 'judging' AND run_after <= now()) AS judging,
              (SELECT count(*)::int FROM deliveries WHERE status IN ('queued', 'sending') AND run_after <= now()) AS deliveries`,
    );
    return rows[0]!;
  }
}
