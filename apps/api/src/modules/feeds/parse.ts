import { createHash } from "node:crypto";
import { XMLParser } from "fast-xml-parser";
import { z } from "zod";

export type FeedKind = "rss" | "hibp";
/** One story or breach, as a feed published it. Text is plain: markup is removed. */
export interface FeedItem {
  guidHash: string;
  title: string;
  link: string | null;
  summary: string;
  /** The breached site, if the feed names it. */
  domain: string | null;
  publishedAt: string | null;
}
export class FeedError extends Error {}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/** The standard entities and numeric references only: entities that a feed defines itself are never expanded. */
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (all, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? all;
    const code = e[1] === "x" || e[1] === "X" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
/** Plain text of a piece of HTML, on one line. */
export const plain = (html: string, max: number) =>
  decode(decode(html).replace(/<[^>]*>/g, " "))
    .replace(/[\u0000-\u001f\u007f\s]+/g, " ")
    .trim()
    .slice(0, max);
const httpLink = (s: string): string | null => {
  try {
    const u = new URL(s.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString().slice(0, 2000) : null;
  } catch {
    return null;
  }
};
const isoTime = (s: string): string | null => {
  const t = s ? Date.parse(s) : Number.NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const domainOf = (s: string | undefined): string | null => {
  const d = (s ?? "")
    .trim()
    .toLowerCase()
    .replace(/^www\./, "");
  return /^(?=.{3,253}$)([a-z0-9-]+\.)+[a-z]{2,63}$/.test(d) ? d : null;
};

type Node = Record<string, unknown>;
const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && !Array.isArray(v);
/** Text of an XML node, whether the parser gave a string, a number or an object with text and attributes. */
const text = (v: unknown): string => {
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (Array.isArray(v)) return text(v[0]);
  return isNode(v) ? text(v["#text"]) : "";
};
/** An Atom entry's page: the link with rel="alternate" (the default), else its text. */
const atomLink = (v: unknown): string => {
  const pick = (Array.isArray(v) ? v : [v]).filter(isNode).find((l) => (l["@_rel"] ?? "alternate") === "alternate");
  return pick ? text(pick["@_href"]) : text(v);
};
const list = (v: unknown): Node[] => (Array.isArray(v) ? v : [v]).filter(isNode);

const xml = new XMLParser({ ignoreAttributes: false, processEntities: false, parseTagValue: false, trimValues: true });

function parseXml(body: string): FeedItem[] {
  let doc: unknown;
  try {
    doc = xml.parse(body);
  } catch {
    throw new FeedError("The feed is not valid XML");
  }
  if (!isNode(doc)) throw new FeedError("The feed is neither RSS nor Atom");
  // An empty channel parses as "", so a feed with no items is still RSS.
  const rss = isNode(doc.rss) ? (isNode(doc.rss.channel) ? doc.rss.channel : {}) : isNode(doc["rdf:RDF"]) ? doc["rdf:RDF"] : null;
  if (rss) {
    return list(rss.item).map((i) => {
      const title = plain(text(i.title), 300);
      const link = httpLink(text(i.link));
      return {
        guidHash: hash(text(i.guid) || link || title),
        title,
        link,
        summary: plain(text(i.description) || text(i["content:encoded"]), 2000),
        domain: null,
        publishedAt: isoTime(text(i.pubDate) || text(i["dc:date"])),
      };
    });
  }
  if (isNode(doc.feed)) {
    return list(doc.feed.entry).map((e) => {
      const title = plain(text(e.title), 300);
      const link = httpLink(atomLink(e.link));
      return {
        guidHash: hash(text(e.id) || link || title),
        title,
        link,
        summary: plain(text(e.summary) || text(e.content), 2000),
        domain: null,
        publishedAt: isoTime(text(e.published) || text(e.updated)),
      };
    });
  }
  throw new FeedError("The feed is neither RSS nor Atom");
}

/** Have I Been Pwned's list of breaches: https://haveibeenpwned.com/api/v3/breaches (CC BY 4.0, attribution required). */
const Breach = z.object({
  Name: z.string().min(1),
  Title: z.string(),
  Domain: z.string(),
  BreachDate: z.string(),
  AddedDate: z.string(),
  PwnCount: z.number(),
  Description: z.string(),
  DataClasses: z.array(z.string()),
  IsVerified: z.boolean(),
  IsFabricated: z.boolean().default(false),
  IsSpamList: z.boolean().default(false),
});

function parseHibp(body: string): FeedItem[] {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    throw new FeedError("The breach list is not JSON");
  }
  if (!Array.isArray(data)) throw new FeedError("The breach list is not a list");
  // One malformed entry must not hide the others.
  return data.flatMap((raw) => {
    const b = Breach.safeParse(raw);
    if (!b.success || b.data.IsFabricated || b.data.IsSpamList) return [];
    const { data: d } = b;
    const what = d.DataClasses.slice(0, 8).join(", ");
    return [
      {
        guidHash: hash(`hibp:${d.Name}`),
        title: plain(`${d.Title} breach: ${d.PwnCount.toLocaleString("en-GB")} accounts${d.IsVerified ? "" : " (unverified)"}`, 300),
        link: `https://haveibeenpwned.com/Breach/${encodeURIComponent(d.Name)}`,
        summary: plain(`Breached on ${d.BreachDate}. Data: ${what}. ${d.Description}`, 2000),
        domain: domainOf(d.Domain),
        publishedAt: isoTime(d.AddedDate),
      },
    ];
  });
}

/** Items of a feed, newest first by position, without empty titles; at most 500, so a huge feed cannot flood the queue. */
export function parseFeed(kind: FeedKind, body: string): FeedItem[] {
  const items = (kind === "hibp" ? parseHibp(body) : parseXml(body)).filter((i) => i.title !== "");
  return kind === "hibp"
    ? items.sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "")).slice(0, 500)
    : items.slice(0, 500);
}
