import { lookup as dnsLookup, promises as dns, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  blocked.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
  ["64:ff9b::", 96],
] as const)
  blocked.addSubnet(net, prefix, "ipv6");

/** True for loopback, private, link-local (cloud metadata), CGNAT, multicast and reserved addresses, including IPv4-mapped IPv6. */
export function isPrivateAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return blocked.check(mapped[1]!, "ipv4");
  const family = isIP(ip);
  if (family === 0) return true;
  return blocked.check(ip, family === 4 ? "ipv4" : "ipv6");
}

/** A failed call. retryable: the other side may answer later (timeouts, 5xx, 429, network errors). */
export class HttpError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** Refuses URLs this server must never call: credentials in the URL, plain http, and hosts that resolve to private addresses. */
export async function assertSafeUrl(raw: string, allowPrivate: boolean): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError("is not a valid URL", false);
  }
  if (url.username || url.password) throw new HttpError("must not contain a user name or password", false);
  if (url.protocol !== "https:" && !(allowPrivate && url.protocol === "http:")) throw new HttpError("must use https", false);
  if (allowPrivate) return url;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (addresses.length === 0) throw new HttpError("host does not resolve", true);
  if (addresses.some(isPrivateAddress)) throw new HttpError("must point to a public address", false);
  return url;
}

export interface RequestOptions {
  method: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
  maxBytes: number;
  allowPrivate: boolean;
}
export interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/**
 * One HTTP request to a URL that a customer chose. The private-address check runs again inside the DNS lookup at connect
 * time, so a host that re-resolves to a private address (DNS rebinding) is still refused. Redirects are not followed, and the
 * whole exchange has a deadline and a size limit. 304 counts as an answer; other statuses outside 2xx are errors.
 */
export async function request(rawUrl: string, o: RequestOptions): Promise<Reply> {
  const url = await assertSafeUrl(rawUrl, o.allowPrivate);
  const lookup = ((
    hostname: string,
    options: object,
    cb: (err: Error | null, address: string | LookupAddress[], family?: number) => void,
  ) =>
    dnsLookup(hostname, { ...options, all: true }, (err, list) => {
      if (err) return cb(err, []);
      if (!o.allowPrivate && list.some((a) => isPrivateAddress(a.address)))
        return cb(new HttpError("must point to a public address", false), []);
      if ((options as { all?: boolean }).all) return cb(null, list);
      cb(null, list[0]!.address, list[0]!.family);
    })) as typeof dnsLookup;
  const client = url.protocol === "https:" ? https : http;
  return new Promise<Reply>((resolve, reject) => {
    let settled = false;
    const fail = (err: HttpError) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      req.destroy();
      reject(err);
    };
    const req = client.request(
      url,
      {
        method: o.method,
        lookup,
        timeout: o.timeoutMs,
        headers: {
          "user-agent": "breach-watch/0.1",
          ...o.headers,
          ...(o.body === undefined ? {} : { "content-length": Buffer.byteLength(o.body) }),
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status !== 304 && (status < 200 || status >= 300))
          return fail(new HttpError(`answered ${status}`, status >= 500 || status === 429 || status === 408, status));
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > o.maxBytes) fail(new HttpError(`reply is over ${o.maxBytes} bytes`, false, status));
          else chunks.push(chunk);
        });
        res.on("error", () => fail(new HttpError("connection dropped", true, status)));
        res.on("end", () => {
          if (settled) return;
          settled = true;
          clearTimeout(deadline);
          resolve({ status, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") });
        });
      },
    );
    const deadline = setTimeout(() => fail(new HttpError(`timed out after ${o.timeoutMs} ms`, true)), o.timeoutMs);
    req.on("error", (err) => fail(err instanceof HttpError ? err : new HttpError("could not connect", true)));
    req.end(o.body);
  });
}
