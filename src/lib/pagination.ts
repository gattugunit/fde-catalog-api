import type { Request } from "express";

/**
 * RFC 8288 Link header for page-based pagination, e.g.
 *   </v1/orders?page=1&pageSize=5>; rel="first", </v1/orders?page=3&pageSize=5>; rel="next"
 * Clients follow the links instead of building URLs (the HATEOAS idea),
 * and every other query parameter (filters, sort) is preserved.
 */
export function paginationLinks(
  req: Request,
  page: number,
  pageSize: number,
  total: number,
): string {
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const url = new URL(req.originalUrl, "http://placeholder");
  const linkTo = (target: number, rel: string) => {
    url.searchParams.set("page", String(target));
    url.searchParams.set("pageSize", String(pageSize));
    return `<${url.pathname}${url.search}>; rel="${rel}"`;
  };

  const links = [linkTo(1, "first")];
  if (page > 1) links.push(linkTo(Math.min(page - 1, lastPage), "prev"));
  if (page < lastPage) links.push(linkTo(page + 1, "next"));
  links.push(linkTo(lastPage, "last"));
  return links.join(", ");
}

/** Headers to document on paginated responses. */
export const PAGINATION_HEADERS = {
  Link: 'RFC 8288 links to the first, prev, next and last pages (rel="…")',
  "X-Total-Count": "Number of matching items across all pages",
};
