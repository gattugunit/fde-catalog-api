import type { Order } from "../../contracts/index.js";

interface StoredOrder extends Order {
  userId: string;
}

const SEED_ORDERS: StoredOrder[] = [
  {
    id: "ORD-9041",
    userId: "u-1",
    createdAt: "2026-11-12T10:30:00.000Z",
    status: "delivered",
    total: 298,
    items: [
      {
        productId: "prod-1",
        title: "Keychron Q1 Pro Mechanical Keyboard",
        quantity: 1,
        price: 199,
      },
      {
        productId: "prod-4",
        title: "Logitech MX Master 3S",
        quantity: 1,
        price: 99,
      },
    ],
  },
];

const toOrder = ({ userId: _userId, ...order }: StoredOrder): Order => order;

/** In-memory orders, always scoped to one user. */
export class OrdersRepository {
  private readonly orders = new Map<string, StoredOrder>(
    structuredClone(SEED_ORDERS).map((o) => [o.id, o]),
  );

  forUser(userId: string): Order[] {
    return [...this.orders.values()]
      .filter((o) => o.userId === userId)
      .map(toOrder);
  }

  /** Another user's order is treated as missing: don't reveal it exists. */
  find(userId: string, id: string): Order | undefined {
    const order = this.orders.get(id);
    return order?.userId === userId ? toOrder(order) : undefined;
  }

  has(id: string): boolean {
    return this.orders.has(id);
  }

  save(userId: string, order: Order): Order {
    this.orders.set(order.id, { ...structuredClone(order), userId });
    return order;
  }
}

interface IdempotencyRecord {
  fingerprint: string;
  orderId: string;
  expiresAt: number;
}

/** Remembers which order each Idempotency-Key produced, for 24 hours. */
export class IdempotencyStore {
  private readonly records = new Map<string, IdempotencyRecord>();
  static readonly TTL_MS = 24 * 60 * 60 * 1000;

  get(userId: string, key: string, now = Date.now()) {
    const record = this.records.get(`${userId}:${key}`);
    return record && record.expiresAt > now ? record : undefined;
  }

  set(
    userId: string,
    key: string,
    fingerprint: string,
    orderId: string,
    now = Date.now(),
  ) {
    this.records.set(`${userId}:${key}`, {
      fingerprint,
      orderId,
      expiresAt: now + IdempotencyStore.TTL_MS,
    });
  }
}
