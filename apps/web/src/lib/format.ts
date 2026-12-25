/** "2026-12-22T09:00:00Z" as "22 Dec 2026, 09:00" in UTC, so the server and the browser agree. */
export const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

/** 1 vendor, 2 vendors. */
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

/** One vendor per line, as "Name, domain1 domain2, criticality, owner". Blank lines are skipped. */
export function vendorLines(text: string) {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 1000)
    .map((l) => {
      const [name = "", domains = "", criticality = "", owner = ""] = l.split(",").map((c) => c.trim());
      return {
        name,
        domains: domains.split(/\s+/).filter(Boolean),
        ...(criticality ? { criticality: criticality.toLowerCase() } : {}),
        owner,
      };
    });
}
