import { z } from "zod";

export const ApiErrorCodeSchema = z.enum([
  "unauthorized", // 401: missing or invalid access token
  "token_expired", // 401: access token expired; refresh and retry
  "refresh_failed", // 401: refresh cookie missing, expired, reused or revoked
  "invalid_credentials", // 401: wrong email or password
  "validation_failed", // 400: body, query, params or headers failed validation
  "not_found", // 404
  "conflict", // 409: valid request the current state doesn't allow
  "not_acceptable", // 406: no representation matches the Accept header
  "payload_too_large", // 413
  "rate_limited", // 429: slow down; see Retry-After
  "internal_error", // 5xx
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

/** Every non-2xx response has this body. */
export const ApiErrorBodySchema = z.object({
  message: z.string(),
  code: ApiErrorCodeSchema,
  /** Field-level details for validation_failed (z.treeifyError output). */
  issues: z.unknown().optional(),
  /** Matches the X-Request-Id header and the server logs. */
  requestId: z.string().optional(),
});
export type ApiErrorBody = z.infer<typeof ApiErrorBodySchema>;
