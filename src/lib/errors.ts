import type { ApiErrorCode } from "../contracts/index.js";

/**
 * An error the client is allowed to see. Services throw these; the error
 * middleware turns them into `{ message, code, issues?, requestId }`.
 * Anything else that's thrown is a bug and becomes a generic 500.
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly issues?: unknown,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const notFound = (message = "Not found") =>
  new AppError(404, "not_found", message);

export const conflict = (message: string) =>
  new AppError(409, "conflict", message);

export const unauthorized = (
  code: "unauthorized" | "token_expired" | "refresh_failed" = "unauthorized",
  message = "Unauthorized",
) =>
  new AppError(401, code, message, undefined, {
    // RFC 6750: tell the client which auth scheme to use
    "WWW-Authenticate": `Bearer error="${code === "token_expired" ? "invalid_token" : "invalid_request"}"`,
  });

export const validationFailed = (message: string, issues?: unknown) =>
  new AppError(400, "validation_failed", message, issues);
