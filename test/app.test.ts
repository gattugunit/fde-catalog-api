import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { defineRoute, mountRoutes } from "../src/lib/route.js";
import {
  errorHandler,
  notFoundHandler,
} from "../src/middleware/errorHandler.js";
import { requestLogger } from "../src/middleware/requestLogger.js";
import { pino } from "pino";
import { createTestApp } from "./helpers.js";

let ctx: Awaited<ReturnType<typeof createTestApp>>;
beforeEach(async () => {
  ctx = await createTestApp();
});

describe("health probes", () => {
  it("reports live and ready", async () => {
    const live = await request(ctx.app).get("/health/live").expect(200);
    expect(live.body).toEqual({
      status: "ok",
      uptimeSeconds: expect.any(Number),
    });
    await request(ctx.app).get("/health/ready").expect(200);
  });

  it("fails readiness (503) once shutdown has started, but stays live", async () => {
    ctx.lifecycle.shuttingDown = true;
    const ready = await request(ctx.app).get("/health/ready").expect(503);
    expect(ready.body.status).toBe("shutting_down");
    await request(ctx.app).get("/health/live").expect(200);
  });
});

describe("request IDs", () => {
  it("generates one and returns it in the header and error bodies", async () => {
    const res = await request(ctx.app).get("/v1/nope").expect(404);
    expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.body.requestId).toBe(res.headers["x-request-id"]);
  });

  it("reuses a well-formed incoming X-Request-Id and ignores a malicious one", async () => {
    const kept = await request(ctx.app)
      .get("/health/live")
      .set("X-Request-Id", "trace-123");
    expect(kept.headers["x-request-id"]).toBe("trace-123");

    const replaced = await request(ctx.app)
      .get("/health/live")
      .set("X-Request-Id", 'bad id" injected');
    expect(replaced.headers["x-request-id"]).not.toContain("injected");
  });
});

describe("errors", () => {
  it("answers unknown routes with a JSON 404", async () => {
    const res = await request(ctx.app).delete("/v1/products").expect(404);
    expect(res.body).toMatchObject({
      code: "not_found",
      message: "No route for DELETE /v1/products",
    });
  });

  it("answers malformed JSON with 400", async () => {
    const res = await request(ctx.app)
      .post("/v1/auth/login")
      .set("Content-Type", "application/json")
      .send("{bad json")
      .expect(400);
    expect(res.body).toMatchObject({
      code: "validation_failed",
      message: "Request body is not valid JSON",
    });
  });

  it("answers a body over 100 kB with 413", async () => {
    const res = await request(ctx.app)
      .post("/v1/auth/login")
      .send({ email: "a@b.co", password: "x".repeat(200_000) })
      .expect(413);
    expect(res.body.code).toBe("payload_too_large");
  });

  it("answers an unsupported body encoding with 4xx, not 500", async () => {
    const res = await request(ctx.app)
      .post("/v1/auth/login")
      .set("Content-Type", "application/json")
      .set("Content-Encoding", "unknown")
      .send("{}");
    expect(res.status).toBe(415);
    expect(res.body.code).toBe("validation_failed");
  });
});

describe("security headers and CORS", () => {
  it("sets Helmet's headers and hides X-Powered-By", async () => {
    const res = await request(ctx.app).get("/health/live");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toContain(
      "default-src 'self'",
    );
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it("allows the configured origin with credentials", async () => {
    const res = await request(ctx.app)
      .options("/v1/orders")
      .set("Origin", "http://localhost:3000")
      .set("Access-Control-Request-Method", "POST")
      .set(
        "Access-Control-Request-Headers",
        "authorization,idempotency-key,content-type",
      )
      .expect(204);
    expect(res.headers["access-control-allow-origin"]).toBe(
      "http://localhost:3000",
    );
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
    expect(res.headers["access-control-allow-headers"]).toContain(
      "idempotency-key",
    );
  });

  it("gives other origins no CORS permission", async () => {
    const res = await request(ctx.app)
      .get("/v1/products")
      .set("Origin", "https://evil.example");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("static files and docs", () => {
  it("serves the landing page", async () => {
    const res = await request(ctx.app).get("/").expect(200);
    expect(res.text).toContain("FDE Store API");
    await request(ctx.app).get("/styles.css").expect("Content-Type", /css/);
  });

  it("serves Swagger UI and the OpenAPI document", async () => {
    const docs = await request(ctx.app).get("/docs/").expect(200);
    expect(docs.text).toContain("swagger-ui");
    const spec = await request(ctx.app).get("/openapi.json").expect(200);
    expect(spec.body.openapi).toBe("3.1.0");
  });
});

describe("route layer safety nets", () => {
  // A throwaway app with deliberately broken routes
  function brokenApp() {
    const routes = [
      defineRoute({
        method: "get",
        path: "/bug",
        operationId: "bug",
        summary: "Throws",
        tags: [],
        responses: { 200: { description: "never" } },
        handler: () => {
          throw new Error("database password is hunter2");
        },
      }),
      defineRoute({
        method: "get",
        path: "/undocumented",
        operationId: "undocumented",
        summary: "Sends a status it doesn't document",
        tags: [],
        responses: {
          200: { description: "ok", schema: z.object({ ok: z.boolean() }) },
        },
        handler: () => ({ status: 202, body: { ok: true } }),
      }),
      defineRoute({
        method: "get",
        path: "/wrong-shape",
        operationId: "wrongShape",
        summary: "Sends a body that breaks its schema",
        tags: [],
        responses: {
          200: { description: "ok", schema: z.object({ ok: z.boolean() }) },
        },
        handler: () => ({ body: { ok: "yes" } }),
      }),
      defineRoute({
        method: "get",
        path: "/no-body",
        operationId: "noBody",
        summary: "Sends a body on a bodiless status",
        tags: [],
        responses: { 204: { description: "empty" } },
        handler: () => ({ status: 204, body: { surprise: true } }),
      }),
    ];
    const app = express();
    app.use(requestLogger(pino({ level: "silent" })));
    app.use(
      mountRoutes(express.Router(), routes, {
        authenticate: async () => ({ id: "x" }),
        checkResponses: true,
      }),
    );
    app.use(notFoundHandler);
    app.use(errorHandler);
    return app;
  }

  it("hides internal error details behind a generic 500", async () => {
    const res = await request(brokenApp()).get("/bug").expect(500);
    expect(res.body).toEqual({
      code: "internal_error",
      message: "Something went wrong. Please try again.",
      requestId: expect.any(String),
    });
    expect(JSON.stringify(res.body)).not.toContain("hunter2");
  });

  it.each(["/undocumented", "/wrong-shape", "/no-body"])(
    "turns a response that breaks the docs into a 500 (%s)",
    async (path) => {
      await request(brokenApp()).get(path).expect(500);
    },
  );
});
