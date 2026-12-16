// Process entry point: config, logger, HTTP server and graceful shutdown.
// Everything request-related lives in app.ts.
import type { AddressInfo } from "node:net";
import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { createLogger } from "./lib/logger.js";

const env = loadEnv(); // throws (and exits) on bad config
const logger = createLogger(env);
const lifecycle = { shuttingDown: false };
const { app } = await createApp({ env, logger, lifecycle });

const server = app.listen(env.PORT, (error) => {
  // Express 5 passes listen errors (e.g. EADDRINUSE) to this callback
  if (error) {
    logger.fatal({ err: error }, "Could not start the server");
    process.exit(1);
  }
  const { port } = server.address() as AddressInfo;
  logger.info(`API listening on http://localhost:${port} (docs at /docs)`);
});

// Longer than a typical load balancer idle timeout (60 s), so the balancer,
// not Node, closes idle keep-alive connections: avoids racing 502s.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

/**
 * Graceful shutdown: on SIGTERM (what Docker, Kubernetes and most hosts send
 * before stopping a process) we fail the readiness probe, stop accepting new
 * connections, let in-flight requests finish, then exit. A timer forces the
 * exit if something hangs.
 */
function shutdown(signal: string, exitCode = 0) {
  if (lifecycle.shuttingDown) return;
  lifecycle.shuttingDown = true;
  logger.info({ signal }, "Shutting down");

  const timer = setTimeout(() => {
    logger.error("Requests still open after the timeout; forcing exit");
    server.closeAllConnections();
    process.exit(1);
  }, env.SHUTDOWN_TIMEOUT_MS);
  timer.unref(); // the timer alone mustn't keep the process alive

  server.close((error) => {
    if (error) logger.error({ err: error }, "Error while closing the server");
    logger.info("Server closed");
    process.exit(error ? 1 : exitCode);
  });
  server.closeIdleConnections(); // idle keep-alive sockets would block close()
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT")); // Ctrl+C

// A promise nobody handled, or an exception nothing caught: the process may
// be in an unknown state. Log it, then shut down rather than limp on.
process.on("unhandledRejection", (reason) => {
  logger.fatal({ err: reason }, "Unhandled promise rejection");
  shutdown("unhandledRejection", 1);
});
process.on("uncaughtException", (error) => {
  logger.fatal({ err: error }, "Uncaught exception");
  shutdown("uncaughtException", 1);
});
