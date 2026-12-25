import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.js";

const base = { DATABASE_URL: "postgres://u:p@localhost:5432/db" };

describe("loadConfig", () => {
  it("applies safe defaults", () => {
    const c = loadConfig(base);
    expect(c).toMatchObject({
      PORT: 3000,
      MODEL: "claude-opus-5-5",
      WRITE_RATE_LIMIT_PER_MINUTE: 60,
      ALLOW_PRIVATE_URLS: false,
    });
    expect(c.ANTHROPIC_API_KEY).toBeUndefined();
  });
  it("treats empty strings as unset", () => {
    const c = loadConfig({ ...base, ANTHROPIC_API_KEY: "", ANTHROPIC_BASE_URL: "" });
    expect(c.ANTHROPIC_API_KEY).toBeUndefined();
    expect(c.ANTHROPIC_BASE_URL).toBeUndefined();
  });
  it("fails fast on bad values", () => {
    expect(() => loadConfig({ ...base, ALLOW_PRIVATE_URLS: "maybe" })).toThrow(/ALLOW_PRIVATE_URLS/);
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ ...base, WORKER_CONCURRENCY: "0" })).toThrow(/WORKER_CONCURRENCY/);
  });
});
