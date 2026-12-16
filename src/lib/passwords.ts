// Password hashing with Node's built-in crypto module.
//
// scrypt is deliberately slow and memory-hungry, so a stolen hash is
// expensive to brute-force. We call the ASYNC version: it runs on libuv's
// thread pool, so the event loop keeps serving other requests during the
// ~50 ms it takes. scryptSync would freeze every request for that long.
import {
  randomBytes,
  scrypt,
  timingSafeEqual,
  type ScryptOptions,
} from "node:crypto";

const KEY_LENGTH = 64;
const OPTIONS: ScryptOptions = { N: 16384, r: 8, p: 1 };

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_LENGTH, OPTIONS, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

/** Returns "scrypt$<salt>$<hash>" (base64url), safe to store. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt);
  return `scrypt$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  const [scheme, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64url");
  const actual = await deriveKey(password, Buffer.from(salt, "base64url"));
  // Constant-time comparison: how long it takes reveals nothing about how
  // many leading bytes matched.
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
