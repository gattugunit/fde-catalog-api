import { createHash, randomInt } from "node:crypto";
import type {
  CreateOrderRequest,
  Order,
  OrderPage,
  OrderQuery,
} from "../../contracts/index.js";
import { conflict, notFound, validationFailed } from "../../lib/errors.js";
import type { ProductsRepository } from "../products/products.repository.js";
import type {
  IdempotencyStore,
  OrdersRepository,
} from "./orders.repository.js";

const cents = (amount: number) => Math.round(amount * 100);

export class OrdersService {
  constructor(
    private readonly orders: OrdersRepository,
    private readonly products: ProductsRepository,
    private readonly idempotency: IdempotencyStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Filter, sort and page on the server; the client downloads one page. */
  list(
    userId: string,
    { page, pageSize, q, sort, dir }: OrderQuery,
  ): OrderPage {
    const needle = q.toLowerCase();
    const matches = this.orders
      .forUser(userId)
      .filter(
        (o) =>
          !needle ||
          o.id.toLowerCase().includes(needle) ||
          o.items.some((i) => i.title.toLowerCase().includes(needle)),
      );

    const sign = dir === "asc" ? 1 : -1;
    const sorted = matches.toSorted((a, b) => {
      const x = a[sort];
      const y = b[sort];
      return (x < y ? -1 : x > y ? 1 : 0) * sign;
    });

    const start = (page - 1) * pageSize;
    return {
      items: sorted.slice(start, start + pageSize),
      page,
      pageSize,
      total: matches.length,
    };
  }

  /**
   * Places an order. Returns `replayed: true` when this Idempotency-Key was
   * already used for the same request: the original order comes back and
   * nothing new is created (a double click or network retry is harmless).
   */
  create(
    userId: string,
    request: CreateOrderRequest,
    idempotencyKey: string,
  ): { order: Order; replayed: boolean } {
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(request))
      .digest("base64url");
    const previous = this.idempotency.get(userId, idempotencyKey);
    if (previous) {
      if (previous.fingerprint !== fingerprint) {
        throw conflict(
          "This Idempotency-Key was already used for a different order",
        );
      }
      const order = this.orders.find(userId, previous.orderId);
      if (order) return { order, replayed: true };
    }

    const items = this.checkItems(request);
    // Everything from here to save() is synchronous, so no other request can
    // run in between (single-threaded event loop): the stock check and the
    // stock update can't race. With a database this would be a transaction.
    for (const item of items) {
      this.products.adjustStock(item.productId, -item.quantity);
    }
    const order = this.orders.save(userId, {
      id: this.newOrderId(),
      createdAt: this.now().toISOString(),
      status: "processing",
      total: request.total,
      items,
    });
    this.idempotency.set(userId, idempotencyKey, fingerprint, order.id);
    return { order, replayed: false };
  }

  get(userId: string, id: string): Order {
    const order = this.orders.find(userId, id);
    if (!order) throw notFound("Order not found");
    return order;
  }

  /**
   * Only orders that haven't shipped can be cancelled; stock is returned.
   * Cancelling twice is not an error: the end state is the same, which keeps
   * the request idempotent and safe to retry.
   */
  cancel(userId: string, id: string): Order {
    const order = this.get(userId, id);
    if (order.status === "cancelled") return order;
    if (order.status !== "processing") {
      throw conflict(`Order is already ${order.status}`);
    }
    for (const item of order.items) {
      if (this.products.findById(item.productId)) {
        this.products.adjustStock(item.productId, item.quantity);
      }
    }
    return this.orders.save(userId, { ...order, status: "cancelled" });
  }

  /**
   * Never trust prices or totals from the client: re-check every line
   * against the catalog. Titles are taken from the catalog too.
   */
  private checkItems(request: CreateOrderRequest) {
    const ids = request.items.map((i) => i.productId);
    if (new Set(ids).size !== ids.length) {
      throw validationFailed("Each product may appear only once per order");
    }

    const items = request.items.map((item) => {
      const product = this.products.findById(item.productId);
      if (!product) {
        throw validationFailed(`Unknown product ${item.productId}`);
      }
      if (cents(product.price) !== cents(item.price)) {
        throw conflict(
          `The price of ${product.title} has changed. Review your cart and try again.`,
        );
      }
      if (item.quantity > product.stock) {
        throw conflict(
          product.stock === 0
            ? `${product.title} is sold out`
            : `Only ${product.stock} of ${product.title} left in stock`,
        );
      }
      return { ...item, title: product.title };
    });

    const expected = items.reduce(
      (sum, i) => sum + cents(i.price) * i.quantity,
      0,
    );
    if (expected !== cents(request.total)) {
      throw validationFailed(
        `Order total should be ${expected / 100}, not ${request.total}`,
      );
    }
    return items;
  }

  private newOrderId(): string {
    let id: string;
    do id = `ORD-${randomInt(10_000, 100_000)}`;
    while (this.orders.has(id));
    return id;
  }
}
