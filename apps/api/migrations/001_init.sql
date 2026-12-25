CREATE TABLE api_keys (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  key_hash    char(64) NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

-- One row per company (API key): where alerts are sent.
CREATE TABLE settings (
  api_key_id      bigint PRIMARY KEY REFERENCES api_keys(id),
  webhook_url     text,
  -- Signs each delivery. It must be readable to sign, so it is stored as it is, not hashed.
  webhook_secret  text
);

CREATE TABLE vendors (
  id           bigserial PRIMARY KEY,
  api_key_id   bigint NOT NULL REFERENCES api_keys(id),
  name         text NOT NULL,
  domains      text[] NOT NULL DEFAULT '{}',
  aliases      text[] NOT NULL DEFAULT '{}',
  criticality  text NOT NULL DEFAULT 'normal' CHECK (criticality IN ('critical', 'high', 'normal')),
  owner        text NOT NULL DEFAULT '',
  active       boolean NOT NULL DEFAULT true,
  -- Null until the worker has checked recent items for this vendor.
  scanned_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
-- Active only: a removed vendor can be added again.
CREATE UNIQUE INDEX vendors_name_idx ON vendors (api_key_id, lower(name)) WHERE active;
CREATE INDEX vendors_unscanned_idx ON vendors (id) WHERE active AND scanned_at IS NULL;

CREATE TABLE feeds (
  id                bigserial PRIMARY KEY,
  api_key_id        bigint NOT NULL REFERENCES api_keys(id),
  kind              text NOT NULL CHECK (kind IN ('rss', 'hibp')),
  name              text NOT NULL,
  url               text NOT NULL,
  interval_minutes  int NOT NULL DEFAULT 30 CHECK (interval_minutes BETWEEN 5 AND 1440),
  active            boolean NOT NULL DEFAULT true,
  next_run          timestamptz NOT NULL DEFAULT now(),
  -- Failed fetches in a row, for the backoff.
  attempts          int NOT NULL DEFAULT 0,
  -- Counts claims; a worker writes only while its claim is the latest.
  claims            bigint NOT NULL DEFAULT 0,
  etag              text,
  last_modified     text,
  last_ok_at        timestamptz,
  last_error        text,
  items_seen        int NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX feeds_url_idx ON feeds (api_key_id, url) WHERE active;
CREATE INDEX feeds_due_idx ON feeds (next_run) WHERE active;

-- What a feed published. The same story twice in one feed is one item.
CREATE TABLE items (
  id            bigserial PRIMARY KEY,
  feed_id       bigint NOT NULL REFERENCES feeds(id),
  api_key_id    bigint NOT NULL REFERENCES api_keys(id),
  guid_hash     char(64) NOT NULL,
  title         text NOT NULL,
  link          text,
  summary       text NOT NULL DEFAULT '',
  -- Set by feeds that name the breached site, such as Have I Been Pwned.
  domain        text,
  published_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (feed_id, guid_hash)
);
CREATE INDEX items_recent_idx ON items (api_key_id, created_at DESC);

-- A vendor named in an item. Judged first: only an incident at the vendor becomes an alert people see.
CREATE TABLE matches (
  id           bigserial PRIMARY KEY,
  api_key_id   bigint NOT NULL REFERENCES api_keys(id),
  vendor_id    bigint NOT NULL REFERENCES vendors(id),
  item_id      bigint NOT NULL REFERENCES items(id),
  matched_on   text NOT NULL CHECK (matched_on IN ('domain', 'name')),
  status       text NOT NULL DEFAULT 'judging' CHECK (status IN ('judging', 'new', 'acknowledged', 'dismissed', 'mention')),
  verdict      text CHECK (verdict IN ('incident', 'possible', 'mention')),
  reason       text,
  judged_by    text CHECK (judged_by IN ('claude', 'rules')),
  note         text,
  attempts     int NOT NULL DEFAULT 0,
  run_after    timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (vendor_id, item_id)
);
CREATE INDEX matches_judging_idx ON matches (run_after) WHERE status = 'judging';
CREATE INDEX matches_list_idx ON matches (api_key_id, status, id DESC);
CREATE INDEX matches_vendor_idx ON matches (vendor_id, id DESC);
CREATE INDEX matches_item_idx ON matches (item_id);

-- Alerts to send to the company's webhook, written with the change they report.
CREATE TABLE deliveries (
  id          bigserial PRIMARY KEY,
  api_key_id  bigint NOT NULL REFERENCES api_keys(id),
  match_id    bigint NOT NULL REFERENCES matches(id),
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'skipped')),
  attempts    int NOT NULL DEFAULT 0,
  run_after   timestamptz NOT NULL DEFAULT now(),
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (match_id)
);
CREATE INDEX deliveries_due_idx ON deliveries (run_after) WHERE status IN ('queued', 'sending');

-- Stored responses for Idempotency-Key retries on create endpoints; rows older than 24 h are replaced on reuse.
CREATE TABLE idempotency_keys (
  api_key_id    bigint NOT NULL REFERENCES api_keys(id),
  key           text NOT NULL,
  request_hash  char(64) NOT NULL,
  status_code   int,
  response      jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (api_key_id, key)
);
CREATE INDEX idempotency_keys_created_idx ON idempotency_keys (created_at);
