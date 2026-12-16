// One definition per endpoint: method, path, input schemas, documented
// responses and the handler. From that single object we
//   1. register the Express route, with validation and auth in front of it,
//   2. give the handler fully typed, already-validated input,
//   3. check in dev and test that the handler only sends documented responses,
//   4. generate the OpenAPI document (src/docs/openapi.ts).
// So the docs can't describe an API that the code doesn't implement.
import type { Request, RequestHandler, Response, Router } from "express";
import { z } from "zod";
import { ApiErrorBodySchema } from "../contracts/index.js";
import { validationFailed } from "./errors.js";

export type HttpMethod = "get" | "post" | "put" | "patch" | "delete";

/** The signed-in user, as proven by the access token. */
export interface AuthUser {
  id: string;
}

export interface ResponseSpec {
  description: string;
  /** JSON body schema. Omit for responses without a body (204). */
  schema?: z.ZodType;
  /** Extra media types this status can return, e.g. text/csv. Docs only. */
  alsoProduces?: Record<string, { example?: string }>;
  /** Response headers worth documenting: name → description. */
  headers?: Record<string, string>;
}

type Maybe = z.ZodType | undefined;
type Out<S extends Maybe> = S extends z.ZodType ? z.output<S> : undefined;

export interface RouteContext<
  P extends Maybe,
  Q extends Maybe,
  B extends Maybe,
  H extends Maybe,
  A extends boolean,
> {
  params: Out<P>;
  query: Out<Q>;
  body: Out<B>;
  headers: Out<H>;
  user: A extends true ? AuthUser : undefined;
  req: Request;
  res: Response;
}

/** What a handler returns. Return nothing if it wrote to `res` itself. */
export interface Reply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface RouteSpec<
  P extends Maybe = undefined,
  Q extends Maybe = undefined,
  B extends Maybe = undefined,
  H extends Maybe = undefined,
  A extends boolean = false,
> {
  method: HttpMethod;
  /** Express syntax: /products/:id */
  path: string;
  operationId: string;
  summary: string;
  description?: string;
  tags: string[];
  /** Require `Authorization: Bearer <access token>`. */
  auth?: A;
  params?: P;
  query?: Q;
  body?: B;
  headers?: H;
  responses: Record<number, ResponseSpec>;
  /** Runs before auth and validation, e.g. a rate limiter. */
  middleware?: RequestHandler[];
  /** OpenAPI security requirement override (docs only). */
  security?: Record<string, string[]>[];
  handler: (
    ctx: RouteContext<P, Q, B, H, A>,
  ) => Reply | void | Promise<Reply | void>;
}

/** A route with its type parameters erased, for lists of routes. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyRoute = RouteSpec<any, any, any, any, any>;

/** Identity function whose only job is type inference for the handler. */
export function defineRoute<
  P extends Maybe = undefined,
  Q extends Maybe = undefined,
  B extends Maybe = undefined,
  H extends Maybe = undefined,
  const A extends boolean = false, // `const`: infer `true`, not `boolean`
>(spec: RouteSpec<P, Q, B, H, A>): RouteSpec<P, Q, B, H, A> {
  return spec;
}

/** For documenting error statuses: every error uses the ApiError body. */
export const errorResponse = (description: string): ResponseSpec => ({
  description,
  schema: ApiErrorBodySchema,
});

function parseInput<S extends Maybe>(
  schema: S,
  value: unknown,
  where: string,
): Out<S> {
  if (!schema) return undefined as Out<S>;
  const result = schema.safeParse(value);
  if (!result.success) {
    throw validationFailed(`Invalid ${where}`, z.treeifyError(result.error));
  }
  return result.data as Out<S>;
}

export interface MountOptions {
  /** Verifies the bearer token, or throws a 401 AppError. */
  authenticate: (req: Request) => Promise<AuthUser>;
  /** Fail loudly if a handler sends a status or body its spec doesn't list. */
  checkResponses: boolean;
}

export function mountRoutes(
  router: Router,
  routes: AnyRoute[],
  options: MountOptions,
): Router {
  for (const route of routes) {
    // Express 5 forwards a rejected promise to the error middleware by
    // itself: no try/catch or asyncHandler wrapper needed.
    const handler: RequestHandler = async (req, res) => {
      // Who first (401), then what (400)
      const user = route.auth ? await options.authenticate(req) : undefined;
      const ctx = {
        params: parseInput(route.params, req.params, "path parameters"),
        query: parseInput(route.query, req.query, "query parameters"),
        headers: parseInput(route.headers, req.headers, "headers"),
        body: parseInput(route.body, req.body, "request body"),
        user,
        req,
        res,
      };

      const reply = await route.handler(ctx);
      if (!reply) return; // the handler wrote the response itself

      const status = reply.status ?? 200;
      if (options.checkResponses) checkResponse(route, status, reply.body);
      if (reply.headers) res.set(reply.headers);
      if (reply.body === undefined) res.status(status).end();
      else res.status(status).json(reply.body);
    };

    router[route.method](route.path, ...(route.middleware ?? []), handler);
  }
  return router;
}

/** Throws (→ 500) if the response isn't the one the docs promise. */
function checkResponse(route: AnyRoute, status: number, body: unknown) {
  const where = `${route.method.toUpperCase()} ${route.path}`;
  const spec = route.responses[status];
  if (!spec) {
    throw new Error(`${where} sent undocumented status ${status}`);
  }
  if (!spec.schema) {
    if (body !== undefined) {
      throw new Error(`${where} ${status} must not have a body`);
    }
    return;
  }
  const result = spec.schema.safeParse(body);
  if (!result.success) {
    throw new Error(
      `${where} ${status} body doesn't match its schema:\n${z.prettifyError(result.error)}`,
    );
  }
}
