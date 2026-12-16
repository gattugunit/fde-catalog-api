import type { ErrorRequestHandler, RequestHandler } from "express";
import type { ApiErrorBody } from "../contracts/index.js";
import { AppError, notFound } from "../lib/errors.js";

/** Errors thrown by express.json() carry a `type` and an HTTP status. */
interface BodyParserError {
  type: string;
  status: number;
}
const isBodyParserError = (error: unknown): error is BodyParserError =>
  typeof error === "object" &&
  error !== null &&
  "type" in error &&
  "status" in error &&
  typeof (error as BodyParserError).status === "number";

function toAppError(error: unknown): AppError | undefined {
  if (error instanceof AppError) return error;
  if (isBodyParserError(error)) {
    if (error.type === "entity.too.large") {
      return new AppError(
        413,
        "payload_too_large",
        "Request body is too large",
      );
    }
    if (error.type === "entity.parse.failed") {
      return new AppError(
        400,
        "validation_failed",
        "Request body is not valid JSON",
      );
    }
    if (error.status < 500) {
      return new AppError(
        error.status,
        "validation_failed",
        "Request body could not be read",
      );
    }
  }
  return undefined; // a bug, not a client mistake
}

/** Registered after every route: no route matched. */
export const notFoundHandler: RequestHandler = (req) => {
  throw notFound(`No route for ${req.method} ${req.path}`);
};

/**
 * The single place where errors become responses, so every error has the
 * same shape. Expected errors (AppError) show their message. Anything else
 * is logged in full but the client only sees a generic 500: stack traces
 * and internal messages can leak implementation details.
 */
export const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
  // Mid-stream (e.g. a CSV export): too late for a JSON error. Let Express
  // abort the connection so the client sees the download fail.
  if (res.headersSent) return next(error);

  const known = toAppError(error);
  if (!known) res.err = error as Error; // pino-http adds it to the request log

  const status = known?.status ?? 500;
  const body: ApiErrorBody = {
    message: known?.message ?? "Something went wrong. Please try again.",
    code: known?.code ?? "internal_error",
    ...(known?.issues !== undefined && { issues: known.issues }),
    requestId: String(req.id),
  };
  if (known?.headers) res.set(known.headers);
  res.status(status).json(body);
};
