import { describe, expect, test } from "bun:test";
import { createClient } from "./client.ts";
import { DatabaseUnavailable } from "./db-errors.ts";
import { createHandler, endpoints, HttpError } from "./endpoint.ts";
import { OutboundError } from "./http.ts";
import { type AnySchema, type Issue, s } from "./schema.ts";

const endpoint = endpoints<{ user: string }>();
const fail = (error: () => unknown) =>
  endpoint({}, async () => {
    throw error();
  });
// Like the client's own, which db.test.ts reads: these tests also run in an app without the client.
const postgresError = (state: string) =>
  Object.assign(new Error("duplicate key"), { name: "PostgresError", severity: "ERROR", code: state, detail: "Key (email)=(a@example.com) already exists." });

const routes = {
  "GET /things/:id": endpoint(
    { params: { id: s.int() }, query: { big: s.optional(s.boolean()) }, output: s.object({ id: s.int(), big: s.boolean(), user: s.string(), at: s.dateTime() }) },
    async ({ params, query, user }) => ({ id: params.id, big: query.big ?? false, user, at: new Date(0), password_hash: "secret" }),
  ),
  "POST /things": endpoint(
    { body: { name: s.string({ min: 1, max: 5 }), tags: s.optional(s.array(s.oneOf("a", "b"), { max: 2 })) }, output: s.string(), status: 201, maxBytes: 100 },
    async ({ body }) => body.name,
  ),
  "DELETE /things/:id": endpoint({ params: { id: s.int() } }, async () => {}),
  "GET /things/latest": endpoint({ query: { tags: s.array(s.string(), { max: 2 }) }, output: s.array(s.string()) }, async ({ query }) => query.tags),
  "POST /gone": fail(() => new DatabaseUnavailable("cut", { outcomeUnknown: true })),
  "PUT /gone": fail(() => new DatabaseUnavailable("refused")),
  "GET /wrong": endpoint({ output: s.object({ id: s.uuid() }) }, async () => ({ id: "7" })),
  "GET /crash": fail(() => new Error("password=hunter2")),
  "GET /taken": fail(() => postgresError("23505")),
  "GET /syntax": fail(() => postgresError("42601")),
  "GET /gone": fail(() => new DatabaseUnavailable("10.0.0.7 refused", { cause: new Error("the reason below") })),
  "GET /partner": fail(() => new OutboundError("timeout", "api.example.com gave no answer")),
};

const logged: Record<string, unknown>[] = [];
const handler = createHandler(
  routes,
  (request) => {
    if (request.headers.get("x-user") === "nobody") throw new HttpError(401, "unauthenticated");
    return { user: request.headers.get("x-user") ?? "ann" };
  },
  (entry) => logged.push(entry),
);
const send = (path: string, init?: RequestInit) => handler(new Request(`http://app.test${path}`, init));
const post = (body: string, headers: Record<string, string> = {}) =>
  send("/things", { method: "POST", body, headers: { "content-type": "application/json", ...headers } });
const api = createClient<typeof routes>("http://app.test", (url, init) => handler(new Request(url, init)));

test("only the fields of `output` leave the server", async () => {
  const thing = await api("GET /things/:id", { params: { id: 7 }, query: { big: true } });
  expect(thing).toEqual({ id: 7, big: true, user: "ann", at: "1970-01-01T00:00:00.000Z" });
  // @ts-expect-error: the client's types come from the server's `output`.
  void thing.password_hash;
  // @ts-expect-error: and a path parameter cannot be forgotten.
  await expect(api("GET /things/:id", {})).rejects.toThrow("`id` cannot be");
});

test("every answer carries the security headers and a request id", async () => {
  for (const path of ["/things/7", "/nope", "/crash", "/healthz"]) {
    const { headers } = await send(path);
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(headers.get("cache-control")).toBe("no-store");
    expect(headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  }
});

describe("refused", () => {
  test.each([
    ["not JSON", () => post("{"), 400, "invalid_json"],
    ["not UTF-8", () => send("/things", { method: "POST", body: new Uint8Array([34, 255, 34]), headers: { "content-type": "application/json" } }), 400, "invalid_json"],
    ["no object", () => post("[]"), 400, "invalid_input"],
    ["a form", () => post("name=a", { "content-type": "application/x-www-form-urlencoded" }), 415, "unsupported_media_type"],
    ["too large", () => post(JSON.stringify({ name: "a".repeat(200) })), 413, "too_large"],
    ["another site", () => post('{"name":"a"}', { "sec-fetch-site": "cross-site" }), 403, "cross_site"],
    ["another site without a body", () => send("/things/7", { method: "DELETE", headers: { "sec-fetch-site": "same-site" } }), 403, "cross_site"],
    ["an id that is none", () => send("/things/x"), 404, "not_found"],
    ["a path that is none", () => send("/things/%ff"), 404, "not_found"],
    ["an unknown query", () => send("/things/7?admin=1"), 400, "invalid_input"],
    ["nobody, before the input is read", () => post("{", { "x-user": "nobody" }), 401, "unauthenticated"],
  ])("%s", async (_name, request, status, error) => {
    const response = await request();
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error });
  });

  test("a body that grows past the limit without a length", async () => {
    const body = new ReadableStream({
      pull(controller) {
        controller.enqueue(new Uint8Array(60).fill(32));
      },
    });
    const request = new Request("http://app.test/things", { method: "POST", body, headers: { "content-type": "application/json" } });
    expect((await handler(request)).status).toBe(413);
  });

  test("a wrong method, with the ones that work", async () => {
    const response = await send("/things/7", { method: "PUT" });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, HEAD, DELETE");
  });

  test("each wrong field by name", async () => {
    const wrong = await post('{"name":"abcdef","tags":["a","c"],"x":1}');
    expect((await wrong.json()) as unknown).toEqual({
      error: "invalid_input",
      fields: [
        { field: "body.x", message: "is not a known field" },
        { field: "body.name", message: "must have at most 5 characters" },
        { field: "body.tags[1]", message: "must be one of a, b" },
      ],
    });
    expect((await post('{"name":"a\\u0000"}')).status).toBe(400);
    expect((await post('{"name":"a","__proto__":{"x":1}}')).status).toBe(400);
  });
});

test.each([
  ["/crash", 500, "internal"],
  ["/wrong", 500, "internal"],
  ["/syntax", 500, "internal"],
  ["/taken", 409, "conflict"],
  ["/gone", 503, "unavailable"],
  ["/partner", 502, "upstream_failed"],
])("%s answers %i and tells nothing about the inside", async (path, status, error) => {
  logged.length = 0;
  const response = await send(path);
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error });
  const log = JSON.stringify(logged);
  // The log has the reason under the id of the answer, but no values of a row.
  if (status >= 500) expect(log).toContain(response.headers.get("x-request-id") ?? "(missing)");
  expect(log).not.toContain("a@example.com");
});

test("only a read says try again; a write says when nobody knows whether it happened", async () => {
  const gone = async (method: string) => {
    const response = await send("/gone", { method });
    return [response.status, ((await response.json()) as { error: string }).error, response.headers.get("retry-after")];
  };
  expect(await gone("GET")).toEqual([503, "unavailable", "2"]);
  expect(await gone("PUT")).toEqual([503, "unavailable", null]);
  expect(await gone("POST")).toEqual([503, "outcome_unknown", null]);
});

test("the log holds the cause below an error", async () => {
  logged.length = 0;
  await send("/gone");
  expect(JSON.stringify(logged)).toContain("the reason below");
});

test("a fixed path wins over a parameter, and a query may hold a list", async () => {
  expect(await api("GET /things/latest", { query: { tags: ["a", "b,c"] } })).toEqual(["a", "b,c"]);
  expect((await send("/things/latest?tags=a&tags=b&tags=c")).status).toBe(400);
  expect((await send("/things/7?big=true&big=false")).status).toBe(400);
});

test("a request without a usable address is refused", async () => {
  for (const url of ["", "/things/7", "http://"]) {
    const response = await handler({ url, method: "GET", headers: new Headers() } as Request);
    expect([response.status, await response.json()]).toEqual([400, { error: "bad_request" }]);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  }
});

test("the client sends no parameter that would change the path", async () => {
  for (const id of ["..", ".", "", undefined]) {
    const params = { id } as unknown as { id: number };
    await expect(api("DELETE /things/:id", { params })).rejects.toThrow("DELETE /things/:id: `id`");
  }
});

test("a time that does not exist is refused, a pattern has no memory", () => {
  const read = (schema: AnySchema, value: unknown) => {
    const issues: Issue[] = [];
    schema.read(value, "input", "x", issues);
    return issues.length === 0;
  };
  for (const time of ["2026-02-31T00:00:00Z", "2026-13-01T00:00:00Z", "2026-01-01T00:00:00+99:99", "0000-01-01T00:00:00Z"]) expect(read(s.dateTime(), time)).toBe(false);
  for (const time of ["2028-02-29T23:59:59Z", "2026-01-01T00:00:00.123456+14:00"]) expect(read(s.dateTime(), time)).toBe(true);
  const global = s.string({ pattern: /^a$/g });
  expect([1, 2, 3].map(() => read(global, "a"))).toEqual([true, true, true]);
});

test("a path parameter without a schema stops the start", () => {
  expect(() => createHandler({ "GET /a/:id": endpoint({}, async () => {}) }, () => ({ user: "" }))).toThrow("GET /a/:id");
});

test("nothing of the server is in the browser's bundle", async () => {
  const built = await Bun.build({
    entrypoints: ["./page.ts"],
    root: import.meta.dir,
    target: "browser",
    files: {
      "./page.ts": `import type { Api } from "${import.meta.dir}/../routes.ts";
import { createClient } from "${import.meta.dir}/client.ts";
        createClient<Api>()("GET /api/items").then(console.log);`,
    },
  });
  const code = (await built.outputs[0]?.text()) ?? "";
  expect(code).toContain("GET /api/items");
  expect(code).not.toMatch(/select|insert into|Bun\./i);
  expect(code.length).toBeLessThan(4_000);
});
