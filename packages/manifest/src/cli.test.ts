import { expect, test } from "bun:test";
import { runCli } from "./cli.ts";

async function run(args: string[], files: Record<string, string>) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, {
    readFile: async (path) => files[path],
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });
  return { code, out, err };
}

test("a valid app.toml exits 0", async () => {
  expect(await run(["check", "apps/shop"], { "apps/shop/app.toml": "schema = 1\n" })).toEqual({
    code: 0,
    out: ["apps/shop/app.toml: ok"],
    err: [],
  });
});

test("the directory defaults to the current one", async () => {
  expect((await run(["check"], { "app.toml": "schema = 1\n" })).code).toBe(0);
});

test("warnings print but do not fail", async () => {
  const r = await run(["check"], { "app.toml": 'schema = 1\n[[service]]\nname = "x"\nruntime = "bun"\n' });
  expect(r.code).toBe(0);
  expect(r.err).toEqual([expect.stringMatching(/^app\.toml: warning: service\[0\]\.runtime: runtime "bun" is an exception/)]);
});

test("errors exit 1 with field paths and positions", async () => {
  const bad = await run(["check", "."], { "app.toml": 'schema = 1\n[network]\noutbound = ["*.*.example.com"]\n' });
  expect(bad.code).toBe(1);
  expect(bad.err).toEqual([
    expect.stringMatching(/^app\.toml: error: network\.outbound\[0\]: a wildcard matches one level only/),
    "app.toml: 1 error",
  ]);
  const syntax = await run(["check"], { "app.toml": "schema = 1\n[network\n" });
  expect(syntax.code).toBe(1);
  expect(syntax.err[0]).toMatch(/^app\.toml: 2:\d+: error: /);
});

test("a missing file exits 1, bad usage exits 2", async () => {
  expect(await run(["check", "nowhere"], {})).toMatchObject({ code: 1, err: ["nowhere/app.toml: not found"] });
  expect((await run([], {})).code).toBe(2);
  expect((await run(["lint"], {})).code).toBe(2);
  expect((await run(["check", "a", "b"], {})).code).toBe(2);
});
