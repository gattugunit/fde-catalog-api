import type { User } from "../../contracts/index.js";
import { hashPassword } from "../../lib/passwords.js";

interface UserRecord extends User {
  passwordHash: string;
}

/** The demo account the frontend's login page documents. */
export const DEMO_USER = {
  id: "u-1",
  name: "Mohit",
  email: "mohit@fde.dev",
  password: "fde-demo-2026",
} as const;

/**
 * In-memory users. Swap for a database-backed class with the same methods;
 * nothing above this layer would change.
 */
export class UsersRepository {
  private constructor(private readonly users: UserRecord[]) {}

  static async withDemoUser(): Promise<UsersRepository> {
    const { password, ...user } = DEMO_USER;
    return new UsersRepository([
      { ...user, passwordHash: await hashPassword(password) },
    ]);
  }

  findByEmail(email: string): UserRecord | undefined {
    return this.users.find((u) => u.email === email.toLowerCase());
  }

  findById(id: string): UserRecord | undefined {
    return this.users.find((u) => u.id === id);
  }
}

/** Strips the password hash before a user leaves the service layer. */
export const toPublicUser = ({ id, name, email }: User): User => ({
  id,
  name,
  email,
});
