import { pino } from "pino";
import request from "supertest";
import { createApp } from "../src/app.js";
import { testEnv, type Env } from "../src/config/env.js";
import { DEMO_USER } from "../src/modules/auth/users.repository.js";

/** A fresh app with its own in-memory data: tests never share state. */
export async function createTestApp(env: Partial<Env> = {}) {
  const lifecycle = { shuttingDown: false };
  const { app, openApi } = await createApp({
    env: testEnv(env),
    logger: pino({ level: "silent" }),
    lifecycle,
  });
  return { app, openApi, lifecycle };
}

export const DEMO_LOGIN = {
  email: DEMO_USER.email,
  password: DEMO_USER.password,
};

/** Signs in and returns the access token plus the raw refresh cookie. */
export async function signIn(app: Parameters<typeof request>[0]) {
  const res = await request(app)
    .post("/v1/auth/login")
    .send(DEMO_LOGIN)
    .expect(200);
  return {
    token: res.body.accessToken as string,
    cookie: refreshCookie(res.get("Set-Cookie")),
  };
}

/** "fde_refresh=abc" from a Set-Cookie header, ready to send back. */
export function refreshCookie(setCookie: string[] | undefined): string {
  const cookie = setCookie?.find((c) => c.startsWith("fde_refresh="));
  if (!cookie) throw new Error("No fde_refresh cookie was set");
  return cookie.split(";")[0]!;
}
