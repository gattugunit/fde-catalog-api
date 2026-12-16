import { HealthSchema } from "../../contracts/index.js";
import { defineRoute, type AnyRoute } from "../../lib/route.js";

/** Shared with server.ts, which flips it when shutdown starts. */
export interface Lifecycle {
  shuttingDown: boolean;
}

// Two probes, as Kubernetes and most platforms expect:
//   live:  is the process healthy? (No → restart it.)
//   ready: should it get traffic? (No → stop routing to it, e.g. while
//          draining connections during a graceful shutdown.)
export function healthRoutes(lifecycle: Lifecycle): AnyRoute[] {
  const body = () => ({
    status: lifecycle.shuttingDown
      ? ("shutting_down" as const)
      : ("ok" as const),
    uptimeSeconds: Math.round(process.uptime()),
  });
  return [
    defineRoute({
      method: "get",
      path: "/health/live",
      operationId: "liveness",
      summary: "Liveness probe",
      tags: ["Health"],
      responses: {
        200: { description: "The process is up", schema: HealthSchema },
      },
      handler: () => ({
        body: body(),
        headers: { "Cache-Control": "no-store" },
      }),
    }),
    defineRoute({
      method: "get",
      path: "/health/ready",
      operationId: "readiness",
      summary: "Readiness probe",
      tags: ["Health"],
      responses: {
        200: { description: "Ready for traffic", schema: HealthSchema },
        503: {
          description: "Shutting down: send traffic elsewhere",
          schema: HealthSchema,
        },
      },
      handler: () => ({
        status: lifecycle.shuttingDown ? 503 : 200,
        body: body(),
        headers: { "Cache-Control": "no-store" },
      }),
    }),
  ];
}
