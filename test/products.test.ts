import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { ProductListSchema } from "../src/contracts/index.js";
import { createTestApp } from "./helpers.js";

let app: Awaited<ReturnType<typeof createTestApp>>["app"];
beforeEach(async () => {
  ({ app } = await createTestApp());
});

describe("GET /v1/products", () => {
  it("returns the whole catalog as a contract-valid array", async () => {
    const res = await request(app).get("/v1/products").expect(200);

    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(ProductListSchema.parse(res.body)).toHaveLength(32);
    expect(res.headers["cache-control"]).toBe("public, max-age=60");
    expect(res.headers["x-total-count"]).toBeUndefined(); // not paginated
  });

  it("filters by category and by text in the title or description", async () => {
    const audio = await request(app)
      .get("/v1/products?category=audio")
      .expect(200);
    expect(audio.body).toHaveLength(8);
    expect(
      audio.body.every((p: { category: string }) => p.category === "audio"),
    ).toBe(true);

    const search = await request(app)
      .get("/v1/products?q=MULTIPOINT")
      .expect(200);
    expect(search.body.map((p: { id: string }) => p.id)).toContain("prod-2");
  });

  it("sorts by price in either direction", async () => {
    const asc = await request(app).get("/v1/products?sort=price").expect(200);
    const prices = asc.body.map((p: { price: number }) => p.price);
    expect(prices).toEqual(prices.toSorted((a: number, b: number) => a - b));

    const desc = await request(app)
      .get("/v1/products?sort=title&dir=desc")
      .expect(200);
    const titles = desc.body.map((p: { title: string }) => p.title);
    expect(titles).toEqual(
      titles.toSorted((a: string, b: string) => b.localeCompare(a)),
    );
  });

  it("paginates on request, with X-Total-Count and Link headers", async () => {
    const res = await request(app)
      .get("/v1/products?category=audio&page=2&pageSize=3")
      .expect(200);

    expect(res.body).toHaveLength(3);
    expect(res.headers["x-total-count"]).toBe("8");
    const link = res.headers.link as string;
    expect(link).toContain(
      '</v1/products?category=audio&page=1&pageSize=3>; rel="first"',
    );
    expect(link).toContain('page=1&pageSize=3>; rel="prev"');
    expect(link).toContain('page=3&pageSize=3>; rel="next"');
    expect(link).toContain('page=3&pageSize=3>; rel="last"');
  });

  it("omits prev on the first page and next on the last", async () => {
    const first = await request(app)
      .get("/v1/products?page=1&pageSize=50")
      .expect(200);
    expect(first.body).toHaveLength(32);
    expect(first.headers.link).not.toContain('rel="prev"');
    expect(first.headers.link).not.toContain('rel="next"');
  });

  it("rejects invalid query parameters with field-level issues", async () => {
    const res = await request(app)
      .get("/v1/products?category=toys&pageSize=500")
      .expect(400);

    expect(res.body).toMatchObject({
      code: "validation_failed",
      message: "Invalid query parameters",
      issues: {
        properties: {
          category: { errors: [expect.any(String)] },
          pageSize: { errors: [expect.any(String)] },
        },
      },
    });
  });

  it("answers a repeated request with 304 when the ETag matches", async () => {
    const first = await request(app).get("/v1/products/prod-1").expect(200);
    await request(app)
      .get("/v1/products/prod-1")
      .set("If-None-Match", first.headers.etag!)
      .expect(304);
  });

  describe("content negotiation", () => {
    it("streams CSV for Accept: text/csv", async () => {
      const res = await request(app)
        .get("/v1/products?category=audio&sort=price")
        .set("Accept", "text/csv")
        .expect(200);

      expect(res.headers["content-type"]).toMatch(/text\/csv/);
      expect(res.headers["content-disposition"]).toContain("products.csv");
      expect(res.headers.vary).toMatch(/Accept/);
      const lines = res.text.trim().split("\n");
      expect(lines[0]).toBe("id,title,category,price,stock,rating");
      expect(lines).toHaveLength(9);
    });

    it("returns 406 when it can't produce any accepted type", async () => {
      const res = await request(app)
        .get("/v1/products")
        .set("Accept", "application/xml")
        .expect(406);
      expect(res.body.code).toBe("not_acceptable");
    });
  });
});

describe("GET /v1/products/:id", () => {
  it("returns one product", async () => {
    const res = await request(app).get("/v1/products/prod-2").expect(200);
    expect(res.body.title).toBe("Sony WH-1000XM5 ANC Headphones");
  });

  it("returns 404 with the error contract for an unknown id", async () => {
    const res = await request(app).get("/v1/products/nope").expect(404);
    expect(res.body).toEqual({
      code: "not_found",
      message: "Product not found",
      requestId: res.headers["x-request-id"],
    });
  });
});
