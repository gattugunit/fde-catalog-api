import { z } from "zod";

export const UserSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.email(),
});
export type User = z.infer<typeof UserSchema>;

export const LoginRequestSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email("Enter a valid email address")),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(200), // scrypt cost grows with input: cap it
});

/** Access token in the body; the refresh token arrives as an httpOnly cookie. */
export const AccessTokenSchema = z.object({
  accessToken: z.string().min(1),
  expiresAt: z.number().int(), // epoch milliseconds
});
export type AccessToken = z.infer<typeof AccessTokenSchema>;

export const LoginResponseSchema = AccessTokenSchema.extend({
  user: UserSchema,
});
