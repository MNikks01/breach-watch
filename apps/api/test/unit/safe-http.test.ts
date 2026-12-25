import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertSafeUrl, HttpError, isPrivateAddress, request } from "../../src/lib/safe-http.js";
import { sign } from "../../src/modules/alerts/webhook.js";

let base = "";
const server = createServer((req, res) => {
  if (req.url === "/slow") return void setTimeout(() => res.end("late"), 500);
  if (req.url === "/redirect") return void res.writeHead(302, { location: "http://169.254.169.254/" }).end();
  if (req.url === "/big") return void res.end("x".repeat(5_000));
  if (req.url === "/down") return void res.writeHead(503).end();
  if (req.url === "/gone") return void res.writeHead(404).end();
  res.writeHead(200, { etag: '"v1"' }).end("ok");
});
beforeAll(
  () =>
    new Promise<void>((done) =>
      server.listen(0, "127.0.0.1", () => ((base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`), done())),
    ),
);
afterAll(() => new Promise((done) => server.close(done)));
const o = { method: "GET" as const, timeoutMs: 200, maxBytes: 1_000, allowPrivate: true };

describe("safe HTTP", () => {
  it.each(["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.0.1", "::1", "::ffff:10.0.0.1", "fd00::1", "100.64.0.1", "nonsense"])(
    "treats %s as private",
    (ip) => expect(isPrivateAddress(ip)).toBe(true),
  );
  it("treats a public address as public", () => expect(isPrivateAddress("8.8.8.8")).toBe(false));
  it.each([
    ["http://example.com/feed", "must use https"],
    ["https://user:pw@example.com/", "must not contain"],
    ["https://127.0.0.1/feed", "public address"],
    ["https://[::1]/feed", "public address"],
    ["https://169.254.169.254/latest/meta-data", "public address"],
    ["https://localhost/feed", "public address"],
    ["ftp://example.com", "must use https"],
  ])("refuses %s", async (url, message) => {
    await expect(assertSafeUrl(url, false)).rejects.toThrow(message);
  });
  it("answers, with headers", async () => {
    const r = await request(`${base}/`, o);
    expect(r).toMatchObject({ status: 200, body: "ok" });
    expect(r.headers.etag).toBe('"v1"');
  });
  it("refuses a private host at connect time unless allowed", async () => {
    await expect(request(`${base}/`, { ...o, allowPrivate: false })).rejects.toThrow("must use https");
  });
  it.each([
    ["/slow", "timed out", true],
    ["/redirect", "answered 302", false],
    ["/big", "over 1000 bytes", false],
    ["/down", "answered 503", true],
    ["/gone", "answered 404", false],
  ])("%s fails with %s", async (path, message, retryable) => {
    const err = await request(`${base}${path}`, o).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ retryable, message: expect.stringContaining(message) });
  });
  it("signs a webhook body with a timestamp", () => {
    const mac = createHmac("sha256", "whsec_test").update('1700000000.{"a":1}').digest("hex");
    expect(sign("whsec_test", '{"a":1}', 1_700_000_000_000)).toBe(`t=1700000000,v1=${mac}`);
  });
});
