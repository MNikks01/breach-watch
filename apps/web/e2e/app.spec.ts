import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

// Runs against the stack with docker-compose.demo.yml: the worker reads the demo feeds at http://feeds:8080.
// It can run again on the same database: what the first run added is found, not added twice.
const FEEDS = process.env.DEMO_FEEDS_URL ?? "http://feeds:8080";
const vendors = readFileSync(path.resolve("../api/demo/vendors.txt"), "utf8");

test.describe.configure({ mode: "serial" });

test("pages send security headers", async ({ request }) => {
  const res = await request.get("/");
  expect(res.headers()["x-frame-options"]).toBe("DENY");
  expect(res.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
});

test("a vendor list is pasted in, and a bad domain is refused", async ({ page }) => {
  await page.goto("/vendors");
  const box = page.getByLabel("Vendors, one per line");
  await box.fill("Broken Vendor, not a domain");
  await page.getByRole("button", { name: "Add vendors" }).click();
  await expect(page.getByText("is not a domain such as example.com")).toBeVisible();
  await expect(box).toHaveValue("Broken Vendor, not a domain");
  await box.fill(vendors);
  await page.getByRole("button", { name: "Add vendors" }).click();
  await expect(page.getByText(/vendors? added|already on the list/)).toBeVisible();
  await expect(page.getByRole("cell", { name: "Northwind Payroll", exact: true })).toBeVisible();
});

test("feeds are added and fetched", async ({ page }) => {
  await page.goto("/feeds");
  for (const [kind, name, url] of [
    ["rss", "Demo news", `${FEEDS}/news.xml`],
    ["hibp", "Demo breach list", `${FEEDS}/breaches.json`],
  ] as const) {
    await page.getByLabel("Kind").selectOption(kind);
    await page.getByLabel("Name").fill(name);
    await page.getByLabel("URL").fill(url);
    await page.getByRole("button", { name: "Add feed" }).click();
    await expect(page.getByText(/Feed added|already on the list/)).toBeVisible();
  }
  // On a database where these feeds were added under other names, the URLs are what identifies them.
  await expect(page.getByText(`${FEEDS}/news.xml`)).toBeVisible();
  await expect(page.getByText(`${FEEDS}/breaches.json`)).toBeVisible();
  await page.getByRole("button", { name: "Fetch now" }).first().click();
  await expect(page.getByRole("button", { name: "Fetch now" }).first()).toBeEnabled();
});

test("an incident becomes an alert that someone acknowledges", async ({ page }) => {
  test.setTimeout(60_000);
  const story = "Northwind Payroll confirms ransomware attack";
  await expect(async () => {
    await page.goto("/?status=new");
    const open = await page.getByRole("link", { name: story }).count();
    if (open === 0) {
      await page.goto("/?status=acknowledged");
      await expect(page.getByRole("link", { name: story })).toBeVisible({ timeout: 1_000 });
    }
  }).toPass({ timeout: 45_000 });
  if (page.url().includes("status=new")) {
    await page.getByRole("link", { name: story }).click();
    await expect(page.getByText("Matched on its")).toBeVisible();
    await page.getByLabel("Note (optional)").fill("Called their security team");
    await page.getByRole("button", { name: "Acknowledge" }).click();
    await expect(page.getByText("Acknowledged.")).toBeVisible();
    await page.goto("/?status=acknowledged");
  }
  await expect(page.getByRole("link", { name: story })).toBeVisible();
  await expect(page.getByRole("link", { name: "Initech Cloud breach: 48,210 accounts" }).or(page.getByText("Open ("))).toBeVisible();
});

test("a story that only names a vendor is kept as a mention", async ({ page }) => {
  await page.goto("/?status=mention");
  await expect(page.getByRole("link", { name: "Globex Logistics opens a new hub in Rotterdam" })).toBeVisible();
});

test("the webhook shows its signing secret once", async ({ page }) => {
  await page.goto("/settings");
  const url = page.getByLabel("Webhook URL");
  await url.fill(`${FEEDS}/hook`);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/Signing secret, shown once: whsec_/)).toBeVisible();
  await page.reload();
  await expect(page.getByText("whsec_")).toHaveCount(0);
  await expect(page.getByLabel("Webhook URL")).toHaveValue(`${FEEDS}/hook`);
});
