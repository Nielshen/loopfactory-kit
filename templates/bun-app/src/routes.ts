/** Every endpoint of the app. The client takes its types from here. */
import { endpoint } from "./context.ts";
import { items } from "./items.ts";
import { s } from "./kit/schema.ts";

export const routes = {
  "GET /": endpoint({ output: s.object({ status: s.string(), service: s.string() }) }, async () => ({
    status: "ok",
    service: "bun-app",
  })),
  ...items,
};

export type Api = typeof routes;
