# FDE Store API

REST API for the [FDE Store catalog frontend](https://github.com/gattugunit/fde-catalog-spa),
built with Node.js, TypeScript and Express 5. It implements the contract the
frontend already uses (`docs/api/openapi.json` there), so the frontend switches
from its mock API to this one with one environment variable.

- **Interactive docs:** `http://localhost:4000/docs` (Swagger UI)
- **OpenAPI 3.1:** `http://localhost:4000/openapi.json`, committed as [`docs/openapi.json`](docs/openapi.json)
- **Request collection:** [`bruno/`](bruno) (open the folder in [Bruno](https://www.usebruno.com/))
- **Demo account:** `mohit@fde.dev` / `fde-demo-2026`

## Quick start

```bash
nvm use            # Node 22+ (see .nvmrc)
npm install
cp .env.example .env
npm run dev        # http://localhost:4000, restarts on save
```

| Script                    | What it does                                                  |
| ------------------------- | ------------------------------------------------------------- |
| `npm run dev`             | `tsx watch`: runs the TypeScript directly, restarts on change |
| `npm run build`           | `tsc` compiles `src/` to `dist/`                              |
| `npm start`               | Runs the compiled build (what production runs)                |
| `npm test`                | Vitest + Supertest, in-process, no port needed                |
| `npm run test:coverage`   | The same with coverage (fails under 90% lines)                |
| `npm run lint` / `format` | ESLint / Prettier                                             |
| `npm run typecheck`       | `tsc --noEmit` over src, tests and scripts                    |
| `npm run openapi`         | Regenerates `docs/openapi.json` from the route definitions    |
| `npm run demo:event-loop` | Shows the event loop blocking, and two ways to avoid it       |

Debugging: press F5 in VS Code ([`.vscode/launch.json`](.vscode/launch.json)) to
run the server or the current test file with breakpoints in the `.ts` source.

## Endpoints

| Method | Path               | Auth   | Notes                                                                       |
| ------ | ------------------ | ------ | --------------------------------------------------------------------------- |
| GET    | `/v1/products`     | none   | Filter `category`, `q`; sort `sort`, `dir`; optional `page`; CSV            |
| GET    | `/v1/products/:id` | none   | 404 `not_found`                                                             |
| POST   | `/v1/auth/login`   | none   | Access token in body, refresh token in httpOnly cookie; rate-limited        |
| POST   | `/v1/auth/refresh` | cookie | Rotates the refresh token; a reused token revokes the session               |
| POST   | `/v1/auth/logout`  | cookie | 204; revokes the session and clears the cookie                              |
| GET    | `/v1/orders`       | bearer | `page`, `pageSize`, `q`, `sort`, `dir` → `{ items, page, pageSize, total }` |
| POST   | `/v1/orders`       | bearer | Requires `Idempotency-Key` (UUID); prices re-checked on the server          |
| GET    | `/v1/orders/:id`   | bearer | Another user's order is a 404                                               |
| PATCH  | `/v1/orders/:id`   | bearer | `{ "status": "cancelled" }`; idempotent; 409 once shipped                   |
| GET    | `/health/live`     | none   | Liveness probe                                                              |
| GET    | `/health/ready`    | none   | Readiness probe: 503 while shutting down                                    |

Every error has the same body, and its `requestId` matches the `X-Request-Id`
header and the log line for that request:

```json
{ "message": "Invalid query parameters", "code": "validation_failed", "issues": { … }, "requestId": "…" }
```

## Architecture

```
src/
  server.ts           process: config, listen, graceful shutdown, crash handlers
  app.ts              composition root: builds objects, middleware pipeline
  config/env.ts       validated environment (Zod); the only reader of process.env
  contracts/          Zod schemas for every request/response (mirrors the frontend)
  lib/route.ts        defineRoute: one object → Express route + validation + docs
  middleware/         request logging (pino-http, request IDs), errors, 404
  modules/<feature>/
    *.routes.ts       HTTP layer: parse input, call the service, shape the reply
    *.service.ts      business rules: no Express, no HTTP status juggling
    *.repository.ts   data access: in memory today, a database later
  docs/openapi.ts     OpenAPI 3.1 built from the route definitions
```

**Layers.** A request flows routes → service → repository, never backwards.
Services throw `AppError`s (status + code + message), and one error middleware
turns every error into the same JSON shape. Replacing the in-memory
repositories with a database touches only the repositories and `app.ts`.

**The middleware pipeline** in `app.ts` runs in order: request ID and logging →
Helmet security headers → CORS → JSON body parser (100 kB cap) → cookies →
static files → routes → 404 → error handler.

**One definition per route.** Each endpoint is a `defineRoute({ … })` object
holding its method, path, Zod schemas for params, query, headers and body, its
documented responses, and the handler. From it, `mountRoutes` registers the
Express route with auth and validation in front, and `buildOpenApiDocument`
writes the docs. In development and tests, every response is also checked
against its documented schema, so the docs can't drift from the code. A test
fails if `docs/openapi.json` is out of date.

**Express 5** forwards rejected promises from async handlers to the error
middleware, so there is no `try/catch` or `asyncHandler` wrapper anywhere.

## Design decisions

- **Versioning:** URL prefix `/v1`. A breaking change ships as `/v2` alongside it.
- **Pagination:** page-based, with `X-Total-Count` and an RFC 8288 `Link` header
  (`first`, `prev`, `next`, `last`), so clients follow links rather than
  building URLs. `GET /v1/products` stays a plain array, so existing clients keep working.
- **Content negotiation:** `GET /v1/products` returns JSON or, for `Accept: text/csv`, a
  streamed CSV (`406` otherwise). Cells that look like formulas are escaped.
- **Idempotency:** `POST /orders` needs an `Idempotency-Key`. The same key and
  body return the original order (`Idempotent-Replayed: true`); the same key
  with a different body is a 409. `PATCH` to cancelled is idempotent too.
- **Never trust the client:** order prices, totals, titles and stock are
  re-checked against the catalog; orders are always scoped to the signed-in user.
- **Caching:** the catalog is `public, max-age=60` with ETags (304 on revalidation);
  orders and auth responses are `private, no-store` / `no-store`.
- **Auth:** access tokens are 15-minute HS256 JWTs (`jose`), verified without a
  database. Refresh tokens are random 256-bit strings, stored only as SHA-256
  hashes, rotated on every use, with reuse detection. Passwords use
  `crypto.scrypt` (async, on libuv's thread pool) and constant-time comparison;
  unknown emails take as long as wrong passwords.
- **Security:** Helmet headers, a CORS allow-list with credentials, a body size limit,
  a login rate limit (429 + `Retry-After`), secrets redacted from logs, and
  generic 500 messages (details only in the logs).
- **Operations:** structured JSON logs (pino) with request IDs, liveness and readiness probes,
  and graceful shutdown on SIGTERM: readiness fails, new connections stop,
  in-flight requests finish, and a timeout forces the exit.

## Configuration

All variables are validated at startup (`src/config/env.ts`); see
[`.env.example`](.env.example) for every one. The important ones in production:

| Variable          | Example                                                  |
| ----------------- | -------------------------------------------------------- |
| `JWT_SECRET`      | 48 random bytes, base64url                               |
| `CORS_ORIGINS`    | `https://fde-catalog-spa.vercel.app`                     |
| `COOKIE_SECURE`   | `true`                                                   |
| `COOKIE_SAMESITE` | `none` if the frontend is on another site, else `strict` |
| `TRUST_PROXY`     | `1` behind one load balancer                             |

## Connecting the frontend

In `fde-catalog-spa/.env.local`:

```bash
NEXT_PUBLIC_API_BASE_URL=http://localhost:4000/v1
API_BASE_URL=http://localhost:4000/v1
```

Then run both (`npm run dev` in each) and use the app at `http://localhost:3000`.

## Testing

- **Vitest + Supertest** (`test/`): every route, success and failure paths,
  each test with a fresh app and fresh in-memory data. Contract schemas
  validate the responses.
- **Bruno** (`bruno/`): a runnable collection. CI builds the app, starts it,
  and runs every request with `bru run`.
- **CI** (`.github/workflows/ci.yml`): lint, format, types, tests with coverage,
  then the build and the Bruno run.
