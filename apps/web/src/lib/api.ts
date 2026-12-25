import { z } from "zod";

const Env = z.object({
  API_URL: z.string().url().default("http://localhost:3000"),
  /** The team's API key. Read only on the server: pages and server actions call the API, the browser never does. */
  WEB_API_KEY: z.string().min(1).optional(),
});
const env = () => Env.parse({ API_URL: process.env.API_URL || undefined, WEB_API_KEY: process.env.WEB_API_KEY || undefined });

export const Id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const STATUSES = ["judging", "new", "acknowledged", "dismissed", "mention"] as const;
const Status = z.enum(STATUSES);
export type Status = z.infer<typeof Status>;
const Verdict = z.enum(["incident", "possible", "mention"]);
export const CRITICALITIES = ["critical", "high", "normal"] as const;
const Criticality = z.enum(CRITICALITIES);

const AlertSchema = z.object({
  id: z.number(),
  status: Status,
  verdict: Verdict.nullable(),
  reason: z.string().nullable(),
  judgedBy: z.enum(["claude", "rules"]).nullable(),
  matchedOn: z.enum(["domain", "name"]),
  note: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  vendor: z.object({ id: z.number(), name: z.string(), criticality: Criticality, owner: z.string() }),
  item: z.object({
    title: z.string(),
    link: z.string().nullable(),
    summary: z.string(),
    domain: z.string().nullable(),
    publishedAt: z.string().nullable(),
    feed: z.string(),
  }),
});
export type Alert = z.infer<typeof AlertSchema>;
export { AlertSchema };
export const AlertListSchema = z.object({ alerts: z.array(AlertSchema), next: z.number().nullable() });
export const SummarySchema = z.object({ alerts: z.record(Status, z.number()) });

const VendorSchema = z.object({
  id: z.number(),
  name: z.string(),
  domains: z.array(z.string()),
  aliases: z.array(z.string()),
  criticality: Criticality,
  owner: z.string(),
  createdAt: z.string(),
  openAlerts: z.number(),
});
export type Vendor = z.infer<typeof VendorSchema>;
export const VendorListSchema = z.object({ vendors: z.array(VendorSchema), total: z.number() });
export const ImportedSchema = z.object({ added: z.number(), skipped: z.number() });

const FeedSchema = z.object({
  id: z.number(),
  kind: z.enum(["rss", "hibp"]),
  name: z.string(),
  url: z.string(),
  intervalMinutes: z.number(),
  lastOkAt: z.string().nullable(),
  lastError: z.string().nullable(),
  nextRun: z.string(),
  itemsSeen: z.number(),
});
export type Feed = z.infer<typeof FeedSchema>;
export const FeedListSchema = z.object({ feeds: z.array(FeedSchema) });
export const SettingsSchema = z.object({ webhookUrl: z.string().nullable() });
export const WebhookSavedSchema = z.object({ webhookUrl: z.string().nullable(), secret: z.string().nullable() });

const ErrorBody = z.object({
  error: z.string(),
  issues: z.object({ formErrors: z.array(z.string()), fieldErrors: z.record(z.string(), z.array(z.string())) }).optional(),
});

export class NotConfigured extends Error {}
export const configured = () => Boolean(env().WEB_API_KEY);

async function call(path: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Response> {
  const { API_URL, WEB_API_KEY } = env();
  if (!WEB_API_KEY) throw new NotConfigured("WEB_API_KEY is not set");
  return fetchImpl(new URL(path, API_URL), {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
    headers: { authorization: `Bearer ${WEB_API_KEY}`, "content-type": "application/json", ...init.headers },
  });
}

/** Server-side GET validated against the contract above, so API drift fails here, not as a broken page. Null on 404. */
export async function apiGet<T>(path: string, schema: z.ZodType<T>, fetchImpl: typeof fetch = fetch): Promise<T | null> {
  const res = await call(path, {}, fetchImpl);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API ${res.status} for ${path}`);
  return schema.parse(await res.json());
}

type Written = { ok: true; data: unknown } | { ok: false; error: string };
export const apiPost = (path: string, body: unknown, fetchImpl: typeof fetch = fetch) => send("POST", path, body, fetchImpl);
export const apiPut = (path: string, body: unknown, fetchImpl: typeof fetch = fetch) => send("PUT", path, body, fetchImpl);
export const apiDelete = (path: string, fetchImpl: typeof fetch = fetch) => send("DELETE", path, undefined, fetchImpl);

/** A write for server actions. A 4xx comes back as its message so the form can show it; 5xx throws. */
async function send(method: "POST" | "PUT" | "DELETE", path: string, body: unknown, fetchImpl: typeof fetch): Promise<Written> {
  const res = await call(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, fetchImpl);
  if (res.ok) return { ok: true, data: res.status === 204 ? null : await res.json() };
  if (res.status >= 500) throw new Error(`API ${res.status} for ${path}`);
  const parsed = ErrorBody.safeParse(await res.json().catch(() => null));
  if (!parsed.success) return { ok: false, error: `Request failed (${res.status})` };
  // A validation 400 names the fields at fault, e.g. "domains: is not a domain".
  const { error, issues } = parsed.data;
  const details = [...(issues?.formErrors ?? []), ...Object.entries(issues?.fieldErrors ?? {}).map(([f, ms]) => `${f}: ${ms.join(", ")}`)];
  return { ok: false, error: details.length ? details.join("; ") : error };
}
