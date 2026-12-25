import { describe, expect, it } from "vitest";
import { FeedError, parseFeed, plain } from "../../src/modules/feeds/parse.js";

const rss = `<?xml version="1.0"?>
<!DOCTYPE rss [<!ENTITY boom "BOOMBOOMBOOMBOOM">]>
<rss version="2.0"><channel><title>News</title>
  <item><title>Acme Payroll hit by &amp;amp; ransomware &boom;</title><link>https://news.example/acme</link>
    <guid>n-1</guid><pubDate>Tue, 22 Dec 2026 09:00:00 GMT</pubDate>
    <description><![CDATA[<p>Attackers took <b>payroll</b> data &#8212; customers told.</p>]]></description></item>
  <item><title>Second story</title><link>javascript:alert(1)</link></item>
  <item><title></title></item>
</channel></rss>`;
const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>tag:1</id><title type="html">Atom &lt;i&gt;story&lt;/i&gt;</title>
  <link rel="self" href="https://x.example/self"/><link href="https://x.example/story"/><updated>2026-12-20T10:00:00Z</updated>
  <summary>About Globex</summary></entry></feed>`;
const breach = {
  Name: "Acme",
  Title: "Acme",
  Domain: "WWW.Acme.com",
  BreachDate: "2026-12-01",
  AddedDate: "2026-12-23T18:38:13Z",
  PwnCount: 4571203,
  Description: 'In December, <a href="https://acme.com">Acme</a> lost data.',
  DataClasses: ["Email addresses", "Names"],
  IsVerified: true,
  IsFabricated: false,
  IsSpamList: false,
};

describe("parseFeed", () => {
  it("reads RSS as plain text and never expands entities the feed defines", () => {
    const [first, second, ...rest] = parseFeed("rss", rss);
    expect(first).toMatchObject({
      title: "Acme Payroll hit by & ransomware &boom;",
      link: "https://news.example/acme",
      summary: "Attackers took payroll data — customers told.",
      publishedAt: "2026-12-22T09:00:00.000Z",
      domain: null,
    });
    expect(second!.link).toBeNull();
    expect(rest).toEqual([]);
    expect(first!.guidHash).toMatch(/^[0-9a-f]{64}$/);
  });
  it("reads Atom and picks the alternate link", () => {
    expect(parseFeed("rss", atom)[0]).toMatchObject({ title: "Atom story", link: "https://x.example/story", summary: "About Globex" });
  });
  it("reads the Have I Been Pwned list, newest first, with the breached domain", () => {
    const items = parseFeed(
      "hibp",
      JSON.stringify([
        { ...breach, Name: "Old", AddedDate: "2020-01-01T00:00:00Z" },
        breach,
        { Name: 1 },
        { ...breach, Name: "Spam", IsSpamList: true },
      ]),
    );
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      title: "Acme breach: 4,571,203 accounts",
      domain: "acme.com",
      link: "https://haveibeenpwned.com/Breach/Acme",
      summary: "Breached on 2026-12-01. Data: Email addresses, Names. In December, Acme lost data.",
    });
  });
  it.each([
    ["rss", "not xml <"],
    ["rss", "<html><body>hi</body></html>"],
    ["hibp", "{}"],
    ["hibp", "<html>"],
  ] as const)("refuses %s %s", (kind, body) => {
    expect(() => parseFeed(kind, body)).toThrow(FeedError);
  });
  it("reads an RSS feed with no items", () => expect(parseFeed("rss", "<rss><channel></channel></rss>")).toEqual([]));
  it("caps a feed at 500 items", () => {
    const many = `<rss><channel>${"<item><title>t</title></item>".repeat(600)}</channel></rss>`;
    expect(parseFeed("rss", many)).toHaveLength(500);
  });
  it("strips control characters", () => expect(plain("a\u0000b\nc", 10)).toBe("a b c"));
});
