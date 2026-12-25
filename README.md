# Breach Watch

A security team lists its vendors. Breach Watch reads public breach lists and security news on a schedule, finds every story that names one of those vendors, and asks whether it reports an incident at that vendor. The answer is an alert with one plain reason, posted to the team's webhook at the feed's next fetch, often before the vendor itself writes to its customers.

![breach-watch demo](docs/demo.gif)

## Features

- **Vendor list:** name, domains, aliases, criticality and owner. Paste a whole list at once (one per line, or `POST /v1/vendors/import` with up to 1,000). A vendor added or changed later is checked against the stories of the last 90 days.
- **Feeds:** any RSS or Atom feed, and the [Have I Been Pwned breach list](https://haveibeenpwned.com/api/v3/breaches) (CC BY 4.0), which names the breached domain. Fetched every 5 to 1,440 minutes with conditional GETs, so an unchanged feed costs one 304.
- **Matching:** a vendor's domain or any subdomain of it (`mail.acme.com`, never `notacme.com`), or its name or an alias as whole words, without legal suffixes, accents or case. Names that are ordinary words (Box, Square, Notion) match by domain only.
- **Judging:** with `ANTHROPIC_API_KEY`, Claude says whether the story is an **incident** at the vendor, a **possible** one (same name, the vendor's own supplier, an unconfirmed claim) or only a **mention**, and why. Without a key, or when Claude keeps failing, keyword rules decide. A breach list that names the vendor's own domain is always an incident.
- **Alerts:** incidents and possible incidents are open alerts that someone acknowledges or dismisses, with a note. Mentions are kept apart so the open list stays short. Each open alert is posted once to the webhook, signed.

| Endpoint                                           | Auth    | Purpose                                                                           |
| -------------------------------------------------- | ------- | --------------------------------------------------------------------------------- |
| `GET /v1/vendors?q&limit&offset`                   | API key | Vendors, most critical first, with their open alerts                              |
| `POST /v1/vendors`                                 | API key | `{name, domains, aliases, criticality, owner}`. `Idempotency-Key` supported       |
| `POST /v1/vendors/import`                          | API key | `{vendors: [...]}`, up to 1,000. Names already on the list are skipped            |
| `GET`, `PUT`, `DELETE /v1/vendors/:id`             | API key | One vendor; change it; stop watching it (its alerts stay)                         |
| `GET`, `POST /v1/feeds`                            | API key | Feeds and their last fetch; add `{kind: rss or hibp, name, url, intervalMinutes}` |
| `POST /v1/feeds/:id/fetch`, `DELETE /v1/feeds/:id` | API key | Fetch at the next poll; remove                                                    |
| `GET /v1/alerts?status&vendorId&limit&before`      | API key | Alerts, newest first, by status; `before` is the cursor from `next`               |
| `GET /v1/alerts/:id`                               | API key | The alert, the story and why it was flagged                                       |
| `POST /v1/alerts/:id/acknowledge`, `/dismiss`      | API key | `{note}`. A dismissed alert stays dismissed                                       |
| `GET /v1/summary`                                  | API key | Alert counts by status                                                            |
| `GET`, `PUT /v1/settings`                          | API key | Webhook URL. A new URL gets a new signing secret, shown once                      |
| `GET /healthz`, `/readyz`, `/metrics`              | no      | Liveness, readiness (Postgres; fails while draining), Prometheus                  |

Each API key is one team and sees only its own vendors, feeds and alerts. Another team's return 404, and a story in one team's feed never matches another team's vendor.

**Webhook:** `POST` with `{type: "vendor.incident", alert: {id, verdict, reason, vendor, title, link, domain, publishedAt, feed}}`. `x-breach-watch-signature: t=<unix>,v1=<hex>` is an HMAC-SHA256 of `<t>.<body>` with the secret; refuse old `t` values. A failed delivery is retried up to 6 times with backoff, with the same `x-breach-watch-delivery` id, so drop repeats by it.

**Frontend:** built, because the work is a triage queue: someone reads each alert, checks the story and acknowledges or dismisses it. The Next.js app calls the API server-side with one API key, which never reaches the browser. It has no login of its own: deploy it behind SSO or a VPN.

## Run

```bash
cp .env.example .env                          # set POSTGRES_PASSWORD
docker compose up -d --build --wait           # postgres, api on :3000, worker, web on :3001
docker compose exec api node dist/keys.js web # prints an API key once: put it in .env as WEB_API_KEY
docker compose up -d --wait web
```

Then add vendors and feeds in the web app, or with the API. To try it without the internet, the demo adds a stand-in news feed, breach list and webhook receiver at `http://feeds:8080`, with made-up companies:

```bash
docker compose -f docker-compose.yml -f docker-compose.demo.yml up -d --wait
scripts/smoke.sh http://localhost:3000 "$(docker compose exec -T api node dist/keys.js smoke)"   # vendors, feeds, alerts, webhook
curl -X POST localhost:8080/publish                                                              # a new story appears in the feed
```

The vendors in `apps/api/demo/vendors.txt` can be pasted into the Vendors page. The demo lets the API and worker call plain-http, private addresses (`ALLOW_PRIVATE_URLS=true`), so never use it in production.

Development needs Node 24, pnpm 12 and Docker:

```bash
pnpm install && pnpm lint && pnpm typecheck && pnpm build
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm test  # integration tests skip without it
cd apps/web && pnpm e2e                                                      # Playwright, against the demo stack
```

## Tech

```
apps/api/   Express 5: TypeScript (ESM, strict), Postgres 17 via pg, zod, pino, prom-client, Sentry, Anthropic SDK, fast-xml-parser
  src/modules/vendors/   matching.ts (domains and names, indexed), repository, routes
  src/modules/feeds/     parse.ts (RSS, Atom, Have I Been Pwned), service.ts (one fetch), repository (stories, matches, backfill)
  src/modules/judge/     claude.ts, rules.ts, service.ts (Claude, then rules)
  src/modules/alerts/    alerts, decisions, webhook.ts (signed deliveries)
  src/modules/settings/, auth/, health/
  src/lib/safe-http.ts   the only way out: HTTPS, public addresses, no redirects, time and size limits
  src/worker.ts          fetches feeds, checks new vendors, judges, delivers
  demo/                  the stand-in feeds and webhook, demo vendors
apps/web/   Next.js 16 (App Router, React 19, Tailwind 4), server-rendered; writes via server actions
ops/prometheus/  scrape config, p95/p99 recording rules, alerts
scripts/    smoke.sh, backup.sh, restore.sh, backup-restore-test.sh
```

**Type safety:** TypeScript strict with `noUncheckedIndexedAccess`, and typescript-eslint's type-checked rules. Every SQL query has a typed row. zod validates env, requests, every Have I Been Pwned entry, Claude's answers and every API response the web app reads. The XML parser never expands entities a feed defines, and markup is stripped to plain text.

**Operations:**

- **Queue:** feeds, judgements and deliveries are Postgres rows claimed with `SKIP LOCKED` and a lease. Workers can be added; a dead worker's job is picked up again, and a worker whose lease was taken over writes nothing.
- **Exactly once where it matters:** a story is stored once per feed (unique guid hash), a vendor matches it once (unique pair), and an alert is delivered once (unique per match), each in the transaction that makes it.
- **Failures:** every call out has a time limit and a size limit. A feed that fails is tried again with backoff, never later than its own interval. Claude is retried on overload and timeouts, then the rules decide. A webhook is retried on 5xx, 429 and timeouts, 6 times in all.
- **Database pool:** `DB_POOL_MAX` is 10 per process. Keep (API + worker replicas) × 10 below Postgres `max_connections` (100 by default, so up to 9 processes).
- **Shutdown:** SIGTERM fails readiness, drains requests, lets running jobs finish, then closes the pool under `SHUTDOWN_TIMEOUT_MS`. `docker compose stop` exits 0 for every service.
- **What to watch:** `ops/prometheus/alerts.yml` covers the API or worker down, 5xx rate, p99 latency, readiness, a stalled worker, work piling up, feeds that keep failing, webhooks that fail (critical: incidents are not reaching anyone) and failing Claude calls. `docker compose --profile monitoring up` starts Prometheus on :9090. Errors go to Sentry when `SENTRY_DSN` is set.
- **Rollback:** images are tagged with the git SHA, so a rollback redeploys the previous tag. Migrations only add (expand, then contract in a later release), so the previous image still runs.
- **Backups:** `backup.sh` and `restore.sh` use `pg_dump` and `pg_restore`. `backup-restore-test.sh` restores into a scratch database and compares row counts.

**Security:** feeds and webhooks are URLs that a customer types, so they are the attack surface. They must be HTTPS without credentials, and must resolve to a public address, checked when saved and again inside the DNS lookup of every connection (DNS rebinding). Redirects are never followed. Replies are cut off at `FETCH_MAX_BYTES`. Feed text is treated as data: Claude is told so, and its tags are escaped; the web app shows it as text and links only to http(s) pages, with `noopener`. API keys are random, stored as SHA-256 hashes and shown once. Rate limits apply per IP, and per key for imports, new feeds and "fetch now". CORS allows only `CORS_ORIGINS` (none by default). Credential headers stay out of the logs, and clients never see 5xx details. Containers run as non-root, read-only, with all capabilities dropped. With an Anthropic key, the story and the vendor's name and domains go to Claude. `.trivyignore` lists two busybox findings that had no published fix, with an expiry date.

**Measured** (API on the host, Postgres in Docker, MacBook, k6 for 45 s): 100,000 stories, 2,000 vendors and 20,000 matches in the database. 30 analysts read the summary, page through alerts, open one, list and search vendors and acknowledge or dismiss alerts, while 2 lists of 50 vendors are imported per second. That is 13,841 requests at 307 req/s with 0 failures. p95 was 33 ms for an alert list, 17 ms for one alert, 42 ms for the summary, 70 ms for the vendor list, 69 ms for a search, 19 ms for a decision and 43 ms for an import. One fetch of 500 new stories, matched against 6,050 vendors, took 0.2 s (7.3 s before vendors were indexed by domain and first word). Checking a new vendor against 5,000 recent stories took 28 ms.

## Tradeoffs

- **Not run live:** Claude was tested against a stand-in, so its prompt and its verdicts on real news are unproven. The feeds in the tests and the demo are made up. The parser was run once on the real Have I Been Pwned list (it keeps the newest 500 of 1,065 breaches) and on two real security news feeds, but nothing was watched over time.
- **Keyword rules are blunt:** without Claude, "Retailer breached; its payroll provider Acme was not affected" is a possible incident for Acme. That is why mentions and possibles are kept apart from incidents.
- **Public sources only:** no dark-web, paste-site or ransomware leak-site monitoring, and no paid threat feeds. Those need licences and care with what is downloaded.
- **Fourth parties are not modelled:** a breach at your vendor's own supplier is flagged only if it names your vendor.
- **Webhook only:** no email or Slack alerts yet; a webhook can feed either.
- **The backfill checks the newest 5,000 stories** of the last 90 days per vendor, and vendor search is a plain `ILIKE`; both are fine at thousands of vendors and need an index or a prefilter at much more.
- **No pgvector and no Redis:** nothing is searched by meaning, and one Postgres table is enough as a queue.
