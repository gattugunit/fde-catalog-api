import type { User } from "../../contracts/index.js";
import { AppError, unauthorized } from "../../lib/errors.js";
import { hashPassword, verifyPassword } from "../../lib/passwords.js";
import type { SessionsRepository } from "./sessions.repository.js";
import type { AccessTokenService } from "./tokens.js";
import { toPublicUser, type UsersRepository } from "./users.repository.js";

export interface SignedIn {
  accessToken: string;
  expiresAt: number;
  refreshToken: string;
}

export class AuthService {
  private constructor(
    private readonly users: UsersRepository,
    private readonly sessions: SessionsRepository,
    private readonly tokens: AccessTokenService,
    /** Checked when the email is unknown, so both failures take as long. */
    private readonly dummyHash: string,
  ) {}

  static async create(
    users: UsersRepository,
    sessions: SessionsRepository,
    tokens: AccessTokenService,
  ): Promise<AuthService> {
    const dummyHash = await hashPassword("not-a-real-password");
    return new AuthService(users, sessions, tokens, dummyHash);
  }

  async login(
    email: string,
    password: string,
  ): Promise<SignedIn & { user: User }> {
    const user = this.users.findByEmail(email);
    const valid = await verifyPassword(
      password,
      user?.passwordHash ?? this.dummyHash,
    );
    if (!user || !valid) {
      // Same answer for "no such email" and "wrong password": don't help an
      // attacker find out which accounts exist.
      throw new AppError(
        401,
        "invalid_credentials",
        "Incorrect email or password",
      );
    }
    return {
      ...(await this.tokens.issue(user.id)),
      refreshToken: this.sessions.create(user.id),
      user: toPublicUser(user),
    };
  }

  async refresh(refreshToken: string | undefined): Promise<SignedIn> {
    const result = refreshToken
      ? this.sessions.rotate(refreshToken)
      : ({ ok: false, reason: "unknown" } as const);
    if (!result.ok || !this.users.findById(result.userId)) {
      throw unauthorized(
        "refresh_failed",
        "Session expired. Please sign in again.",
      );
    }
    return {
      ...(await this.tokens.issue(result.userId)),
      refreshToken: result.token,
    };
  }

  logout(refreshToken: string | undefined): void {
    if (refreshToken) this.sessions.revoke(refreshToken);
  }
}
