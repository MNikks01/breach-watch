import { describe, expect, it } from "vitest";
import { judgeByRules } from "../../src/modules/judge/rules.js";
import { match, matcher, nameIsAmbiguous, type Watched } from "../../src/modules/vendors/matching.js";

const acme: Watched = { id: 1, name: "Acme Payroll Ltd", domains: ["acmepay.com"], aliases: ["AcmePay"] };
const box: Watched = { id: 2, name: "Box", domains: ["box.com"], aliases: [] };
const soc: Watched = { id: 3, name: "Société Générale", domains: [], aliases: [] };
const story = (title: string, summary = "", domain: string | null = null) => ({ title, summary, domain });

describe("match", () => {
  it("finds a vendor by name without its legal suffix, by alias, by domain and by subdomain", () => {
    expect(match(story("Acme Payroll confirms breach"), [acme])).toEqual([{ vendorId: 1, on: "name" }]);
    expect(match(story("x", "AcmePay customers warned"), [acme])).toEqual([{ vendorId: 1, on: "name" }]);
    expect(match(story("x", "phishing from login.acmepay.com"), [acme])).toEqual([{ vendorId: 1, on: "domain" }]);
    expect(match(story("x", "", "eu.acmepay.com"), [acme])).toEqual([{ vendorId: 1, on: "domain" }]);
  });
  it("needs whole words and whole host names", () => {
    expect(match(story("Acme Payrolling news", "notacmepay.com and acmepay.community"), [acme])).toEqual([]);
  });
  it("matches a common-word name only by its domain", () => {
    expect(nameIsAmbiguous("Box")).toBe(true);
    expect(match(story("Box of chocolates stolen"), [box])).toEqual([]);
    expect(match(story("Leak at box.com"), [box])).toEqual([{ vendorId: 2, on: "domain" }]);
  });
  it("tells apart vendors that share a first word, and stays fast with many vendors", () => {
    const many: Watched[] = Array.from({ length: 10_000 }, (_, i) => ({
      id: 100 + i,
      name: `Acme Vendor ${i}`,
      domains: [`v${i}.example`],
      aliases: [],
    }));
    const find = matcher([acme, { id: 4, name: "Acme Cloud", domains: [], aliases: [] }, ...many]);
    const started = performance.now();
    for (let i = 0; i < 200; i++) find(story(`Acme Cloud and Acme Vendor ${i} breach`, `see v${i + 1}.example`));
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(find(story("Acme Cloud outage", "mail.v7.example"))).toEqual([
      { vendorId: 107, on: "domain" },
      { vendorId: 4, on: "name" },
    ]);
  });
  it("ignores accents and case", () => {
    expect(match(story("SOCIETE GENERALE hit by ransomware"), [soc])).toEqual([{ vendorId: 3, on: "name" }]);
  });
});

describe("judgeByRules", () => {
  it("calls a breach list naming the vendor's domain an incident, and a name-only one possible", () => {
    expect(judgeByRules(story("Acme breach", "", "acmepay.com"), acme, "domain").verdict).toBe("incident");
    expect(judgeByRules(story("Acme breach", "", "acme.org"), acme, "name").verdict).toBe("possible");
  });
  it("reads the headline", () => {
    expect(judgeByRules(story("Acme Payroll hit by ransomware"), acme, "name").verdict).toBe("incident");
    expect(judgeByRules(story("Retailer breached", "Its payroll provider Acme Payroll was not affected"), acme, "name").verdict).toBe(
      "possible",
    );
    expect(judgeByRules(story("Acme Payroll opens Leeds office"), acme, "name").verdict).toBe("mention");
  });
});
