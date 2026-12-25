// k6 run -e BASE_URL=http://localhost:3000 -e API_KEY=bw_load_test_key apps/api/load/k6.js   (after load/seed.sql, on a scratch database)
// Raise RATE_LIMIT_PER_MINUTE and WRITE_RATE_LIMIT_PER_MINUTE on the API: every request comes from one address and one key.
// Analysts browse alerts, vendors and feeds and work through open alerts; an admin keeps importing vendor lists.
import http from "k6/http";
import exec from "k6/execution";
import { check, sleep } from "k6";

const BASE = __ENV.BASE_URL || "http://localhost:3000";
const tagged = (name) => ({
  headers: { authorization: `Bearer ${__ENV.API_KEY}`, "content-type": "application/json" },
  tags: { name },
});

export const options = {
  scenarios: {
    analysts: {
      executor: "ramping-vus",
      exec: "analyst",
      stages: [
        { duration: "10s", target: 30 },
        { duration: "30s", target: 30 },
        { duration: "5s", target: 0 },
      ],
    },
    imports: { executor: "constant-arrival-rate", exec: "importer", rate: 2, timeUnit: "1s", duration: "40s", preAllocatedVUs: 5 },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{name:alerts}": ["p(95)<200"],
    "http_req_duration{name:alert}": ["p(95)<200"],
    "http_req_duration{name:summary}": ["p(95)<200"],
    "http_req_duration{name:vendors}": ["p(95)<200"],
    "http_req_duration{name:search}": ["p(95)<300"],
    "http_req_duration{name:decide}": ["p(95)<300"],
    "http_req_duration{name:import}": ["p(95)<500"],
    checks: ["rate>0.99"],
  },
};

const ok = (name) => ({ [`${name} 200`]: (r) => r.status === 200 });
export function analyst() {
  check(http.get(`${BASE}/v1/summary`, tagged("summary")), ok("summary"));
  const status = ["new", "mention", "dismissed"][Math.floor(Math.random() * 3)];
  const list = http.get(`${BASE}/v1/alerts?status=${status}&limit=25`, tagged("alerts"));
  check(list, ok("alerts"));
  const next = list.json("next");
  if (next) check(http.get(`${BASE}/v1/alerts?status=${status}&limit=25&before=${next}`, tagged("alerts")), ok("alerts"));
  const first = list.json("alerts.0.id");
  if (first) check(http.get(`${BASE}/v1/alerts/${first}`, tagged("alert")), ok("alert"));
  check(http.get(`${BASE}/v1/vendors?limit=50&offset=${Math.floor(Math.random() * 40) * 50}`, tagged("vendors")), ok("vendors"));
  check(http.get(`${BASE}/v1/vendors?q=${Math.floor(Math.random() * 2000)}`, tagged("search")), ok("search"));
  // Each analyst works through open alerts of their own; two may race for one, and the second is told so.
  const mine = http
    .get(`${BASE}/v1/alerts?status=new&limit=1&before=${20001 - exec.vu.idInTest * 300}`, tagged("alerts"))
    .json("alerts.0.id");
  if (mine) {
    const action = Math.random() < 0.5 ? "acknowledge" : "dismiss";
    const res = http.post(`${BASE}/v1/alerts/${mine}/${action}`, '{"note":"load test"}', {
      ...tagged("decide"),
      responseCallback: http.expectedStatuses(200, 409),
    });
    check(res, { "decide answered": (r) => r.status === 200 || r.status === 409 });
  }
  sleep(0.5);
}

export function importer() {
  const n = exec.scenario.iterationInTest;
  const vendors = Array.from({ length: 50 }, (_, i) => ({ name: `Imported ${n}-${i}`, domains: [`imported-${n}-${i}.example`] }));
  const res = http.post(`${BASE}/v1/vendors/import`, JSON.stringify({ vendors }), tagged("import"));
  check(res, { "import 201": (r) => r.status === 201 });
}
