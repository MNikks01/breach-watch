-- Load-test data on a scratch database (after migrations): one key (bw_load_test_key), 2,000 vendors, 2 feeds,
-- 100,000 stories and 20,000 matches, 2,000 of them open alerts.
-- psql "$DATABASE_URL" -f apps/api/load/seed.sql
BEGIN;
INSERT INTO api_keys (id, name, key_hash) VALUES (1, 'load', encode(sha256('bw_load_test_key'::bytea), 'hex'));
SELECT setval('api_keys_id_seq', 1);
INSERT INTO vendors (api_key_id, name, domains, criticality, owner, scanned_at)
SELECT 1, 'Vendor ' || g, ARRAY['vendor' || g || '.example'], (ARRAY['critical', 'high', 'normal'])[1 + g % 3], 'Team ' || g % 20, now()
FROM generate_series(1, 2000) g;
INSERT INTO feeds (api_key_id, kind, name, url, next_run) VALUES
  (1, 'rss', 'News', 'http://127.0.0.1:1/news.xml', now() + interval '1 day'),
  (1, 'hibp', 'Breaches', 'http://127.0.0.1:1/breaches.json', now() + interval '1 day');
INSERT INTO items (feed_id, api_key_id, guid_hash, title, summary, published_at, created_at)
SELECT 1 + g % 2, 1, encode(sha256(('item' || g)::bytea), 'hex'), 'Vendor ' || (1 + g % 2000) || ' story ' || g, 'Summary of story ' || g,
  now() - g * interval '1 minute', now() - g * interval '1 minute'
FROM generate_series(1, 100000) g;
INSERT INTO matches (api_key_id, vendor_id, item_id, matched_on, status, verdict, reason, judged_by)
SELECT 1, 1 + g % 2000, g * 5, 'name', s.status, s.verdict, 'Seeded for the load test.', 'rules'
FROM generate_series(1, 20000) g
CROSS JOIN LATERAL (SELECT CASE WHEN g % 10 = 0 THEN 'new' WHEN g % 10 < 4 THEN 'dismissed' ELSE 'mention' END AS status) st
CROSS JOIN LATERAL (SELECT st.status, CASE st.status WHEN 'mention' THEN 'mention' ELSE 'incident' END AS verdict) s;
COMMIT;
ANALYZE;
