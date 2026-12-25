import { describe, expect, it } from "vitest";
import { plural, vendorLines, when } from "@/lib/format";

describe("format", () => {
  it("shows times in UTC", () => expect(when("2026-12-22T09:05:00Z")).toBe("22 Dec 2026, 09:05"));
  it("counts", () => expect([plural(1, "vendor"), plural(1200, "vendor")]).toEqual(["1 vendor", "1,200 vendors"]));
  it("reads a pasted vendor list", () => {
    expect(vendorLines("Acme Payroll, acmepay.com acme.io, Critical, Priya\n\n  Globex  \r\nInitech,,high")).toEqual([
      { name: "Acme Payroll", domains: ["acmepay.com", "acme.io"], criticality: "critical", owner: "Priya" },
      { name: "Globex", domains: [], owner: "" },
      { name: "Initech", domains: [], criticality: "high", owner: "" },
    ]);
  });
});
