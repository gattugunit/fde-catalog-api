import type { Product, ProductQuery } from "../../contracts/index.js";
import { notFound } from "../../lib/errors.js";
import type { ProductsRepository } from "./products.repository.js";

export interface ProductResult {
  items: Product[];
  /** Matches before paging; undefined when the request wasn't paginated. */
  total?: number;
}

export class ProductsService {
  constructor(private readonly products: ProductsRepository) {}

  list(query: ProductQuery): ProductResult {
    const needle = query.q?.toLowerCase();
    let items = this.products
      .all()
      .filter((p) => !query.category || p.category === query.category)
      .filter(
        (p) =>
          !needle ||
          p.title.toLowerCase().includes(needle) ||
          p.description.toLowerCase().includes(needle),
      );

    if (query.sort) {
      const key = query.sort;
      const sign = query.dir === "desc" ? -1 : 1;
      items = items.toSorted((a, b) =>
        typeof a[key] === "string"
          ? sign * String(a[key]).localeCompare(String(b[key]))
          : sign * (Number(a[key]) - Number(b[key])),
      );
    }

    if (query.page === undefined) return { items };
    const start = (query.page - 1) * query.pageSize;
    return {
      items: items.slice(start, start + query.pageSize),
      total: items.length,
    };
  }

  get(id: string): Product {
    const product = this.products.findById(id);
    if (!product) throw notFound("Product not found");
    return product;
  }
}

const CSV_COLUMNS = [
  "id",
  "title",
  "category",
  "price",
  "stock",
  "rating",
] as const satisfies readonly (keyof Product)[];

/**
 * One CSV line at a time, so a large export streams instead of being built
 * in memory. Cells are quoted, and ones starting with = + - @ are prefixed
 * with ' so spreadsheet apps don't run them as formulas (CSV injection).
 */
export function* toCsvLines(products: Iterable<Product>): Generator<string> {
  const cell = (value: string | number) => {
    let text = String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  yield `${CSV_COLUMNS.join(",")}\n`;
  for (const product of products) {
    yield `${CSV_COLUMNS.map((column) => cell(product[column])).join(",")}\n`;
  }
}
