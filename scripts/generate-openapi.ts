// Writes docs/openapi.json from the route definitions (npm run openapi).
// Commit the result: reviewers see API changes in the diff, and frontend
// teams can generate clients from it. test/openapi.test.ts fails if it's stale.
import { writeFile } from "node:fs/promises";
import { pino } from "pino";
import { createApp } from "../src/app.js";
import { testEnv } from "../src/config/env.js";

const { openApi } = await createApp({
  env: testEnv(),
  logger: pino({ level: "silent" }),
});
const target = new URL("../docs/openapi.json", import.meta.url);
await writeFile(target, `${JSON.stringify(openApi, null, 2)}\n`);
console.log(`Wrote ${target.pathname}`);
