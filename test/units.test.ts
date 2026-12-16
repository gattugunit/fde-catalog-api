// Unit tests for the pieces with logic of their own, no HTTP involved.
import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/config/env.js";
import { hashPassword, verifyPassword } from "../src/lib/passwords.js";
import { SessionsRepository } from "../src/modules/auth/sessions.repository.js";
import { toCsvLines } from "../src/modules/products/products.service.js";
import type { Product } from "../src/contracts/index.js";

describe("loadEnv", () => {
  const base = { JWT_SECRET: "x".repeat(32) };

  it("applies defaults and parses types", () => {
    const env = loadEnv({
      ...base,
      PORT: "8080",
      CORS_ORIGINS: "https://a.com, https://b.com",
    });
    expect(env).toMatchObject({
      PORT: 8080,
      NODE_ENV: "development",
      CORS_ORIGINS: ["https://a.com", "https://b.com"],
      COOKIE_SECURE: true,
    });
  });

  it("fails fast with every problem listed", () => {
    expect(() =>
      loadEnv({ JWT_SECRET: "short", PORT: "abc", CORS_ORIGINS: "not a url" }),
    ).toThrow(/JWT_SECRET[\s\S]*PORT|PORT[\s\S]*JWT_SECRET/);
  });

  it("refuses SameSite=None without Secure (browsers would drop the cookie)", () => {
    expect(() =>
      loadEnv({ ...base, COOKIE_SAMESITE: "none", COOKIE_SECURE: "false" }),
    ).toThrow(/requires COOKIE_SECURE/);
  });
});

describe("passwords", () => {
  it("hashes with a random salt and verifies", async () => {
    const [a, b] = await Promise.all([
      hashPassword("correct horse"),
      hashPassword("correct horse"),
    ]);
    expect(a).not.toBe(b); // different salts
    expect(await verifyPassword("correct horse", a)).toBe(true);
    expect(await verifyPassword("wrong horse", a)).toBe(false);
  });

  it("rejects a malformed stored hash", async () => {
    expect(await verifyPassword("anything", "md5$abc")).toBe(false);
  });
});

describe("SessionsRepository", () => {
  it("rejects unknown tokens and expires old ones", () => {
    const sessions = new SessionsRepository(1000);
    expect(sessions.rotate("made-up")).toEqual({
      ok: false,
      reason: "unknown",
    });

    const token = sessions.create("u-1", 0);
    expect(sessions.rotate(token, 1000)).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("revokes a whole family on reuse, leaving other sign-ins alone", () => {
    const sessions = new SessionsRepository(60_000);
    const laptop = sessions.create("u-1");
    const phone = sessions.create("u-1");

    const rotated = sessions.rotate(laptop);
    expect(rotated.ok).toBe(true);
    expect(sessions.rotate(laptop)).toEqual({ ok: false, reason: "reused" });
    if (rotated.ok) expect(sessions.rotate(rotated.token).ok).toBe(false);
    expect(sessions.rotate(phone).ok).toBe(true); // another device: unaffected
  });
});

describe("toCsvLines", () => {
  const product = (overrides: Partial<Product>): Product => ({
    id: "p1",
    title: "Plain",
    description: "",
    price: 10,
    category: "audio",
    rating: 4,
    stock: 1,
    imageUrl: "https://example.com/a.jpg",
    ...overrides,
  });

  it("quotes commas and quotes, and defuses spreadsheet formulas", () => {
    const lines = [
      ...toCsvLines([
        product({ title: 'Desk, "Pro"' }),
        product({ title: '=HYPERLINK("http://evil")' }),
      ]),
    ];
    expect(lines[1]).toBe('p1,"Desk, ""Pro""",audio,10,1,4\n');
    expect(lines[2]).toBe('p1,"\'=HYPERLINK(""http://evil"")",audio,10,1,4\n');
  });
});
