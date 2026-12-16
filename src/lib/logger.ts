import { pino, type Logger } from "pino";
import type { Env } from "../config/env.js";

/**
 * Structured JSON logs (one object per line), which log platforms can search
 * and filter. In development they're piped through pino-pretty for humans.
 * Secrets are redacted before anything is written.
 */
export function createLogger(env: Env): Logger {
  return pino({
    level: env.LOG_LEVEL,
    redact: {
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        'res.headers["set-cookie"]',
        "*.password",
      ],
      censor: "[redacted]",
    },
    ...(env.NODE_ENV === "development" && {
      transport: { target: "pino-pretty", options: { singleLine: true } },
    }),
  });
}
