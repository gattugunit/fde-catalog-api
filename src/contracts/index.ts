// API contracts: one Zod schema per request and response. They validate input
// at runtime, give handlers their TypeScript types, and generate the OpenAPI
// document, so code, types and docs come from one source.
//
// These mirror src/api/contracts in the fde-catalog-spa frontend. Change both
// together (or publish them as a shared package once there are more clients).
export * from "./auth.js";
export * from "./error.js";
export * from "./health.js";
export * from "./order.js";
export * from "./product.js";
