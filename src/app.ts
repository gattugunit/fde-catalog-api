// The composition root: builds every object the app needs and wires the
// middleware pipeline. It never calls listen(), so tests can drive the app
// in-process with Supertest, each test with fresh in-memory data.
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import type { Logger } from "pino";
import swaggerUi from "swagger-ui-express";
import type { Env } from "./config/env.js";
import { buildOpenApiDocument, type RouteGroup } from "./docs/openapi.js";
import { mountRoutes } from "./lib/route.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import { requestLogger } from "./middleware/requestLogger.js";
import { authRoutes } from "./modules/auth/auth.routes.js";
import { AuthService } from "./modules/auth/auth.service.js";
import { SessionsRepository } from "./modules/auth/sessions.repository.js";
import { createAccessTokenService } from "./modules/auth/tokens.js";
import { UsersRepository } from "./modules/auth/users.repository.js";
import {
  healthRoutes,
  type Lifecycle,
} from "./modules/health/health.routes.js";
import {
  IdempotencyStore,
  OrdersRepository,
} from "./modules/orders/orders.repository.js";
import { orderRoutes } from "./modules/orders/orders.routes.js";
import { OrdersService } from "./modules/orders/orders.service.js";
import { ProductsRepository } from "./modules/products/products.repository.js";
import { productRoutes } from "./modules/products/products.routes.js";
import { ProductsService } from "./modules/products/products.service.js";

/** URL prefix of version 1. A breaking change would ship as /v2 alongside. */
export const API_V1 = "/v1";

export interface AppOptions {
  env: Env;
  logger: Logger;
  lifecycle?: Lifecycle;
}

export async function createApp({
  env,
  logger,
  lifecycle = { shuttingDown: false },
}: AppOptions): Promise<{
  app: Express;
  openApi: ReturnType<typeof buildOpenApiDocument>;
}> {
  // ---- Data → services (dependency injection by hand) ----
  const productsRepository = new ProductsRepository();
  const tokens = createAccessTokenService(
    env.JWT_SECRET,
    env.ACCESS_TOKEN_TTL_SECONDS,
  );
  const auth = await AuthService.create(
    await UsersRepository.withDemoUser(),
    new SessionsRepository(env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000),
    tokens,
  );
  const products = new ProductsService(productsRepository);
  const orders = new OrdersService(
    new OrdersRepository(),
    productsRepository,
    new IdempotencyStore(),
  );

  // ---- Routes ----
  const groups: RouteGroup[] = [
    { prefix: "", routes: healthRoutes(lifecycle) },
    {
      prefix: API_V1,
      routes: [
        ...productRoutes(products),
        ...authRoutes(auth, env, API_V1),
        ...orderRoutes(orders),
      ],
    },
  ];
  const openApi = buildOpenApiDocument(groups);
  const mountOptions = {
    authenticate: async (req: express.Request) => {
      const header = req.get("authorization");
      return tokens.verify(
        header?.startsWith("Bearer ") ? header.slice(7) : "",
      );
    },
    // Dev and test only: costs a schema check per response
    checkResponses: env.NODE_ENV !== "production",
  };

  // ---- Middleware pipeline: runs top to bottom for every request ----
  const app = express();
  app.set("trust proxy", env.TRUST_PROXY); // real client IP behind a load balancer
  app.set("query parser", "simple"); // ?a[b]=1 stays a string: no nested objects

  app.use(requestLogger(logger)); // 1. request ID + access log
  app.use(helmet()); // 2. security headers (CSP, HSTS, nosniff, …)
  app.use(
    cors({
      // 3. which browser origins may call us, with cookies
      origin: env.CORS_ORIGINS,
      credentials: true,
      exposedHeaders: [
        "X-Request-Id",
        "X-Total-Count",
        "Link",
        "Location",
        "Retry-After",
      ],
      maxAge: 600, // cache preflight responses for 10 minutes
    }),
  );
  app.use(express.json({ limit: "100kb" })); // 4. parse JSON bodies, capped
  app.use(cookieParser()); // 5. req.cookies (for the refresh token)
  app.use(
    express.static(new URL("../public", import.meta.url).pathname, {
      maxAge: "1h",
    }),
  );

  app.use(mountRoutes(express.Router(), groups[0]!.routes, mountOptions));
  app.use(
    API_V1,
    mountRoutes(express.Router(), groups[1]!.routes, mountOptions),
  );

  app.get("/openapi.json", (_req, res) => {
    res.json(openApi);
  });
  app.use(
    "/docs",
    swaggerUi.serve,
    swaggerUi.setup(openApi, { customSiteTitle: "FDE Store API" }),
  );

  app.use(notFoundHandler); // nothing matched
  app.use(errorHandler); // last: turns every error into the ApiError shape
  return { app, openApi };
}
