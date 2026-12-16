import { z } from "zod";

export const OrderStatusSchema = z.enum([
  "processing",
  "shipped",
  "delivered",
  "cancelled",
]);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

export const OrderItemSchema = z.object({
  productId: z.string(),
  title: z.string(),
  quantity: z.number().int().positive(),
  price: z.number().positive(),
});
export type OrderItem = z.infer<typeof OrderItemSchema>;

export const OrderSchema = z.object({
  id: z.string(),
  createdAt: z.string(), // ISO 8601
  status: OrderStatusSchema,
  total: z.number().positive(),
  items: z.array(OrderItemSchema),
});
export type Order = z.infer<typeof OrderSchema>;

/** POST /orders body. The server re-checks every price and the total. */
export const CreateOrderRequestSchema = z.object({
  items: z.array(OrderItemSchema).min(1, "An order needs at least one item"),
  total: z.number().positive(),
});
export type CreateOrderRequest = z.infer<typeof CreateOrderRequestSchema>;

export const IdempotencyHeadersSchema = z.object({
  "idempotency-key": z.uuid("Idempotency-Key must be a UUID"),
});

export const ORDER_SORT_FIELDS = [
  "createdAt",
  "id",
  "status",
  "total",
] as const;

export const OrderQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(5),
  q: z.string().trim().max(100).default(""),
  sort: z.enum(ORDER_SORT_FIELDS).default("createdAt"),
  dir: z.enum(["asc", "desc"]).default("desc"),
});
export type OrderQuery = z.infer<typeof OrderQuerySchema>;

export const OrderPageSchema = z.object({
  items: z.array(OrderSchema),
  page: z.number().int(),
  pageSize: z.number().int(),
  total: z.number().int(), // matching orders across ALL pages
});
export type OrderPage = z.infer<typeof OrderPageSchema>;

export const OrderIdParamsSchema = z.object({ id: z.string().min(1) });

/** PATCH /orders/:id body: the only change a customer may make is cancelling. */
export const OrderPatchSchema = z.object({ status: z.literal("cancelled") });
