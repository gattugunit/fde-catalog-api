// Builds the OpenAPI 3.1 document from the route definitions themselves, so
// the docs list exactly the routes, inputs and responses the code has.
// Served at /openapi.json and /docs; written to docs/openapi.json by
// `npm run openapi` (a test fails if that file is stale).
import { z } from "zod";
import {
  AccessTokenSchema,
  ApiErrorBodySchema,
  CreateOrderRequestSchema,
  HealthSchema,
  LoginRequestSchema,
  LoginResponseSchema,
  OrderPageSchema,
  OrderSchema,
  ProductListSchema,
  ProductSchema,
  UserSchema,
} from "../contracts/index.js";
import type { AnyRoute, ResponseSpec } from "../lib/route.js";

type Json = Record<string, unknown>;

/** Schemas that appear by name under components.schemas. */
const NAMED = {
  Product: ProductSchema,
  ProductList: ProductListSchema,
  Order: OrderSchema,
  OrderPage: OrderPageSchema,
  CreateOrderRequest: CreateOrderRequestSchema,
  User: UserSchema,
  LoginRequest: LoginRequestSchema,
  LoginResponse: LoginResponseSchema,
  AccessToken: AccessTokenSchema,
  ApiError: ApiErrorBodySchema,
  Health: HealthSchema,
};

export interface RouteGroup {
  prefix: string;
  routes: AnyRoute[];
}

export function buildOpenApiDocument(groups: RouteGroup[]) {
  const registry = z.registry<{ id: string }>();
  for (const [id, schema] of Object.entries(NAMED))
    registry.add(schema, { id });
  const components: Record<string, Json> = {};

  /** JSON Schema for one Zod schema; named sub-schemas become $refs. */
  const toSchema = (schema: z.ZodType, io: "input" | "output"): Json => {
    const name = registry.get(schema)?.id;
    if (name) {
      ensureComponent(name, schema, io);
      return { $ref: `#/components/schemas/${name}` };
    }
    const {
      $schema: _,
      $defs,
      ...rest
    } = z.toJSONSchema(schema, {
      io,
      metadata: registry,
      unrepresentable: "any",
    }) as Json & { $defs?: Record<string, Json> };
    for (const [id, def] of Object.entries($defs ?? {}))
      components[id] ??= rewriteRefs(def);
    return rewriteRefs(rest);
  };

  const ensureComponent = (
    name: string,
    schema: z.ZodType,
    io: "input" | "output",
  ) => {
    if (components[name]) return;
    components[name] = {}; // placeholder: guards against recursion
    const {
      $schema: _,
      $defs,
      ...rest
    } = z.toJSONSchema(schema, {
      io,
      metadata: registry,
      unrepresentable: "any",
    }) as Json & { $defs?: Record<string, Json> };
    // A named root comes back as { $ref, $defs: { Name: ... } }
    const own = $defs?.[name] ?? rest;
    for (const [id, def] of Object.entries($defs ?? {})) {
      if (id !== name) components[id] ??= rewriteRefs(def);
    }
    components[name] = rewriteRefs(own);
  };

  /** One OpenAPI parameter per property of a Zod object. */
  const parameters = (schema: z.ZodType | undefined, location: string) => {
    if (!schema) return [];
    const { properties = {}, required = [] } = z.toJSONSchema(schema, {
      io: "input",
    }) as { properties?: Record<string, Json>; required?: string[] };
    return Object.entries(properties).map(([name, property]) => ({
      name: location === "header" ? headerCase(name) : name,
      in: location,
      required: location === "path" || required.includes(name),
      schema: property,
      ...(typeof property.description === "string" && {
        description: property.description,
      }),
    }));
  };

  const response = (spec: ResponseSpec) => {
    const content: Json = {};
    if (spec.schema)
      content["application/json"] = { schema: toSchema(spec.schema, "output") };
    for (const [type, { example }] of Object.entries(spec.alsoProduces ?? {})) {
      content[type] = {
        schema: { type: "string" },
        ...(example && { example }),
      };
    }
    return {
      description: spec.description,
      ...(Object.keys(content).length > 0 && { content }),
      ...(spec.headers && {
        headers: Object.fromEntries(
          Object.entries(spec.headers).map(([name, description]) => [
            name,
            { description, schema: { type: "string" } },
          ]),
        ),
      }),
    };
  };

  const error = (description: string) =>
    response({ description, schema: ApiErrorBodySchema });

  const paths: Record<string, Record<string, Json>> = {};
  for (const { prefix, routes } of groups) {
    for (const route of routes) {
      const path = `${prefix}${route.path}`.replace(/:(\w+)/g, "{$1}");
      const hasInput = Boolean(
        route.params ?? route.query ?? route.body ?? route.headers,
      );

      // Statuses every route can produce because of the shared middleware
      const responses: Record<string, Json> = {};
      for (const [status, spec] of Object.entries(route.responses)) {
        responses[status] = response(spec);
      }
      if (hasInput)
        responses["400"] ??= error("Invalid input (code: validation_failed)");
      if (route.auth) {
        responses["401"] ??= error(
          "Missing, invalid or expired access token (code: unauthorized | token_expired)",
        );
      }
      responses["500"] ??= error("Unexpected error (code: internal_error)");

      paths[path] ??= {};
      paths[path][route.method] = {
        operationId: route.operationId,
        tags: route.tags,
        summary: route.summary,
        ...(route.description && { description: route.description }),
        ...((route.auth || route.security) && {
          security: route.security ?? [{ bearerAuth: [] }],
        }),
        parameters: [
          ...parameters(route.params, "path"),
          ...parameters(route.query, "query"),
          ...parameters(route.headers, "header"),
        ],
        ...(route.body && {
          requestBody: {
            required: true,
            content: {
              "application/json": { schema: toSchema(route.body, "input") },
            },
          },
        }),
        responses: sortKeys(responses),
      };
    }
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "FDE Store API",
      version: "1.0.0",
      description:
        "REST API for the FDE Store. Generated from the route definitions in src/modules; do not edit by hand. Every error response uses the ApiError body, and every response carries an X-Request-Id header.",
    },
    servers: [{ url: "/", description: "This server" }],
    tags: [
      { name: "Products", description: "The public catalog" },
      { name: "Auth", description: "Sign in, token refresh and sign out" },
      { name: "Orders", description: "The signed-in user's orders" },
      {
        name: "Health",
        description: "Probes for load balancers and orchestrators",
      },
    ],
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
        refreshCookie: {
          type: "apiKey",
          in: "cookie",
          name: "fde_refresh",
          description:
            "httpOnly cookie set by login, rotated by refresh, cleared by logout.",
        },
      },
      schemas: sortKeys(components),
    },
    paths,
  };
}

function rewriteRefs<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value).replaceAll('"#/$defs/', '"#/components/schemas/'),
  ) as T;
}

const headerCase = (name: string) =>
  name.replace(
    /(^|-)([a-z])/g,
    (_, dash: string, letter: string) => dash + letter.toUpperCase(),
  );

function sortKeys<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record).sort(([a], [b]) => a.localeCompare(b)),
  );
}
