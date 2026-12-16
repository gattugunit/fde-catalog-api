import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { createTestApp } from "./helpers.js";

describe("OpenAPI document", () => {
  it("is committed and up to date (run `npm run openapi` if this fails)", async () => {
    const { openApi } = await createTestApp();
    const committed = JSON.parse(
      await readFile(new URL("../docs/openapi.json", import.meta.url), "utf8"),
    );
    expect(committed).toEqual(JSON.parse(JSON.stringify(openApi)));
  });

  it("documents every route, with unique operation IDs", async () => {
    const { openApi } = await createTestApp();
    const operations = Object.entries(openApi.paths).flatMap(
      ([path, methods]) =>
        Object.entries(methods).map(([method, op]) => ({
          route: `${method.toUpperCase()} ${path}`,
          operationId: (op as { operationId: string }).operationId,
        })),
    );

    expect(operations.map((o) => o.route).sort()).toEqual([
      "GET /health/live",
      "GET /health/ready",
      "GET /v1/orders",
      "GET /v1/orders/{id}",
      "GET /v1/products",
      "GET /v1/products/{id}",
      "PATCH /v1/orders/{id}",
      "POST /v1/auth/login",
      "POST /v1/auth/logout",
      "POST /v1/auth/refresh",
      "POST /v1/orders",
    ]);
    const ids = operations.map((o) => o.operationId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("describes inputs, auth and named schemas", async () => {
    const { openApi } = await createTestApp();
    const create = openApi.paths["/v1/orders"]!.post as Record<string, unknown>;

    expect(create.security).toEqual([{ bearerAuth: [] }]);
    expect(create.parameters).toContainEqual(
      expect.objectContaining({
        name: "Idempotency-Key",
        in: "header",
        required: true,
      }),
    );
    expect(create.requestBody).toMatchObject({
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/CreateOrderRequest" },
        },
      },
    });
    expect(Object.keys(create.responses as object)).toEqual([
      "201",
      "400",
      "401",
      "409",
      "500",
    ]);
    expect(Object.keys(openApi.components.schemas)).toEqual(
      expect.arrayContaining([
        "Product",
        "Order",
        "OrderPage",
        "ApiError",
        "LoginResponse",
      ]),
    );

    // Every $ref points at a schema that exists
    const refs =
      JSON.stringify(openApi).match(/#\/components\/schemas\/\w+/g) ?? [];
    for (const ref of new Set(refs)) {
      expect(openApi.components.schemas).toHaveProperty(ref.split("/").at(-1)!);
    }
  });
});
