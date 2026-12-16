import type { Product } from "../../contracts/index.js";
import seed from "../../data/products.json" with { type: "json" };

/**
 * In-memory catalog, loaded from a JSON seed. Each app instance gets its own
 * copy, so tests never share state. A database-backed version would keep
 * these method signatures (made async).
 */
export class ProductsRepository {
  private readonly products: Product[] = structuredClone(seed) as Product[];

  all(): readonly Product[] {
    return this.products;
  }

  findById(id: string): Product | undefined {
    return this.products.find((p) => p.id === id);
  }

  /** Changes stock by `delta` (negative to reserve, positive to restore). */
  adjustStock(id: string, delta: number): void {
    const product = this.findById(id);
    if (!product) throw new Error(`Unknown product ${id}`);
    if (product.stock + delta < 0)
      throw new Error(`Stock below zero for ${id}`);
    product.stock += delta;
  }
}
