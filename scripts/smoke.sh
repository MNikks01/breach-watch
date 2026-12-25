#!/usr/bin/env bash
# Smoke test a deployed stack: health, readiness, and (with an API key) the main flow: add vendors and two feeds, wait for the
# worker to fetch, match and judge them, then acknowledge an alert and check the webhook got it.
# The feeds must be reachable from the worker: by default the demo feed server of docker-compose.demo.yml.
# Use a key made for this test: it adds vendors, feeds and a webhook to its own account.
# Usage: scripts/smoke.sh <base-url> [api-key] [feeds-url-as-the-worker-sees-it] [feeds-url-from-here]
set -euo pipefail
BASE="${1:?usage: smoke.sh <base-url> [api-key] [feeds-url] [feeds-url-from-here]}"
KEY="${2:-}"
FEEDS="${3:-http://feeds:8080}"
FEEDS_HERE="${4:-http://localhost:8080}"
fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

[ "$(status "$BASE/healthz")" = 200 ] || fail "healthz"
[ "$(status "$BASE/readyz")" = 200 ] || fail "readyz"
[ "$(status "$BASE/v1/alerts")" = 401 ] || fail "alerts were served without a key"

if [ -n "$KEY" ]; then
  AUTH=(-H "authorization: Bearer $KEY" -H "content-type: application/json")
  send() { curl -sf -X "$1" "$BASE$2" "${AUTH[@]}" -d @-; }
  get() { curl -sf "$BASE$1" "${AUTH[@]}"; }
  id_of() { grep -o '"id":[0-9]*' | head -1 | grep -o '[0-9]*'; }

  echo '{"vendors":[{"name":"Northwind Payroll","domains":["northwind-payroll.example"],"criticality":"critical"},{"name":"Initech Cloud","domains":["initech-cloud.example"]},{"name":"Globex Logistics"}]}' \
    | send POST /v1/vendors/import | grep -q '"added"' || fail "import vendors"
  echo "{\"webhookUrl\":\"$FEEDS/hook\"}" | send PUT /v1/settings | grep -q '"secret":"whsec_' || fail "set the webhook"
  NEWS=$(echo "{\"kind\":\"rss\",\"name\":\"News\",\"url\":\"$FEEDS/news.xml\"}" | send POST /v1/feeds | id_of) || fail "add the news feed"
  echo "{\"kind\":\"hibp\",\"name\":\"Breaches\",\"url\":\"$FEEDS/breaches.json\"}" | send POST /v1/feeds | id_of >/dev/null || fail "add the breach list"
  [ "$(status -X POST "$BASE/v1/feeds/$NEWS/fetch" "${AUTH[@]}")" = 202 ] || fail "fetch now"
  for _ in $(seq 1 60); do SUMMARY=$(get /v1/summary); echo "$SUMMARY" | grep -q '"new":2' && echo "$SUMMARY" | grep -q '"mention":1' && break; sleep 1; done
  echo "$SUMMARY" | grep -q '"new":2' || fail "two open alerts were expected: $SUMMARY"
  ALERTS=$(get "/v1/alerts?status=new")
  echo "$ALERTS" | grep -q 'Northwind Payroll confirms ransomware attack' || fail "the ransomware story is not an alert: $ALERTS"
  echo "$ALERTS" | grep -q 'Initech Cloud breach' || fail "the breach list entry is not an alert: $ALERTS"
  ID=$(echo "$ALERTS" | id_of)
  echo '{"note":"smoke test"}' | send POST "/v1/alerts/$ID/acknowledge" | grep -q '"status":"acknowledged"' || fail "acknowledge"
  [ "$(status -X POST "$BASE/v1/alerts/$ID/acknowledge" "${AUTH[@]}" -d '{}')" = 409 ] || fail "an alert was acknowledged twice"
  if curl -sf "$FEEDS_HERE/healthz" >/dev/null 2>&1; then
    for _ in $(seq 1 30); do curl -sf "$FEEDS_HERE/hook" | grep -q '"received":[2-9]' && break; sleep 1; done
    curl -sf "$FEEDS_HERE/hook" | grep -q '"received":[2-9]' || fail "the webhook did not get both alerts"
  fi
fi
echo "smoke ok: $BASE"
