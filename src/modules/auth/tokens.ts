// Access tokens: short-lived JWTs (HS256), sent as `Authorization: Bearer`.
// The server checks the signature and expiry without a database lookup.
import { SignJWT, errors, jwtVerify } from "jose";
import { unauthorized } from "../../lib/errors.js";
import type { AuthUser } from "../../lib/route.js";

const ISSUER = "fde-catalog-api";
const AUDIENCE = "fde-store";

export interface AccessTokenService {
  issue(
    userId: string,
    now?: number,
  ): Promise<{ accessToken: string; expiresAt: number }>;
  verify(token: string): Promise<AuthUser>;
}

export function createAccessTokenService(
  secret: string,
  ttlSeconds: number,
): AccessTokenService {
  const key = new TextEncoder().encode(secret);

  return {
    async issue(userId, now = Date.now()) {
      const issuedAt = Math.floor(now / 1000);
      const expiresAtSeconds = issuedAt + ttlSeconds;
      const accessToken = await new SignJWT({})
        .setProtectedHeader({ alg: "HS256" })
        .setSubject(userId)
        .setIssuer(ISSUER)
        .setAudience(AUDIENCE)
        .setIssuedAt(issuedAt)
        .setExpirationTime(expiresAtSeconds)
        .sign(key);
      return { accessToken, expiresAt: expiresAtSeconds * 1000 };
    },

    async verify(token) {
      try {
        const { payload } = await jwtVerify(token, key, {
          issuer: ISSUER,
          audience: AUDIENCE,
          algorithms: ["HS256"], // never trust the token's own "alg" claim
        });
        if (!payload.sub) throw unauthorized();
        return { id: payload.sub };
      } catch (error) {
        // The client refreshes on token_expired; anything else means sign in
        if (error instanceof errors.JWTExpired) {
          throw unauthorized("token_expired", "Access token expired");
        }
        throw unauthorized();
      }
    },
  };
}
