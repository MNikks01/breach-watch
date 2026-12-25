import pg from "pg";
import type { Watched } from "./matching.js";

export const CRITICALITIES = ["critical", "high", "normal"] as const;
export type Criticality = (typeof CRITICALITIES)[number];
export interface NewVendor {
  name: string;
  domains: string[];
  aliases: string[];
  criticality: Criticality;
  owner: string;
}
export interface Vendor extends NewVendor {
  id: number;
  createdAt: string;
  /** Alerts waiting for someone to look at them. */
  openAlerts: number;
}
interface Row extends Omit<Vendor, "createdAt"> {
  createdAt: Date;
}

const COLUMNS = `v.id::int, v.name, v.domains, v.aliases, v.criticality, v.owner, v.created_at AS "createdAt",
  (SELECT count(*)::int FROM matches m WHERE m.vendor_id = v.id AND m.status = 'new') AS "openAlerts"`;
const toVendor = (r: Row): Vendor => ({ ...r, createdAt: r.createdAt.toISOString() });

/** Vendors are scoped to their API key: every query names it. */
export class VendorRepository {
  constructor(private readonly pool: pg.Pool) {}

  async list(
    apiKeyId: number,
    o: { limit: number; offset: number; q?: string | undefined },
  ): Promise<{ vendors: Vendor[]; total: number }> {
    const like = o.q ? `%${o.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const where = "v.api_key_id = $1 AND v.active AND ($2::text IS NULL OR v.name ILIKE $2 OR array_to_string(v.domains, ' ') ILIKE $2)";
    const [rows, count] = await Promise.all([
      this.pool.query<Row>(
        `SELECT ${COLUMNS} FROM vendors v WHERE ${where}
         ORDER BY CASE v.criticality WHEN 'critical' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, lower(v.name) LIMIT $3 OFFSET $4`,
        [apiKeyId, like, o.limit, o.offset],
      ),
      this.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM vendors v WHERE ${where}`, [apiKeyId, like]),
    ]);
    return { vendors: rows.rows.map(toVendor), total: count.rows[0]!.n };
  }

  async get(apiKeyId: number, id: number): Promise<Vendor | undefined> {
    const { rows } = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM vendors v WHERE v.id = $1 AND v.api_key_id = $2 AND v.active`, [
      id,
      apiKeyId,
    ]);
    return rows[0] && toVendor(rows[0]);
  }

  /** Adds the vendors whose names are new and returns them; a name already on the list is skipped (unique index). */
  async add(apiKeyId: number, vendors: NewVendor[]): Promise<Vendor[]> {
    if (vendors.length === 0) return [];
    const { rows } = await this.pool.query<Row>(
      `WITH added AS (
         INSERT INTO vendors (api_key_id, name, domains, aliases, criticality, owner)
         SELECT $1, x.name, ARRAY(SELECT json_array_elements_text(x.domains)), ARRAY(SELECT json_array_elements_text(x.aliases)), x.criticality, x.owner
         FROM json_to_recordset($2::json) AS x(name text, domains json, aliases json, criticality text, owner text)
         ON CONFLICT (api_key_id, lower(name)) WHERE active DO NOTHING
         RETURNING *
       )
       SELECT ${COLUMNS} FROM added v ORDER BY v.id`,
      [apiKeyId, JSON.stringify(vendors)],
    );
    return rows.map(toVendor);
  }

  async update(apiKeyId: number, id: number, v: NewVendor): Promise<Vendor | "missing" | "taken"> {
    try {
      // New domains or aliases can match items already seen: the worker checks recent items again.
      const { rowCount } = await this.pool.query(
        `UPDATE vendors SET name = $3, domains = $4, aliases = $5, criticality = $6, owner = $7,
           scanned_at = CASE WHEN domains = $4 AND aliases = $5 AND name = $3 THEN scanned_at END
         WHERE id = $1 AND api_key_id = $2 AND active`,
        [id, apiKeyId, v.name, v.domains, v.aliases, v.criticality, v.owner],
      );
      if (rowCount === 0) return "missing";
    } catch (err) {
      if (err instanceof pg.DatabaseError && err.code === "23505") return "taken";
      throw err;
    }
    return (await this.get(apiKeyId, id)) ?? "missing";
  }

  /** Stops watching the vendor; its alerts stay. */
  async remove(apiKeyId: number, id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query("UPDATE vendors SET active = false WHERE id = $1 AND api_key_id = $2 AND active", [
      id,
      apiKeyId,
    ]);
    return rowCount === 1;
  }

  /** Every active vendor of the key, for matching new items. */
  async watched(apiKeyId: number, db: pg.Pool | pg.PoolClient = this.pool): Promise<Watched[]> {
    const { rows } = await db.query<Watched>("SELECT id::int, name, domains, aliases FROM vendors WHERE api_key_id = $1 AND active", [
      apiKeyId,
    ]);
    return rows;
  }

  async pendingScans(): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM vendors WHERE active AND scanned_at IS NULL");
    return rows[0]!.n;
  }
}
