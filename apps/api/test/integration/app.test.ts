import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { createMetrics } from "../../src/lib/metrics.js";
import { migrate } from "../../src/lib/migrate.js";
import { AlertRepository, type Alert } from "../../src/modules/alerts/repository.js";
import { deliver, MAX_DELIVERY_ATTEMPTS } from "../../src/modules/alerts/webhook.js";
import { ApiKeyRepository } from "../../src/modules/auth/repository.js";
import { FeedRepository } from "../../src/modules/feeds/repository.js";
import { runFeed } from "../../src/modules/feeds/service.js";
import { ClaudeLlm, noLlm, type Llm } from "../../src/modules/judge/claude.js";
import { runJudge } from "../../src/modules/judge/service.js";
import { fakeClaude } from "../fake-claude.js";
import { inject } from "../inject.js";

const adminUrl = process.env.DATABASE_URL;
const dbName = `breachwatch_test_${process.pid}_${Date.now()}`;
const log = pino({ level: "silent" });

/** What the stub feed host serves; tests change it. */
const site = {
  rss: [] as { title: string; summary?: string; guid?: string }[],
  hibp: [] as object[],
  status: 200,
  hook: 200,
  hooks: [] as { headers: Record<string, string | string[] | undefined>; body: string }[],
  fetches: 0,
};
const rssBody = () =>
  `<rss><channel>${site.rss
    .map(
      (i, n) =>
        `<item><title>${i.title}</title><guid>${i.guid ?? `g${n}-${i.title}`}</guid><link>https://news.example/${n}</link><description>${i.summary ?? ""}</description></item>`,
    )
    .join("")}</channel></rss>`;
const breach = (name: string, domain: string) => ({
  Name: name,
  Title: name,
  Domain: domain,
  BreachDate: "2026-12-01",
  AddedDate: "2026-12-23T10:00:00Z",
  PwnCount: 1200,
  Description: `${name} lost customer data.`,
  DataClasses: ["Email addresses"],
  IsVerified: true,
  IsFabricated: false,
  IsSpamList: false,
});

describe.skipIf(!adminUrl)("breach-watch (Postgres, stub feeds, webhook and Claude)", () => {
  let admin: pg.Pool;
  let pool: pg.Pool;
  let stub: Server;
  let base = "";
  let app: ReturnType<typeof buildApp>;
  let build: (env?: Record<string, string>, isShuttingDown?: () => boolean, db?: pg.Pool) => ReturnType<typeof buildApp>;
  let key: string;
  let otherKey: string;

  const send = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, k = key, headers: Record<string, string> = {}) =>
    inject(app, { method, url, headers: { authorization: `Bearer ${k}`, ...headers }, ...(payload ? { payload } : {}) });
  const fetch = { timeoutMs: 1_000, maxBytes: 1_000_000, allowPrivate: true };
  const feeds = () => new FeedRepository(pool);
  const alerts = () => new AlertRepository(pool);
  /** One pass of the worker: fetch due feeds, scan new vendors, judge, deliver. */
  const work = async (llm: Llm = noLlm) => {
    for (const j of await feeds().claim(20, 60_000)) await runFeed(j, { repo: feeds(), metrics: createMetrics(), log, fetch });
    while (await feeds().scanOne(90, 5_000));
    for (const j of await alerts().claimJudging(50, 60_000))
      await runJudge(j, { repo: alerts(), llm, metrics: createMetrics(), log, maxAttempts: 2 });
    for (const j of await alerts().claimDeliveries(50, 60_000)) await deliver(j, { repo: alerts(), metrics: createMetrics(), log, fetch });
  };
  const due = () => pool.query("UPDATE feeds SET next_run = now() - interval '1 second'");
  const list = async (query = "", k = key) =>
    (await send("GET", `/v1/alerts${query}`, undefined, k)).json() as { alerts: Alert[]; next: number | null };
  const addFeed = async (kind: "rss" | "hibp", k = key) => {
    const res = await send("POST", "/v1/feeds", { kind, name: kind, url: `${base}/${kind}` }, k);
    expect(res.statusCode).toBe(201);
    return res.json() as { id: number };
  };

  beforeAll(async () => {
    stub = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        if (req.url === "/hook") {
          site.hooks.push({ headers: req.headers, body });
          return void res.writeHead(site.hook).end();
        }
        site.fetches++;
        if (site.status !== 200) return void res.writeHead(site.status).end();
        const out = req.url === "/hibp" ? JSON.stringify(site.hibp) : req.url === "/broken" ? "<rss><channel" : rssBody();
        const etag = `"${createHmac("sha256", "e").update(out).digest("hex").slice(0, 12)}"`;
        if (req.headers["if-none-match"] === etag) return void res.writeHead(304).end();
        res.writeHead(200, { etag }).end(out);
      });
    });
    await new Promise<void>((done) => stub.listen(0, "127.0.0.1", done));
    base = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;

    admin = new pg.Pool({ connectionString: adminUrl });
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    pool.on("error", () => {});
    await Promise.all([migrate(pool), migrate(pool)]);
    build = (env = {}, isShuttingDown = () => false, db = pool) =>
      buildApp({
        config: loadConfig({
          DATABASE_URL: url.toString(),
          LOG_LEVEL: "silent",
          RATE_LIMIT_PER_MINUTE: "5000",
          ALLOW_PRIVATE_URLS: "true",
          ...env,
        }),
        pool: db,
        metrics: createMetrics(),
        isShuttingDown,
      });
    app = build();
  });
  beforeEach(async () => {
    await pool.query("TRUNCATE api_keys, settings, vendors, feeds, items, matches, deliveries, idempotency_keys RESTART IDENTITY CASCADE");
    Object.assign(site, { rss: [], hibp: [], status: 200, hook: 200, hooks: [], fetches: 0 });
    const keys = new ApiKeyRepository(pool);
    key = await keys.create("test");
    otherKey = await keys.create("other");
  });
  afterAll(async () => {
    await pool.end();
    await admin.query(`DROP DATABASE ${dbName} WITH (FORCE)`);
    await admin.end();
    await new Promise((done) => stub.close(done));
  });

  it("goes from a vendor list and two feeds to a signed webhook and an acknowledged alert", async () => {
    const imported = await send("POST", "/v1/vendors/import", {
      vendors: [
        { name: "Acme Payroll Ltd", domains: ["https://www.AcmePay.com/login"], criticality: "critical", owner: "Priya" },
        { name: "Globex", domains: ["globex.io"] },
        { name: "Initech", domains: ["initech.com"] },
      ],
    });
    expect(imported.json()).toEqual({ added: 3, skipped: 0 });
    expect((await send("PUT", "/v1/settings", { webhookUrl: `${base}/hook` })).json().secret).toMatch(/^whsec_/);
    const secret = (await pool.query<{ s: string }>("SELECT webhook_secret AS s FROM settings")).rows[0]!.s;
    await addFeed("rss");
    await addFeed("hibp");
    site.rss = [
      { title: "Acme Payroll hit by ransomware", summary: "Payroll files were stolen." },
      { title: "Globex opens a Paris office" },
      { title: "Weather for the weekend" },
    ];
    site.hibp = [breach("Initech", "initech.com")];
    await work();

    const open = await list();
    expect(open.alerts.map((a) => [a.vendor.name, a.verdict, a.judgedBy])).toEqual([
      ["Initech", "incident", "rules"],
      ["Acme Payroll Ltd", "incident", "rules"],
    ]);
    expect((await list("?status=mention")).alerts.map((a) => a.vendor.name)).toEqual(["Globex"]);
    expect((await send("GET", "/v1/summary")).json().alerts).toMatchObject({ new: 2, mention: 1 });
    const vendors = (await send("GET", "/v1/vendors")).json();
    expect(vendors.vendors[0]).toMatchObject({ name: "Acme Payroll Ltd", domains: ["acmepay.com"], openAlerts: 1 });

    expect(site.hooks).toHaveLength(2);
    for (const h of site.hooks) {
      const [t, v1] = String(h.headers["x-breach-watch-signature"])
        .split(",")
        .map((p) => p.split("=")[1]);
      expect(v1).toBe(createHmac("sha256", secret).update(`${t}.${h.body}`).digest("hex"));
      expect(JSON.parse(h.body)).toMatchObject({ type: "vendor.incident", alert: { verdict: "incident" } });
    }

    const acme = open.alerts[1]!;
    const ack = await send("POST", `/v1/alerts/${acme.id}/acknowledge`, { note: "Called their CISO" });
    expect(ack.json()).toMatchObject({ status: "acknowledged", note: "Called their CISO" });
    expect((await send("POST", `/v1/alerts/${acme.id}/acknowledge`, {})).statusCode).toBe(409);
    expect((await send("POST", `/v1/alerts/${acme.id}/dismiss`, {})).json().status).toBe("dismissed");
    expect((await send("POST", `/v1/alerts/${acme.id}/acknowledge`, {})).statusCode).toBe(409);
    const mention = (await list("?status=mention")).alerts[0]!;
    expect((await send("POST", `/v1/alerts/${mention.id}/dismiss`, {})).statusCode).toBe(404);
  });

  it("stores a story once: a repeat, an unchanged feed (304) and a second run add nothing", async () => {
    await send("POST", "/v1/vendors", { name: "Acme Payroll", domains: ["acmepay.com"] });
    await addFeed("rss");
    site.rss = [
      { title: "Acme Payroll breach", guid: "same" },
      { title: "Acme Payroll breach again", guid: "same" },
    ];
    await work();
    await due();
    await work();
    site.rss.push({ title: "Unrelated" });
    await due();
    await work();
    const { rows } = await pool.query<{ items: number; matches: number }>(
      "SELECT (SELECT count(*)::int FROM items) AS items, (SELECT count(*)::int FROM matches) AS matches",
    );
    expect(rows[0]).toEqual({ items: 2, matches: 1 });
    expect((await send("GET", "/v1/feeds")).json().feeds[0]).toMatchObject({ itemsSeen: 2, lastError: null });
  });

  it("checks recent stories again for a vendor added or changed later", async () => {
    await addFeed("rss");
    site.rss = [{ title: "Breach at a clinic booking service", summary: "Records leaked from portal.umbrella.health" }];
    await work();
    const v = (await send("POST", "/v1/vendors", { name: "Umbrella Corp" })).json();
    await work();
    expect(await list()).toMatchObject({ alerts: [] });
    expect((await send("PUT", `/v1/vendors/${v.id}`, { name: "Umbrella Corp", domains: ["umbrella.health"] })).statusCode).toBe(200);
    await work();
    expect((await list()).alerts.map((a) => [a.vendor.name, a.matchedOn, a.verdict])).toEqual([["Umbrella Corp", "domain", "possible"]]);
  });

  it("judges with Claude when a key is set, and falls back to the rules when it keeps failing", async () => {
    const claude = await fakeClaude([
      { json: { verdict: "mention", reason: "Acme Payroll is quoted as an expert." } },
      { status: 500 },
      { status: 500 },
      { status: 500 },
      { status: 500 },
      { status: 500 },
      { status: 500 },
    ]);
    const llm = new ClaudeLlm("k", "fake", 1_000, claude.url);
    try {
      await send("POST", "/v1/vendors", { name: "Acme Payroll" });
      await addFeed("rss");
      site.rss = [{ title: "Retailer breached; Acme Payroll comments" }];
      await work(llm);
      expect((await list("?status=mention")).alerts[0]).toMatchObject({
        judgedBy: "claude",
        reason: "Acme Payroll is quoted as an expert.",
      });

      site.rss.push({ title: "Acme Payroll hacked" });
      await due();
      await work(llm); // overloaded: retried later
      expect((await pool.query("SELECT count(*)::int AS n FROM matches WHERE status = 'judging'")).rows[0].n).toBe(1);
      await pool.query("UPDATE matches SET run_after = now()");
      await work(llm); // still failing after the last attempt: judged by the rules
      expect((await list()).alerts[0]).toMatchObject({ judgedBy: "rules", verdict: "incident" });
    } finally {
      await claude.close();
    }
  });

  it("backs off a feed that is down or broken, and keeps going", async () => {
    const { id } = await addFeed("rss");
    site.status = 503;
    await work();
    let feed = (await send("GET", "/v1/feeds")).json().feeds[0];
    expect(feed.lastError).toBe("answered 503");
    expect(Date.parse(feed.nextRun)).toBeGreaterThan(Date.now());
    site.status = 200;
    await work();
    expect(site.fetches).toBe(1); // not due yet
    expect((await send("POST", `/v1/feeds/${id}/fetch`)).statusCode).toBe(202);
    await work();
    feed = (await send("GET", "/v1/feeds")).json().feeds[0];
    expect(feed).toMatchObject({ lastError: null });
    expect(feed.lastOkAt).not.toBeNull();

    await pool.query("UPDATE feeds SET url = $1", [`${base}/broken`]);
    await due();
    await work();
    expect((await send("GET", "/v1/feeds")).json().feeds[0].lastError).toBe("The feed is not valid XML");
  });

  it("retries a webhook that fails, then gives up; without a webhook nothing is queued", async () => {
    await send("POST", "/v1/vendors", { name: "Acme Payroll" });
    await addFeed("rss");
    site.rss = [{ title: "Acme Payroll hacked" }];
    await work();
    expect((await pool.query("SELECT count(*)::int AS n FROM deliveries")).rows[0].n).toBe(0);

    await send("PUT", "/v1/settings", { webhookUrl: `${base}/hook` });
    site.rss.push({ title: "Acme Payroll breach update" });
    site.hook = 500;
    await due();
    await work();
    for (let i = 1; i < MAX_DELIVERY_ATTEMPTS; i++) {
      await pool.query("UPDATE deliveries SET run_after = now()");
      await work();
    }
    expect(site.hooks).toHaveLength(MAX_DELIVERY_ATTEMPTS);
    expect(new Set(site.hooks.map((h) => h.headers["x-breach-watch-delivery"])).size).toBe(1);
    expect((await pool.query("SELECT status, error FROM deliveries")).rows).toEqual([{ status: "failed", error: "answered 500" }]);
  });

  it("refuses private and plain-http feeds and webhooks in production mode", async () => {
    const strict = build({ ALLOW_PRIVATE_URLS: "false" });
    const post = (url: string, payload: object, method: "POST" | "PUT" = "POST") =>
      inject(strict, { method, url, headers: { authorization: `Bearer ${key}` }, payload });
    expect((await post("/v1/feeds", { kind: "rss", name: "x", url: `${base}/rss` })).json().error).toBe("The feed URL must use https");
    expect((await post("/v1/feeds", { kind: "rss", name: "x", url: "https://169.254.169.254/latest" })).json().error).toBe(
      "The feed URL must point to a public address",
    );
    expect((await post("/v1/settings", { webhookUrl: "https://10.0.0.5/hook" }, "PUT")).statusCode).toBe(400);
  });

  it("validates input", async () => {
    const cases: [string, string, object][] = [
      ["POST", "/v1/vendors", { name: "" }],
      ["POST", "/v1/vendors", { name: "A", domains: ["not a domain"] }],
      ["POST", "/v1/vendors", { name: "A\nB" }],
      ["POST", "/v1/vendors", { name: "A", criticality: "extreme" }],
      ["POST", "/v1/vendors/import", { vendors: [] }],
      ["POST", "/v1/feeds", { kind: "atom", name: "x", url: `${base}/rss` }],
      ["POST", "/v1/feeds", { kind: "rss", name: "x", url: `${base}/rss`, intervalMinutes: 1 }],
      ["PUT", "/v1/settings", { webhookUrl: "nope" }],
    ];
    for (const [method, url, body] of cases)
      expect((await send(method as "POST", url, body)).statusCode, `${url} ${JSON.stringify(body)}`).toBe(400);
    expect((await send("GET", "/v1/vendors?limit=1000")).statusCode).toBe(400);
    expect((await send("GET", "/v1/alerts?status=open")).statusCode).toBe(400);
    expect((await send("GET", "/v1/alerts/abc")).statusCode).toBe(400);
    const bad = await inject(app, {
      method: "POST",
      url: "/v1/vendors",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      payload: "{",
    });
    expect(bad.json()).toEqual({ error: "Invalid JSON body" });
    const huge = await send("POST", "/v1/vendors", { name: "x", owner: "y".repeat(20_000) });
    expect(huge.statusCode).toBe(413);
  });

  it("keeps each key to its own vendors, feeds and alerts", async () => {
    expect((await inject(app, "/v1/vendors")).statusCode).toBe(401);
    expect((await send("GET", "/v1/vendors", undefined, "bw_wrong")).statusCode).toBe(401);
    const v = (await send("POST", "/v1/vendors", { name: "Acme Payroll" })).json();
    const f = await addFeed("rss");
    site.rss = [{ title: "Acme Payroll hacked" }];
    await work();
    const [alert] = (await list()).alerts;
    for (const [method, url] of [
      ["GET", `/v1/vendors/${v.id}`],
      ["PUT", `/v1/vendors/${v.id}`],
      ["DELETE", `/v1/vendors/${v.id}`],
      ["POST", `/v1/feeds/${f.id}/fetch`],
      ["DELETE", `/v1/feeds/${f.id}`],
      ["GET", `/v1/alerts/${alert!.id}`],
      ["POST", `/v1/alerts/${alert!.id}/acknowledge`],
    ] as const)
      expect((await send(method, url, method === "PUT" ? { name: "Mine" } : {}, otherKey)).statusCode, `${method} ${url}`).toBe(404);
    expect(await list("", otherKey)).toEqual({ alerts: [], next: null });
    expect((await send("GET", "/v1/vendors", undefined, otherKey)).json().total).toBe(0);
    // The other key's own vendor with the same name sees none of these stories.
    await send("POST", "/v1/vendors", { name: "Acme Payroll" }, otherKey);
    await work();
    expect(await list("", otherKey)).toEqual({ alerts: [], next: null });
  });

  it("handles duplicates, retries with an Idempotency-Key and concurrent creates", async () => {
    const results = await Promise.all([1, 2, 3].map(() => send("POST", "/v1/vendors", { name: "Acme Payroll" })));
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
    expect((await send("POST", "/v1/vendors", { name: "acme payroll" })).statusCode).toBe(409);
    const headers = { "idempotency-key": "import-0001" };
    const body = { vendors: [{ name: "Globex" }, { name: "Acme Payroll" }] };
    const first = await send("POST", "/v1/vendors/import", body, key, headers);
    const again = await send("POST", "/v1/vendors/import", body, key, headers);
    expect(first.json()).toEqual({ added: 1, skipped: 1 });
    expect(again.json()).toEqual(first.json());
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect((await send("POST", "/v1/vendors/import", { vendors: [{ name: "Other" }] }, key, headers)).statusCode).toBe(422);
    // A removed vendor can be added again.
    const globex = (await send("GET", "/v1/vendors?q=glob")).json().vendors[0];
    expect((await send("DELETE", `/v1/vendors/${globex.id}`)).statusCode).toBe(204);
    expect((await send("POST", "/v1/vendors", { name: "Globex" })).statusCode).toBe(201);
  });

  it("never lets two workers take the same job", async () => {
    await send("POST", "/v1/vendors", { name: "Acme Payroll" });
    await addFeed("rss");
    await addFeed("hibp");
    const claims = await Promise.all([feeds().claim(5, 60_000), feeds().claim(5, 60_000), feeds().claim(5, 60_000)]);
    expect(
      claims
        .flat()
        .map((j) => j.id)
        .sort(),
    ).toEqual([1, 2]);
    // A worker whose lease ran out and was taken over writes nothing.
    await due();
    const [late] = await feeds().claim(1, 60_000);
    await due();
    await feeds().claim(5, 60_000);
    expect(await feeds().succeeded(late!, [], { etag: null, lastModified: null })).toBe(false);
  });

  it("pages through alerts with a cursor", async () => {
    await send("POST", "/v1/vendors", { name: "Acme Payroll" });
    await addFeed("rss");
    site.rss = Array.from({ length: 5 }, (_, i) => ({ title: `Acme Payroll breach part ${i}` }));
    await work();
    const page1 = await list("?limit=2");
    const page2 = await list(`?limit=2&before=${page1.next}`);
    const page3 = await list(`?limit=2&before=${page2.next}`);
    expect([...page1.alerts, ...page2.alerts, ...page3.alerts].map((a) => a.id)).toEqual([5, 4, 3, 2, 1]);
    expect(page3.next).toBeNull();
  });

  it("limits the writes that start work, per key", async () => {
    const limited = build({ WRITE_RATE_LIMIT_PER_MINUTE: "2" });
    const fetchNow = (k: string) =>
      inject(limited, { method: "POST", url: "/v1/feeds/1/fetch", headers: { authorization: `Bearer ${k}` } });
    await addFeed("rss");
    expect([(await fetchNow(key)).statusCode, (await fetchNow(key)).statusCode, (await fetchNow(key)).statusCode]).toEqual([202, 202, 429]);
    expect((await fetchNow(otherKey)).statusCode).toBe(404);
  });

  it("reports readiness: draining and a database that is down", async () => {
    expect((await inject(app, "/readyz")).statusCode).toBe(200);
    expect(
      (
        await inject(
          build({}, () => true),
          "/readyz",
        )
      ).json(),
    ).toEqual({ status: "shutting_down" });
    const dead = new pg.Pool({ connectionString: "postgres://x:y@127.0.0.1:1/none", connectionTimeoutMillis: 200 });
    dead.on("error", () => {});
    const down = build({}, () => false, dead);
    expect((await inject(down, "/readyz")).statusCode).toBe(503);
    const failed = await inject(down, { url: "/v1/vendors", headers: { authorization: `Bearer ${key}` } });
    expect(failed.statusCode).toBe(500);
    expect(failed.json()).toEqual({ error: "Internal Server Error" });
    await dead.end();
    expect((await inject(app, "/metrics")).body).toContain("dependency_up");
  });
});
