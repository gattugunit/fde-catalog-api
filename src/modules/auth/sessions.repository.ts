// Refresh tokens: long-lived, opaque and revocable, so they live server-side.
//
// - We store only a SHA-256 hash: a leaked database can't be replayed.
// - Rotation: every refresh marks the old token used and issues a new one in
//   the same "family" (one family per sign-in).
// - Reuse detection: if a token that was already used shows up again, someone
//   copied it. We revoke the whole family, signing out the thief AND the user.
import { createHash, randomBytes } from "node:crypto";

interface Session {
  userId: string;
  familyId: string;
  expiresAt: number;
  usedAt?: number;
}

export type RotateResult =
  | { ok: true; userId: string; token: string }
  | { ok: false; reason: "unknown" | "expired" | "reused" };

const hash = (token: string) =>
  createHash("sha256").update(token).digest("base64url");

export class SessionsRepository {
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly ttlMs: number) {}

  /** Starts a new family (sign-in) and returns its first token. */
  create(userId: string, now = Date.now()): string {
    return this.issue(userId, randomBytes(16).toString("hex"), now);
  }

  rotate(token: string, now = Date.now()): RotateResult {
    const session = this.sessions.get(hash(token));
    if (!session) return { ok: false, reason: "unknown" };
    if (session.usedAt !== undefined) {
      this.revokeFamily(session.familyId);
      return { ok: false, reason: "reused" };
    }
    if (session.expiresAt <= now) return { ok: false, reason: "expired" };

    session.usedAt = now;
    return {
      ok: true,
      userId: session.userId,
      token: this.issue(session.userId, session.familyId, now),
    };
  }

  /** Sign out: the token's whole family stops working. */
  revoke(token: string): void {
    const session = this.sessions.get(hash(token));
    if (session) this.revokeFamily(session.familyId);
  }

  private issue(userId: string, familyId: string, now: number): string {
    const token = randomBytes(32).toString("base64url"); // 256 bits
    this.sessions.set(hash(token), {
      userId,
      familyId,
      expiresAt: now + this.ttlMs,
    });
    return token;
  }

  private revokeFamily(familyId: string): void {
    for (const [key, session] of this.sessions) {
      if (session.familyId === familyId) this.sessions.delete(key);
    }
  }
}
