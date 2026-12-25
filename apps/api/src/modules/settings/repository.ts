import { randomBytes } from "node:crypto";
import type pg from "pg";

export interface Settings {
  webhookUrl: string | null;
}

export class SettingsRepository {
  constructor(private readonly pool: pg.Pool) {}

  async get(apiKeyId: number): Promise<Settings> {
    const { rows } = await this.pool.query<Settings>('SELECT webhook_url AS "webhookUrl" FROM settings WHERE api_key_id = $1', [apiKeyId]);
    return rows[0] ?? { webhookUrl: null };
  }

  /** Sets or clears the webhook. A new URL gets a new signing secret, returned only now. */
  async setWebhook(apiKeyId: number, url: string | null): Promise<{ webhookUrl: string | null; secret: string | null }> {
    const secret = url === null ? null : `whsec_${randomBytes(24).toString("base64url")}`;
    await this.pool.query(
      `INSERT INTO settings (api_key_id, webhook_url, webhook_secret) VALUES ($1, $2, $3)
       ON CONFLICT (api_key_id) DO UPDATE SET webhook_url = $2, webhook_secret = $3`,
      [apiKeyId, url, secret],
    );
    return { webhookUrl: url, secret };
  }
}
