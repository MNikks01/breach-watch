// A stand-in for the outside world, for the demo and the smoke test: a security news feed, a breach list in the
// Have I Been Pwned format, and a webhook receiver. Every company here is made up.
// node apps/api/demo/feeds.mjs [port]
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? process.env.PORT ?? 8080);
const now = Date.now();
const ago = (h) => new Date(now - h * 3_600_000).toUTCString();
const news = [
  [
    "Northwind Payroll confirms ransomware attack",
    "Northwind Payroll says attackers encrypted systems and copied payroll files for some clients.",
    3,
  ],
  ["Globex Logistics opens a new hub in Rotterdam", "The freight firm Globex Logistics expands its European network.", 5],
  ["Breach at a dental booking service", "Patient records leaked from portal.umbrella-health.example, researchers say.", 8],
  [
    "Retailer hit by card skimming; Contoso Mail says its systems were not involved",
    "The retailer named its email provider Contoso Mail as unaffected.",
    12,
  ],
  ["Weekly roundup: phishing kits and patch Tuesday", "A look at the week in security.", 20],
];
const later = [
  [
    "Tyrell Storage investigates unauthorised access to customer backups",
    "Tyrell Storage told customers it found an intruder in a backup cluster.",
    0,
  ],
];
let published = 0;
const breaches = [
  ["InitechCloud", "Initech Cloud", "initech-cloud.example", 48210, ["Email addresses", "Names", "Passwords"]],
  ["Hooli", "Hooli", "hooli.example", 1200000, ["Email addresses", "IP addresses"]],
];
const hooks = [];

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const rss = () =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>Demo security news</title>${[...later.slice(0, published), ...news]
    .map(
      ([title, summary, h], i) =>
        `<item><title>${esc(title)}</title><link>https://news.example/${i}</link><guid>${esc(title)}</guid><pubDate>${ago(h)}</pubDate><description>${esc(summary)}</description></item>`,
    )
    .join("")}</channel></rss>`;
const hibp = () =>
  JSON.stringify(
    breaches.map(([Name, Title, Domain, PwnCount, DataClasses], i) => ({
      Name,
      Title,
      Domain,
      BreachDate: new Date(now - (10 + i) * 86_400_000).toISOString().slice(0, 10),
      AddedDate: new Date(now - (i + 1) * 3_600_000).toISOString(),
      PwnCount,
      Description: `${Title} suffered a data breach.`,
      DataClasses,
      IsVerified: true,
      IsFabricated: false,
      IsSpamList: false,
    })),
  );

createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (req.url === "/news.xml") return void res.writeHead(200, { "content-type": "application/rss+xml" }).end(rss());
    if (req.url === "/breaches.json") return void res.writeHead(200, { "content-type": "application/json" }).end(hibp());
    if (req.url === "/publish" && req.method === "POST") {
      published = Math.min(later.length, published + 1);
      return void res.writeHead(200).end("published\n");
    }
    if (req.url === "/hook" && req.method === "POST") {
      hooks.push({ at: new Date().toISOString(), signature: req.headers["x-breach-watch-signature"], body: JSON.parse(body) });
      console.log(`webhook: ${hooks.at(-1).body.alert.vendor.name}: ${hooks.at(-1).body.alert.title}`);
      return void res.writeHead(200).end();
    }
    if (req.url === "/hook")
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ received: hooks.length, hooks }));
    if (req.url === "/healthz") return void res.writeHead(200).end("ok");
    res.writeHead(404).end();
  });
}).listen(port, "0.0.0.0", () => console.log(`demo feeds on :${port}`));
