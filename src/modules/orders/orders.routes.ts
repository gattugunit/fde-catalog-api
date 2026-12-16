import {
  CreateOrderRequestSchema,
  IdempotencyHeadersSchema,
  OrderIdParamsSchema,
  OrderPageSchema,
  OrderPatchSchema,
  OrderQuerySchema,
  OrderSchema,
} from "../../contracts/index.js";
import { PAGINATION_HEADERS, paginationLinks } from "../../lib/pagination.js";
import { defineRoute, errorResponse, type AnyRoute } from "../../lib/route.js";
import type { OrdersService } from "./orders.service.js";

// Per-user data: never store in shared caches
const PRIVATE = { "Cache-Control": "private, no-store" };

export function orderRoutes(orders: OrdersService): AnyRoute[] {
  return [
    defineRoute({
      method: "get",
      path: "/orders",
      operationId: "listOrders",
      summary: "One page of the signed-in user's orders, filtered and sorted",
      tags: ["Orders"],
      auth: true,
      query: OrderQuerySchema,
      responses: {
        200: {
          description: "A page of orders",
          schema: OrderPageSchema,
          headers: PAGINATION_HEADERS,
        },
      },
      handler({ user, query, req }) {
        const page = orders.list(user.id, query);
        return {
          body: page,
          headers: {
            ...PRIVATE,
            "X-Total-Count": String(page.total),
            Link: paginationLinks(req, page.page, page.pageSize, page.total),
          },
        };
      },
    }),

    defineRoute({
      method: "post",
      path: "/orders",
      operationId: "createOrder",
      summary: "Place an order",
      description:
        "Send a new UUID in `Idempotency-Key` for each checkout attempt. Repeating a key with the same body returns the original order (with `Idempotent-Replayed: true`) instead of creating another.",
      tags: ["Orders"],
      auth: true,
      headers: IdempotencyHeadersSchema,
      body: CreateOrderRequestSchema,
      responses: {
        201: {
          description: "Order created (or replayed)",
          schema: OrderSchema,
          headers: {
            Location: "URL of the new order",
            "Idempotent-Replayed":
              '"true" when this is a repeat of an earlier request',
          },
        },
        409: errorResponse(
          "Price changed, not enough stock, or Idempotency-Key reused with a different body (code: conflict)",
        ),
      },
      handler({ user, headers, body, req }) {
        const { order, replayed } = orders.create(
          user.id,
          body,
          headers["idempotency-key"],
        );
        return {
          status: 201,
          body: order,
          headers: {
            ...PRIVATE,
            Location: `${req.baseUrl}/orders/${encodeURIComponent(order.id)}`,
            ...(replayed && { "Idempotent-Replayed": "true" }),
          },
        };
      },
    }),

    defineRoute({
      method: "get",
      path: "/orders/:id",
      operationId: "getOrder",
      summary: "Get one of the signed-in user's orders",
      tags: ["Orders"],
      auth: true,
      params: OrderIdParamsSchema,
      responses: {
        200: { description: "The order", schema: OrderSchema },
        404: errorResponse("No such order for this user (code: not_found)"),
      },
      handler: ({ user, params }) => ({
        body: orders.get(user.id, params.id),
        headers: PRIVATE,
      }),
    }),

    defineRoute({
      method: "patch",
      path: "/orders/:id",
      operationId: "cancelOrder",
      summary: "Cancel an order that hasn't shipped",
      description:
        "Idempotent: cancelling an order that is already cancelled returns it unchanged.",
      tags: ["Orders"],
      auth: true,
      params: OrderIdParamsSchema,
      body: OrderPatchSchema,
      responses: {
        200: { description: "The cancelled order", schema: OrderSchema },
        404: errorResponse("No such order for this user (code: not_found)"),
        409: errorResponse(
          "Order already shipped or delivered (code: conflict)",
        ),
      },
      handler: ({ user, params }) => ({
        body: orders.cancel(user.id, params.id),
        headers: PRIVATE,
      }),
    }),
  ];
}
