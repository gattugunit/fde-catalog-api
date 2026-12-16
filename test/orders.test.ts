import { randomUUID } from "node:crypto";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { OrderPageSchema, OrderSchema } from "../src/contracts/index.js";
import { createTestApp, signIn } from "./helpers.js";

let app: Awaited<ReturnType<typeof createTestApp>>["app"];
let token: string;

beforeEach(async () => {
  ({ app } = await createTestApp());
  ({ token } = await signIn(app));
});

const api = {
  get: (url: string) => request(app).get(url).auth(token, { type: "bearer" }),
  post: (url: string, key: string | null = randomUUID()) => {
    const req = request(app).post(url).auth(token, { type: "bearer" });
    return key ? req.set("Idempotency-Key", key) : req;
  },
  patch: (url: string) =>
    request(app).patch(url).auth(token, { type: "bearer" }),
};

// prod-2: Sony headphones, $349, stock 8. prod-3: stock 5. prod-10: sold out.
const HEADPHONES = {
  productId: "prod-2",
  title: "Sony WH-1000XM5 ANC Headphones",
  price: 349,
};
const order = (quantity = 1) => ({
  items: [{ ...HEADPHONES, quantity }],
  total: 349 * quantity,
});
const stockOf = async (id: string) =>
  (await request(app).get(`/v1/products/${id}`)).body.stock as number;

describe("GET /v1/orders", () => {
  it("returns the user's orders as a page", async () => {
    const res = await api.get("/v1/orders").expect(200);

    const page = OrderPageSchema.parse(res.body);
    expect(page).toMatchObject({ page: 1, pageSize: 5, total: 1 });
    expect(page.items[0]!.id).toBe("ORD-9041");
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.headers["x-total-count"]).toBe("1");
  });

  it("filters, sorts and pages on the server", async () => {
    for (let i = 0; i < 3; i++)
      await api.post("/v1/orders").send(order()).expect(201);

    const res = await api
      .get("/v1/orders?q=sony&sort=createdAt&dir=asc&pageSize=2")
      .expect(200);
    expect(res.body.total).toBe(3); // the seed order has no Sony item
    expect(res.body.items).toHaveLength(2);
    expect(res.headers.link).toContain('rel="next"');
  });

  it("rejects an unknown sort field", async () => {
    const res = await api.get("/v1/orders?sort=password").expect(400);
    expect(res.body.issues.properties.sort).toBeDefined();
  });
});

describe("POST /v1/orders", () => {
  it("creates an order, reserves stock and points to it with Location", async () => {
    const res = await api.post("/v1/orders").send(order(2)).expect(201);

    const created = OrderSchema.parse(res.body);
    expect(created).toMatchObject({ status: "processing", total: 698 });
    expect(created.id).toMatch(/^ORD-\d{5}$/);
    expect(res.headers.location).toBe(`/v1/orders/${created.id}`);
    expect(await stockOf("prod-2")).toBe(6);

    await api.get(res.headers.location!).expect(200);
  });

  it("returns the original order when the same Idempotency-Key is replayed", async () => {
    const key = randomUUID();
    const first = await api.post("/v1/orders", key).send(order()).expect(201);
    const retry = await api.post("/v1/orders", key).send(order()).expect(201);

    expect(retry.body).toEqual(first.body);
    expect(retry.headers["idempotent-replayed"]).toBe("true");
    expect(await stockOf("prod-2")).toBe(7); // reserved once, not twice
    expect((await api.get("/v1/orders")).body.total).toBe(2);
  });

  it("refuses to reuse an Idempotency-Key for a different order", async () => {
    const key = randomUUID();
    await api.post("/v1/orders", key).send(order(1)).expect(201);
    const res = await api.post("/v1/orders", key).send(order(2)).expect(409);
    expect(res.body.code).toBe("conflict");
  });

  it("requires a UUID Idempotency-Key", async () => {
    const missing = await api
      .post("/v1/orders", null)
      .send(order())
      .expect(400);
    expect(missing.body.message).toBe("Invalid headers");
    await api.post("/v1/orders", "not-a-uuid").send(order()).expect(400);
  });

  it("rejects a price that doesn't match the catalog", async () => {
    const res = await api
      .post("/v1/orders")
      .send({ items: [{ ...HEADPHONES, price: 1, quantity: 1 }], total: 1 })
      .expect(409);
    expect(res.body.message).toMatch(/price .* has changed/i);
  });

  it("rejects a wrong total", async () => {
    const res = await api
      .post("/v1/orders")
      .send({ ...order(), total: 300 })
      .expect(400);
    expect(res.body.message).toBe("Order total should be 349, not 300");
  });

  it.each([
    ["sold out", { productId: "prod-10", quantity: 1 }, /sold out/],
    [
      "more than in stock",
      { productId: "prod-3", quantity: 6 },
      /Only 5 .* left/,
    ],
  ])(
    "refuses an item that is %s",
    async (_case, { productId, quantity }, message) => {
      const product = (await request(app).get(`/v1/products/${productId}`))
        .body;
      const res = await api
        .post("/v1/orders")
        .send({
          items: [
            { productId, title: product.title, price: product.price, quantity },
          ],
          total: product.price * quantity,
        })
        .expect(409);
      expect(res.body.message).toMatch(message);
    },
  );

  it.each([
    [
      "an unknown product",
      {
        items: [{ ...HEADPHONES, productId: "prod-999", quantity: 1 }],
        total: 349,
      },
    ],
    [
      "a repeated product",
      {
        items: [
          { ...HEADPHONES, quantity: 1 },
          { ...HEADPHONES, quantity: 1 },
        ],
        total: 698,
      },
    ],
    ["no items", { items: [], total: 1 }],
    [
      "a negative quantity",
      { items: [{ ...HEADPHONES, quantity: -1 }], total: 349 },
    ],
  ])("rejects %s with 400", async (_case, body) => {
    const res = await api.post("/v1/orders").send(body).expect(400);
    expect(res.body.code).toBe("validation_failed");
  });

  it("uses the catalog's title, not the client's", async () => {
    const res = await api
      .post("/v1/orders")
      .send({
        items: [{ ...HEADPHONES, title: "<script>", quantity: 1 }],
        total: 349,
      })
      .expect(201);
    expect(res.body.items[0].title).toBe(HEADPHONES.title);
  });
});

describe("GET /v1/orders/:id", () => {
  it("returns 404 for an order that doesn't exist", async () => {
    await api.get("/v1/orders/ORD-0000").expect(404);
  });
});

describe("PATCH /v1/orders/:id", () => {
  it("cancels a processing order and returns its stock", async () => {
    const created = (await api.post("/v1/orders").send(order(3)).expect(201))
      .body;
    expect(await stockOf("prod-2")).toBe(5);

    const res = await api
      .patch(`/v1/orders/${created.id}`)
      .send({ status: "cancelled" })
      .expect(200);
    expect(res.body.status).toBe("cancelled");
    expect(await stockOf("prod-2")).toBe(8);
  });

  it("is idempotent: cancelling twice returns the order, stock unchanged", async () => {
    const created = (await api.post("/v1/orders").send(order()).expect(201))
      .body;
    const cancel = () =>
      api.patch(`/v1/orders/${created.id}`).send({ status: "cancelled" });

    await cancel().expect(200);
    const again = await cancel().expect(200);
    expect(again.body.status).toBe("cancelled");
    expect(await stockOf("prod-2")).toBe(8);
  });

  it("refuses to cancel a delivered order with 409", async () => {
    const res = await api
      .patch("/v1/orders/ORD-9041")
      .send({ status: "cancelled" })
      .expect(409);
    expect(res.body).toMatchObject({
      code: "conflict",
      message: "Order is already delivered",
    });
  });

  it("returns 404 for an unknown order and 400 for any other change", async () => {
    await api
      .patch("/v1/orders/ORD-0000")
      .send({ status: "cancelled" })
      .expect(404);
    await api
      .patch("/v1/orders/ORD-9041")
      .send({ status: "delivered" })
      .expect(400);
  });
});
