import { z } from "zod";

export const CategorySchema = z.enum([
  "electronics",
  "workspace",
  "audio",
  "accessories",
]);
export type Category = z.infer<typeof CategorySchema>;

export const ProductSchema = z.object({
  id: z.string(),
  title: z.string().min(1),
  description: z.string(),
  price: z.number().positive(),
  category: CategorySchema,
  rating: z.number().min(0).max(5),
  stock: z.number().int().nonnegative(),
  imageUrl: z.url(),
});
export type Product = z.infer<typeof ProductSchema>;

export const ProductListSchema = z.array(ProductSchema);

export const ProductIdParamsSchema = z.object({ id: z.string().min(1) });

export const PRODUCT_SORT_FIELDS = ["title", "price", "rating"] as const;

/**
 * GET /products query. Everything is optional, so a bare GET /products still
 * returns the whole catalog as before. Sending `page` switches on pagination:
 * the body stays an array and the total arrives in X-Total-Count.
 */
export const ProductQuerySchema = z.object({
  category: CategorySchema.optional(),
  q: z.string().trim().max(100).optional(),
  sort: z.enum(PRODUCT_SORT_FIELDS).optional(),
  dir: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(50).default(12),
});
export type ProductQuery = z.infer<typeof ProductQuerySchema>;
