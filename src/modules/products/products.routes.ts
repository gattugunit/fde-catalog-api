import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  ProductIdParamsSchema,
  ProductListSchema,
  ProductQuerySchema,
  ProductSchema,
} from "../../contracts/index.js";
import { AppError } from "../../lib/errors.js";
import { PAGINATION_HEADERS, paginationLinks } from "../../lib/pagination.js";
import { defineRoute, errorResponse, type AnyRoute } from "../../lib/route.js";
import { toCsvLines, type ProductsService } from "./products.service.js";

// The catalog changes rarely: let browsers and CDNs reuse it for a minute.
// Express also adds an ETag, so a revalidation costs a 304 with no body.
const CACHE_CONTROL = "public, max-age=60";

export function productRoutes(products: ProductsService): AnyRoute[] {
  return [
    defineRoute({
      method: "get",
      path: "/products",
      operationId: "listProducts",
      summary: "List products",
      description:
        "Without `page`, returns the whole (filtered, sorted) catalog. With `page`, returns that page and sets `X-Total-Count` and `Link`. Send `Accept: text/csv` for a CSV export.",
      tags: ["Products"],
      query: ProductQuerySchema,
      responses: {
        200: {
          description: "Matching products",
          schema: ProductListSchema,
          alsoProduces: {
            "text/csv": { example: "id,title,category,price,stock,rating\n" },
          },
          headers: PAGINATION_HEADERS,
        },
        406: errorResponse("Accept matches neither JSON nor CSV"),
      },
      async handler({ query, req, res }) {
        // Content negotiation: the same resource in the format asked for
        const format = req.accepts(["json", "csv"]);
        if (!format) {
          throw new AppError(
            406,
            "not_acceptable",
            "Supported types: application/json, text/csv",
          );
        }
        // The response depends on Accept: caches must key on it too.
        // res.vary appends, keeping the "Vary: Origin" that CORS added.
        res.vary("Accept");
        const result = products.list(query);
        const headers: Record<string, string> = {
          "Cache-Control": CACHE_CONTROL,
        };
        if (result.total !== undefined && query.page !== undefined) {
          headers["X-Total-Count"] = String(result.total);
          headers.Link = paginationLinks(
            req,
            query.page,
            query.pageSize,
            result.total,
          );
        }

        if (format === "csv") {
          res.set(headers).type("text/csv").attachment("products.csv");
          // A stream: rows go out as they're produced, and pipeline handles
          // backpressure and cleans up if the client disconnects.
          await pipeline(Readable.from(toCsvLines(result.items)), res);
          return;
        }
        return { body: result.items, headers };
      },
    }),

    defineRoute({
      method: "get",
      path: "/products/:id",
      operationId: "getProduct",
      summary: "Get one product",
      tags: ["Products"],
      params: ProductIdParamsSchema,
      responses: {
        200: { description: "The product", schema: ProductSchema },
        404: errorResponse("No product with this id (code: not_found)"),
      },
      handler: ({ params }) => ({
        body: products.get(params.id),
        headers: { "Cache-Control": CACHE_CONTROL },
      }),
    }),
  ];
}
