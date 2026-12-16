import type { CookieOptions, Response } from "express";
import { rateLimit } from "express-rate-limit";
import {
  AccessTokenSchema,
  LoginRequestSchema,
  LoginResponseSchema,
} from "../../contracts/index.js";
import type { Env } from "../../config/env.js";
import { AppError } from "../../lib/errors.js";
import { defineRoute, errorResponse, type AnyRoute } from "../../lib/route.js";
import type { AuthService } from "./auth.service.js";

export const REFRESH_COOKIE = "fde_refresh";

export function authRoutes(
  auth: AuthService,
  env: Env,
  basePath: string,
): AnyRoute[] {
  const cookieOptions: CookieOptions = {
    httpOnly: true, // JavaScript can't read it, so XSS can't steal it
    secure: env.COOKIE_SECURE, // HTTPS only
    sameSite: env.COOKIE_SAMESITE, // not sent on cross-site requests (CSRF)
    path: `${basePath}/auth`, // only sent to the auth endpoints
  };
  const setRefreshCookie = (res: Response, token: string) =>
    res.cookie(REFRESH_COOKIE, token, {
      ...cookieOptions,
      maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
    });
  const clearRefreshCookie = (res: Response) =>
    res.clearCookie(REFRESH_COOKIE, cookieOptions);

  // Slows down password guessing. In memory, so per instance: use a shared
  // store (Redis) once there's more than one instance.
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: env.LOGIN_RATE_LIMIT,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, res, next, options) => {
      res.set("Retry-After", String(Math.ceil(options.windowMs / 1000)));
      next(
        new AppError(
          429,
          "rate_limited",
          "Too many sign-in attempts. Try again later.",
        ),
      );
    },
  });

  return [
    defineRoute({
      method: "post",
      path: "/auth/login",
      operationId: "login",
      summary: "Sign in; sets the refresh cookie",
      tags: ["Auth"],
      middleware: [loginLimiter],
      body: LoginRequestSchema,
      responses: {
        200: {
          description: `Signed in. Also sets the ${REFRESH_COOKIE} cookie.`,
          schema: LoginResponseSchema,
          headers: {
            "Set-Cookie": `${REFRESH_COOKIE}=…; HttpOnly; Path=${basePath}/auth`,
          },
        },
        401: errorResponse(
          "Wrong email or password (code: invalid_credentials)",
        ),
        429: errorResponse("Too many attempts (code: rate_limited)"),
      },
      async handler({ body, res }) {
        const { refreshToken, ...session } = await auth.login(
          body.email,
          body.password,
        );
        setRefreshCookie(res, refreshToken);
        return { body: session, headers: { "Cache-Control": "no-store" } };
      },
    }),

    defineRoute({
      method: "post",
      path: "/auth/refresh",
      operationId: "refreshAccessToken",
      summary: "Exchange the refresh cookie for a new access token",
      description:
        "The refresh token is rotated on every call. Presenting an already-used token revokes the whole session.",
      tags: ["Auth"],
      security: [{ refreshCookie: [] }],
      responses: {
        200: {
          description: "New access token. The refresh cookie is rotated.",
          schema: AccessTokenSchema,
        },
        401: errorResponse(
          "Cookie missing, expired, reused or revoked (code: refresh_failed)",
        ),
      },
      async handler({ req, res }) {
        try {
          const { refreshToken, ...token } = await auth.refresh(
            req.cookies?.[REFRESH_COOKIE],
          );
          setRefreshCookie(res, refreshToken);
          return { body: token, headers: { "Cache-Control": "no-store" } };
        } catch (error) {
          clearRefreshCookie(res);
          throw error;
        }
      },
    }),

    defineRoute({
      method: "post",
      path: "/auth/logout",
      operationId: "logout",
      summary: "Revoke the session and clear the refresh cookie",
      tags: ["Auth"],
      security: [{ refreshCookie: [] }],
      responses: { 204: { description: "Signed out" } },
      handler({ req, res }) {
        // JavaScript can't delete an httpOnly cookie: the server has to
        auth.logout(req.cookies?.[REFRESH_COOKIE]);
        clearRefreshCookie(res);
        return { status: 204 };
      },
    }),
  ];
}
