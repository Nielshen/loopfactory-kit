import { expect, test } from "bun:test";
import { runCli } from "./cli.ts";

async function run(args: string[], files: Record<string, string>) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, {
    readFile: async (path) => files[path],
    writeFile: async (path, content) => void (files[path] = content),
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

const SERVICE = { "app.toml": 'schema = 1\n[network]\npublic = ["shop.example.com"]\n[capabilities]\npostgres = true\n' };
const NAMED = ["standalone", "--name", "shop", "--image", "registry.example.com/shop:1"];
const ROUTED = [...NAMED, "--gateway", "edge/public"];

test("--help prints to stdout and exits 0", async () => {
  expect(await run(["--help"], {})).toMatchObject({ code: 0, err: [], out: [expect.stringContaining("lf-manifest standalone")] });
  expect((await run(["check", "-h"], {})).code).toBe(0);
  const help = await run(["standalone", "--help"], {});
  expect(help).toMatchObject({ code: 0, err: [] });
  for (const flag of ["--name", "--image", "--gateway", "--allow-egress", "--out"]) expect(help.out[0]).toContain(flag);
});

test("standalone prints the YAML to stdout, and the notes and Secrets to stderr", async () => {
  const r = await run(ROUTED, { ...SERVICE });
  expect(r.code).toBe(0);
  expect(r.out).toHaveLength(1);
  expect(r.out[0]!.split("\n---\n").map((text) => (Bun.YAML.parse(text) as { kind: string }).kind)).toEqual([
    "NetworkPolicy",
    "Service",
    "Deployment",
    "HTTPRoute",
  ]);
  expect(r.err).toEqual([expect.stringMatching(/^note: image: .* names no digest/), "needs Secret shop-postgres: url"]);
});

test("standalone --out writes the files, and overwrites them only with --force", async () => {
  const files: Record<string, string> = { ...SERVICE };
  expect((await run([...ROUTED, "--out", "leave"], files)).out).toEqual(["leave/app.yaml: written", "leave/NOTES.md: written"]);
  files["leave/app.yaml"] = "edited";
  const again = await run([...ROUTED, "--out", "leave"], files);
  expect(again).toMatchObject({ code: 1, out: [] });
  expect(again.err.at(-1)).toBe("leave/app.yaml: exists already; --force overwrites it");
  expect(files["leave/app.yaml"]).toBe("edited");
  expect((await run([...ROUTED, "--out", "leave", "--force"], files)).code).toBe(0);
  expect(files["leave/app.yaml"]).toContain("kind: Deployment");
});

test("standalone names every missing option at once", async () => {
  const r = await run(["standalone"], { ...SERVICE });
  expect(r).toMatchObject({ code: 2, out: [] });
  expect(r.err).toEqual([
    "error: missing --name <app>",
    "error: missing --image <image>",
    expect.stringMatching(/^error: missing --gateway .* or --ingress-class/),
    "lf-manifest standalone --help lists the options",
  ]);
  expect((await run(NAMED, { "app.toml": "schema = 1\n" })).code).toBe(0);
});

test("standalone refuses wrong options by the name a person typed", async () => {
  for (const [args, message] of [
    [["--name", "Shop"], 'invalid --name "Shop"'],
    [["--namespace", "a.b"], 'invalid --namespace "a.b"'],
    [["--image", "https://x/y"], "invalid --image"],
    [["--port", "80a"], 'invalid --port "80a"'],
    [["--port", "70000"], "invalid --port 70000"],
    [["--gateway", "a/b/c"], 'invalid --gateway "a/b/c"'],
    [["--ingress-class", "nginx"], "invalid --ingress-class: gateway is given too"],
    [["--allow-egress", "db.example.com:5432"], "invalid --allow-egress"],
    [["--allow-egress", "203.0.113.7/33:5432"], "invalid --allow-egress"],
    [["--env", "DATABASE_URL=x"], "invalid --env DATABASE_URL: the renderer sets it already"],
    [["--nope"], "Unknown option '--nope'"],
    [["a", "b"], "one directory at most"],
  ] as const) {
    const r = await run([...ROUTED, ...args], { ...SERVICE, "a/app.toml": SERVICE["app.toml"] });
    expect([r.code, r.err[0]]).toEqual([2, expect.stringContaining(message)]);
  }
});

test("a value that may be a secret is never echoed", async () => {
  for (const args of [
    ["--env", "hunter2"],
    ["--env", "=hunter2"],
    ["--nats-url", "nats://app:hunter2@nats"],
    ["--nats-url", "nats://nats?token=hunter2"],
    ["--image", "bot:hunter2@registry.example.com/shop"],
  ]) {
    const r = await run([...ROUTED, ...args], { ...SERVICE });
    expect(r.code).toBe(2);
    expect(r.err.join()).not.toContain("hunter2");
  }
});

test("options without an effect are named, not swallowed", async () => {
  const site = await run([...ROUTED, "--env", "A=b"], { "app.toml": 'schema = 1\nkind = "static"\n' });
  expect(site.code).toBe(0);
  expect(site.err[0]).toBe("note: no effect for a static site: --image, --gateway, --env");
  const component = await run(ROUTED, { ...SERVICE, ".wash/config.yaml": "" });
  expect(component.err[0]).toBe("note: no effect for a WebAssembly component: --image");
  expect(component.out[0]).not.toContain("kind: Deployment");
  expect((await run(ROUTED, { ...SERVICE })).err.join()).not.toContain("no effect");
});

test("standalone reports a missing and an invalid app.toml, and a folder it cannot write", async () => {
  expect(await run(["standalone", "nowhere", "--name", "x"], {})).toMatchObject({ code: 1, err: ["nowhere/app.toml: not found"] });
  expect((await run(ROUTED, { "app.toml": "schema = 2\n" })).code).toBe(1);
  const err: string[] = [];
  const code = await runCli([...ROUTED, "--out", "o"], {
    readFile: async (path) => (path === "app.toml" ? SERVICE["app.toml"] : undefined),
    writeFile: () => Promise.reject(new Error("read-only file system")),
    out: () => {},
    err: (line) => err.push(line),
  });
  expect([code, err.at(-1)]).toEqual([1, "o/app.yaml: cannot be written: read-only file system"]);
});
