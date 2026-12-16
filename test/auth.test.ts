import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoginResponseSchema } from "../src/contracts/index.js";
import { createTestApp, DEMO_LOGIN, refreshCookie, signIn } from "./helpers.js";

let app: Awaited<ReturnType<typeof createTestApp>>["app"];
beforeEach(async () => {
  ({ app } = await createTestApp());
});
afterEach(() => {
  vi.useRealTimers();
});

describe("POST /v1/auth/login", () => {
  it("returns an access token and user, and sets an httpOnly refresh cookie", async () => {
    const res = await request(app)
      .post("/v1/auth/login")
      .send(DEMO_LOGIN)
      .expect(200);

    const body = LoginResponseSchema.parse(res.body);
    expect(body.user).toEqual({
      id: "u-1",
      name: "Mohit",
      email: "mohit@fde.dev",
    });
    expect(body.accessToken.split(".")).toHaveLength(3); // a JWT
    expect(body.expiresAt).toBeGreaterThan(Date.now());
    expect(res.headers["cache-control"]).toBe("no-store");

    const cookie = res.get("Set-Cookie")!.join(";");
    expect(cookie).toMatch(/fde_refresh=[\w-]{43}/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    expect(cookie).toContain("Path=/v1/auth");
  });

  it("treats the email case-insensitively", async () => {
    await request(app)
      .post("/v1/auth/login")
      .send({ ...DEMO_LOGIN, email: "  Mohit@FDE.dev " })
      .expect(200);
  });

  it.each([
    ["a wrong password", { ...DEMO_LOGIN, password: "wrong-password" }],
    ["an unknown email", { ...DEMO_LOGIN, email: "nobody@fde.dev" }],
  ])("gives the same 401 for %s", async (_case, credentials) => {
    const res = await request(app)
      .post("/v1/auth/login")
      .send(credentials)
      .expect(401);
    expect(res.body).toMatchObject({
      code: "invalid_credentials",
      message: "Incorrect email or password",
    });
    expect(res.get("Set-Cookie")).toBeUndefined();
  });

  it("validates the body", async () => {
    const res = await request(app)
      .post("/v1/auth/login")
      .send({ email: "not-an-email", password: "short" })
      .expect(400);
    expect(Object.keys(res.body.issues.properties)).toEqual([
      "email",
      "password",
    ]);
  });

  it("rate-limits repeated attempts with 429 and Retry-After", async () => {
    ({ app } = await createTestApp({ LOGIN_RATE_LIMIT: 2 }));
    const attempt = () =>
      request(app)
        .post("/v1/auth/login")
        .send({ ...DEMO_LOGIN, password: "guess-1234" });

    await attempt().expect(401);
    await attempt().expect(401);
    const blocked = await attempt().expect(429);
    expect(blocked.body.code).toBe("rate_limited");
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    expect(blocked.headers.ratelimit).toBeDefined(); // IETF draft-8 headers
  });
});

describe("POST /v1/auth/refresh", () => {
  it("issues a new access token and rotates the refresh cookie", async () => {
    const { cookie } = await signIn(app);

    const res = await request(app)
      .post("/v1/auth/refresh")
      .set("Cookie", cookie)
      .expect(200);
    expect(res.body.accessToken).toEqual(expect.any(String));
    const rotated = refreshCookie(res.get("Set-Cookie"));
    expect(rotated).not.toBe(cookie);

    // The new token works for the next refresh
    await request(app)
      .post("/v1/auth/refresh")
      .set("Cookie", rotated)
      .expect(200);
  });

  it("revokes the whole session when a used refresh token is replayed", async () => {
    const { cookie: stolen } = await signIn(app);
    const res = await request(app)
      .post("/v1/auth/refresh")
      .set("Cookie", stolen)
      .expect(200);
    const current = refreshCookie(res.get("Set-Cookie"));

    // An attacker replays the old token: refused...
    const replay = await request(app)
      .post("/v1/auth/refresh")
      .set("Cookie", stolen)
      .expect(401);
    expect(replay.body.code).toBe("refresh_failed");
    // ...and the legitimate user's newer token is revoked with it
    await request(app)
      .post("/v1/auth/refresh")
      .set("Cookie", current)
      .expect(401);
  });

  it("fails without a cookie and clears any stale one", async () => {
    const res = await request(app).post("/v1/auth/refresh").expect(401);
    expect(res.body.code).toBe("refresh_failed");
    expect(res.get("Set-Cookie")!.join(";")).toMatch(
      /fde_refresh=;.*Expires=Thu, 01 Jan 1970/,
    );
  });

  it("fails once the refresh token has expired", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { cookie } = await signIn(app);
    vi.setSystemTime(Date.now() + 8 * 24 * 60 * 60 * 1000); // 8 days later
    await request(app)
      .post("/v1/auth/refresh")
      .set("Cookie", cookie)
      .expect(401);
  });
});

describe("POST /v1/auth/logout", () => {
  it("revokes the refresh token and clears the cookie", async () => {
    const { cookie } = await signIn(app);

    const res = await request(app)
      .post("/v1/auth/logout")
      .set("Cookie", cookie)
      .expect(204);
    expect(res.text).toBe("");
    expect(res.get("Set-Cookie")!.join(";")).toContain("fde_refresh=;");
    await request(app)
      .post("/v1/auth/refresh")
      .set("Cookie", cookie)
      .expect(401);
  });

  it("succeeds even when not signed in", async () => {
    await request(app).post("/v1/auth/logout").expect(204);
  });
});

describe("protected routes", () => {
  it("rejects a missing token with 401 unauthorized and WWW-Authenticate", async () => {
    const res = await request(app).get("/v1/orders").expect(401);
    expect(res.body.code).toBe("unauthorized");
    expect(res.headers["www-authenticate"]).toContain("Bearer");
  });

  it("rejects a tampered token", async () => {
    const { token } = await signIn(app);
    const [header, payload] = token.split(".");
    const forged = `${header}.${payload}.invalid-signature`;
    const res = await request(app)
      .get("/v1/orders")
      .auth(forged, { type: "bearer" })
      .expect(401);
    expect(res.body.code).toBe("unauthorized");
  });

  it("rejects a token signed with another secret", async () => {
    const other = await createTestApp({
      JWT_SECRET: "another-secret-that-is-32-characters-plus",
    });
    const { token } = await signIn(other.app);
    await request(app)
      .get("/v1/orders")
      .auth(token, { type: "bearer" })
      .expect(401);
  });

  it("answers token_expired once the access token has expired", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { token } = await signIn(app);
    vi.setSystemTime(Date.now() + 16 * 60 * 1000); // TTL is 15 minutes

    const res = await request(app)
      .get("/v1/orders")
      .auth(token, { type: "bearer" })
      .expect(401);
    expect(res.body.code).toBe("token_expired");
    expect(res.headers["www-authenticate"]).toContain('error="invalid_token"');
  });
});
