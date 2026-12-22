import { afterAll, beforeAll, expect, test } from "bun:test";
import { startTestApp, type TestApp } from "./test-app.ts";

let app: TestApp;
beforeAll(async () => {
  app = await startTestApp();
});
afterAll(() => app.close());

test("an item is created, read, changed and deleted", async () => {
  const made = await app.api("POST /api/items", { body: { name: "Milk", note: "2 l" } });
  expect(made).toMatchObject({ name: "Milk", note: "2 l", done: false });
  const params = { id: made.id };
  expect(await app.api("GET /api/items/:id", { params })).toEqual(made);

  // Only what is sent changes; null clears.
  expect(await app.api("PATCH /api/items/:id", { params, body: { done: true } })).toEqual({ ...made, done: true });
  expect(await app.api("PATCH /api/items/:id", { params, body: { note: null } })).toEqual({ ...made, done: true, note: null });

  expect(await app.api("DELETE /api/items/:id", { params })).toBeUndefined();
  for (const route of ["GET /api/items/:id", "DELETE /api/items/:id"] as const) {
    await expect(app.api(route, { params })).rejects.toMatchObject({ status: 404, code: "not_found" });
  }
});

test("the list comes in pages, newest first, each item once", async () => {
  const names = ["a", "b", "c", "d", "e"];
  for (const name of names) await app.api("POST /api/items", { body: { name } });
  const seen: string[] = [];
  let after: string | undefined;
  do {
    const page = await app.api("GET /api/items", { query: { limit: 2, ...(after === undefined ? {} : { after }) } });
    expect(page.items.length).toBeLessThanOrEqual(2);
    seen.push(...page.items.map((item) => item.name));
    after = page.next ?? undefined;
  } while (after !== undefined);
  expect(seen).toEqual(names.toReversed());
});

test("input that does not fit is refused by field, and is only ever data", async () => {
  const bad = { body: { name: "", price: 1 } } as unknown as { body: { name: string } };
  await expect(app.api("POST /api/items", bad)).rejects.toMatchObject({
    status: 400,
    code: "invalid_input",
    fields: [
      { field: "body.price", message: "is not a known field" },
      { field: "body.name", message: "must not be empty" },
    ],
  });
  const name = "'); drop table items; --";
  expect((await app.api("POST /api/items", { body: { name } })).name).toBe(name);
  expect((await app.api("GET /api/items")).items[0]?.name).toBe(name);
});
