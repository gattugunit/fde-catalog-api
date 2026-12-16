import { randomUUID } from "node:crypto";
import type { Logger } from "pino";
import { pinoHttp } from "pino-http";

const SAFE_ID = /^[\w.-]{1,128}$/;

/** Routers strip their mount path from req.url; originalUrl keeps it. */
const fullUrl = (req: { url?: string; originalUrl?: string }) =>
  req.originalUrl ?? req.url;

/**
 * Gives every request an ID (reusing a well-formed X-Request-Id from a proxy
 * or the client, so one ID follows a request across services), echoes it in
 * the response, and writes one log line per request with method, URL,
 * status and duration. `req.log` is a child logger that tags lines with it.
 */
export function requestLogger(logger: Logger) {
  return pinoHttp({
    logger,
    genReqId(req, res) {
      const incoming = req.headers["x-request-id"];
      const id =
        typeof incoming === "string" && SAFE_ID.test(incoming)
          ? incoming
          : randomUUID();
      res.setHeader("X-Request-Id", id);
      return id;
    },
    customLogLevel(_req, res, error) {
      if (error || res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      return "info";
    },
    customSuccessMessage: (req, res, responseTime) =>
      `${req.method} ${fullUrl(req)} ${res.statusCode} ${Math.round(responseTime)}ms`,
    customErrorMessage: (req, res) =>
      `${req.method} ${fullUrl(req)} ${res.statusCode}`,
    // Keep each line short: the ID ties it to everything else logged for it
    serializers: {
      req: (req: {
        id: string;
        method: string;
        url: string;
        remoteAddress?: string;
      }) => ({
        id: req.id,
        method: req.method,
        url: req.url,
        ip: req.remoteAddress,
      }),
      res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
    },
    // Probes run every few seconds: logging them would drown everything else
    autoLogging: { ignore: (req) => req.url?.startsWith("/health") ?? false },
  });
}
