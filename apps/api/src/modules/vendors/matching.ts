/** A vendor as the matcher needs it. */
export interface Watched {
  id: number;
  name: string;
  domains: string[];
  aliases: string[];
}
export interface Hit {
  vendorId: number;
  on: "domain" | "name";
}

/** Lower case, without accents, punctuation as spaces: "Société Générale S.A." is "societe generale s a". */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const words = (s: string) =>
  fold(s)
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const LEGAL =
  /\b(inc|incorporated|ltd|limited|llc|llp|plc|gmbh|ag|sa|sas|sarl|bv|nv|ab|as|oy|spa|srl|corp|corporation|co|company|group|holdings)\b/g;
const core = (name: string) => words(name).replace(LEGAL, " ").replace(/\s+/g, " ").trim();

/**
 * Names that are ordinary words or too short match only by domain: "Box", "Square" or "Notion" in a story is usually not the
 * company. Claude, when enabled, settles the rest.
 */
const COMMON = new Set(
  "apple amazon box square notion slack zoom ring nest target shell orange sky three vodafone echo atlas mercury delta apex fusion summit pulse core bolt wave signal unity matrix pilot".split(
    " ",
  ),
);
export const nameIsAmbiguous = (name: string) => {
  const c = core(name);
  return c.length < 4 || (!c.includes(" ") && COMMON.has(c));
};

const HOST = /[a-z0-9-]+(\.[a-z0-9-]+)+/g;
/** "mail.acme.com" and its parents with two labels or more: mail.acme.com, acme.com. */
const parents = (host: string) => {
  const labels = host.split(".");
  return labels.slice(0, -1).map((_, i) => labels.slice(i).join("."));
};
const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => void (map.get(key) ?? map.set(key, []).get(key)!).push(value);

/**
 * Indexes the vendors once, for many items: which vendors an item names, by its breached domain, a domain or subdomain in
 * the text ("acme.com" finds "mail.acme.com", not "notacme.com"), or a name or alias as whole words. The work per item
 * grows with the item's length, not with the number of vendors.
 */
export function matcher(vendors: Watched[]): (item: { title: string; summary: string; domain: string | null }) => Hit[] {
  const byDomain = new Map<string, number[]>();
  const byFirstWord = new Map<string, { id: number; name: string }[]>();
  for (const v of vendors) {
    for (const d of v.domains) push(byDomain, d.toLowerCase().replace(/^www\./, ""), v.id);
    for (const n of [v.name, ...v.aliases]) {
      const name = core(n);
      if (name && !nameIsAmbiguous(n)) push(byFirstWord, name.split(" ")[0]!, { id: v.id, name: ` ${name} ` });
    }
  }
  return (item) => {
    const text = fold(`${item.title} ${item.summary}`);
    const found = new Map<number, Hit["on"]>();
    for (const host of [...(item.domain ? [item.domain.toLowerCase()] : []), ...(text.match(HOST) ?? [])])
      for (const d of parents(host)) for (const id of byDomain.get(d) ?? []) found.set(id, "domain");
    // Host names are left out of name matching: "acmepay.community" does not name AcmePay.
    const plainWords = ` ${words(text.replace(HOST, " "))} `;
    for (const w of new Set(plainWords.trim().split(" ")))
      for (const { id, name } of byFirstWord.get(w) ?? []) if (!found.has(id) && plainWords.includes(name)) found.set(id, "name");
    return [...found].map(([vendorId, on]) => ({ vendorId, on }));
  };
}

/** Which vendors one item names. */
export const match = (item: { title: string; summary: string; domain: string | null }, vendors: Watched[]): Hit[] => matcher(vendors)(item);
