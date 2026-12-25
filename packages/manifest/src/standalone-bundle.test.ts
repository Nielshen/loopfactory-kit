import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { HASHED_NAME, WORD_NAME } from "./caddyfile.ts";
import { runCli } from "./cli.ts";
import { shapeErrors } from "./kube-shape.ts";
import { standaloneBundle } from "./standalone-bundle.ts";
import type { KubeObject } from "./types.ts";

// The golden bundles: what the command writes for each template, and for an
// app.toml that uses every field. After a change on purpose:
//   GOLDEN=write bun test packages/manifest
const ROOT = new URL("../../../", import.meta.url).pathname;
const GOLDEN = `${ROOT}packages/manifest/golden`;
const DIGEST = `sha256:${"0123456789abcdef".repeat(4)}`;
const GATEWAY = ["--gateway", "edge/public:https", "--ingress-namespace", "edge"];

const service = (name: string, ...more: string[]) => ["--name", name, "--image", `registry.example.com/${name}@${DIGEST}`, ...GATEWAY, ...more];
const APPS: Readonly<Record<string, { dir: string; args: string[] }>> = {
  "bun-app": { dir: "templates/bun-app", args: service("hello") },
  "landing-page": { dir: "templates/landing-page", args: service("site") },
  portal: { dir: "templates/portal", args: service("console", "--health-port", "8081", "--env", "ORIGIN=https://portal.example.com") },
  "static-site": { dir: "templates/static-site", args: ["--name", "site"] },
  "wasm-app": { dir: "templates/wasm-app", args: ["--name", "notes", ...GATEWAY, "--nats-url", "nats://nats.nats:4222"] },
  full: {
    dir: "packages/manifest/golden/full",
    args: service(
      "shop",
      "--namespace=production",
      "--port=3000",
      "--pull-secret=registry",
      "--postgres-ca",
      "--open-outbound",
      "--allow-egress=203.0.113.7/32:5432",
      "--env=FILES_TENANT_QUOTA_BYTES=10737418240",
    ),
  },
};

/** The files the command writes for an app, by name. */
async function bundle(name: string): Promise<Record<string, string>> {
  const { dir, args } = APPS[name] ?? { dir: "", args: [] };
  const files: Record<string, string> = {};
  const err: string[] = [];
  const code = await runCli(["standalone", `${ROOT}${dir}`, ...args, "--out", "out"], {
    readFile: async (path) => ((await Bun.file(path).exists()) ? Bun.file(path).text() : undefined),
    writeFile: async (path, content) => void (files[path.slice("out/".length)] = content),
    out: () => {},
    err: (line) => err.push(line),
  });
  if (code !== 0) throw new Error(err.join("\n"));
  return files;
}

const objectsOf = (files: Record<string, string>) =>
  (files["app.yaml"] ?? "")
    .split("---\n")
    .filter(Boolean)
    .map((text) => Bun.YAML.parse(text) as KubeObject);

test("every template has a golden bundle", () => {
  const templates = readdirSync(`${ROOT}templates`, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  expect(Object.keys(APPS).filter((name) => name !== "full").sort()).toEqual(templates.map((entry) => entry.name).sort());
});

for (const name of Object.keys(APPS)) {
  describe(name, () => {
    test("the bundle is the golden one", async () => {
      for (const [file, content] of Object.entries(await bundle(name))) {
        const golden = Bun.file(`${GOLDEN}/${name}/${file}`);
        if (process.env["GOLDEN"] === "write") await Bun.write(golden, content);
        expect(content).toBe(await golden.text());
      }
    });

    test("the objects have the fields Kubernetes knows, and fit together", async () => {
      const objects = objectsOf(await bundle(name));
      expect(objects.flatMap(shapeErrors)).toEqual([]);
      expect(objects.flatMap((object) => misfits(object, objects))).toEqual([]);
    });

    test("no foreign host, address, API group or label: nothing of the platform or a shared instance", async () => {
      const files = await bundle(name);
      const { dir, args } = APPS[name]!;
      const given = `${await Bun.file(`${ROOT}${dir}/app.toml`).text()} ${args.join(" ")}`;
      const strings = objectsOf(files).flatMap(stringsOf);
      expect(strings.flatMap((text) => text.match(DOTTED) ?? []).filter((word) => !STANDARD.has(word) && !given.includes(word))).toEqual([]);
      for (const content of Object.values(files)) expect(content.toLowerCase()).not.toContain("loopfactory");
      expect(strings.filter((text) => /^lf[-_.]/i.test(text) && text !== "lf-manifest")).toEqual([]);
      expect(files["app.yaml"] ?? "").not.toContain("runtimeClassName");
    });
  });
}

/** Host names, IPv4 addresses, API groups and label domains. */
const DOTTED = /[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
const STANDARD = new Set([
  "app.kubernetes.io",
  "kubernetes.io",
  "networking.k8s.io",
  "gateway.networking.k8s.io",
  "metadata.name",
  "ca.crt",
  // The addresses "every public address" leaves out.
  "0.0.0.0",
  "10.0.0.0",
  "100.64.0.0",
  "127.0.0.0",
  "169.254.0.0",
  "172.16.0.0",
  "192.168.0.0",
]);

function stringsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, item]) => [...(Array.isArray(value) ? [] : [key]), ...stringsOf(item)]);
}

interface PodSpec {
  securityContext: Record<string, unknown>;
  containers: {
    ports: { name: string; containerPort: number }[];
    env?: { name: string; value?: string }[];
    readinessProbe: { httpGet: { port: string } };
    livenessProbe: { httpGet: { port: string } };
    securityContext: Record<string, unknown>;
    volumeMounts: { name: string; mountPath: string }[];
  }[];
  volumes: { name: string }[];
}

/** What a schema cannot see: names that must agree, and the Pod Security Standard `restricted`. */
function misfits(object: KubeObject, all: readonly KubeObject[]): string[] {
  const errors: string[] = [];
  const need = (ok: boolean, what: string) => void (ok || errors.push(`${object.kind} ${object.metadata.name}: ${what}`));
  const deployment = all.find((o) => o.kind === "Deployment");
  // A WebAssembly component has none.
  if (!deployment) return [];
  const template = deployment.spec["template"] as { metadata: { labels: Record<string, string> }; spec: PodSpec };
  const selects = (labels: unknown) => Object.entries(labels as Record<string, string>).every(([key, value]) => template.metadata.labels[key] === value);
  const container = template.spec.containers[0]!;
  if (object.kind === "NetworkPolicy") need(selects((object.spec["podSelector"] as { matchLabels: unknown }).matchLabels), "selects no pod");
  if (object.kind === "Service") {
    need(selects(object.spec["selector"]), "selects no pod");
    const [port] = object.spec["ports"] as { targetPort: number }[];
    need(container.ports.some((p) => p.containerPort === port?.targetPort), "no container listens on its targetPort");
  }
  if (object.kind === "HTTPRoute") {
    const [rule] = object.spec["rules"] as { backendRefs: { name: string }[] }[];
    need(all.some((o) => o.kind === "Service" && o.metadata.name === rule?.backendRefs[0]?.name), "leads to no Service");
  }
  if (object.kind === "Deployment") {
    need(selects((object.spec["selector"] as { matchLabels: unknown }).matchLabels), "selects no pod");
    const ports = container.ports.map((p) => p.name);
    for (const probe of [container.readinessProbe, container.livenessProbe]) need(ports.includes(probe.httpGet.port), "a probe asks an unknown port");
    const env = (container.env ?? []).map((e) => e.name);
    need(new Set(env).size === env.length, "a variable is set twice");
    const mounts = container.volumeMounts.map((m) => m.name).sort();
    expect(mounts).toEqual(template.spec.volumes.map((v) => v.name).sort());
    for (const { name = "", value = "" } of container.env ?? []) {
      if (value.startsWith("/")) need(container.volumeMounts.some((m) => `${value}/`.startsWith(`${m.mountPath}/`)), `${name} names a file or directory that is not mounted`);
    }
    expect(template.spec.securityContext).toMatchObject({ runAsNonRoot: true, seccompProfile: { type: "RuntimeDefault" } });
    expect(container.securityContext).toEqual({ allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ["ALL"] } });
  }
  return errors;
}

test("the notes hold a NATS user's rights, and Secrets whose values survive YAML", async () => {
  const { "NOTES.md": notes = "" } = await bundle("full");
  for (const right of ["billing.invoice.create", "$JS.API.INFO", "$KV.sessions.>", "$JS.API.STREAM.INFO.KV_sessions", "orders.>", "$JS.ACK.orders.>", "_INBOX_shop.>"]) {
    expect(notes).toContain(`\n  ${right}\n`);
  }
  const result = standaloneBundle({ schema: 1, capabilities: { postgres: true } }, { namespace: "1e3", appName: "web", image: "web:1", postgresUrlSecret: { name: "123" } });
  const template = /```yaml\n([^`]+)```/.exec(result.files["NOTES.md"] ?? "")?.[1] ?? "";
  expect(Bun.YAML.parse(template)).toMatchObject({ metadata: { name: "123", namespace: "1e3" }, stringData: { url: "" } });
});

test("the notes put the likeliest failure, a policy that does not fit, before the steps", async () => {
  const { "NOTES.md": notes = "" } = await bundle("bun-app");
  const at = (text: string) => notes.indexOf(text);
  expect(at("Requests must come from a pod")).toBeGreaterThan(0);
  expect(at("NodeLocal")).toBeGreaterThan(0);
  expect(at("kubectl delete networkpolicy hello --namespace hello")).toBeLessThan(at("## 1. Namespace"));
  // An app nobody calls over HTTP has no such failure.
  const { files } = standaloneBundle({ schema: 1 }, { namespace: "a", appName: "worker", image: "w:1" });
  expect(files["NOTES.md"]).not.toContain("Requests must come from a pod");
});

test("a WebAssembly component gets no Deployment, and is told so", async () => {
  const files = await bundle("wasm-app");
  expect(objectsOf(files).map((o) => o.kind)).toEqual(["NetworkPolicy", "Service", "HTTPRoute"]);
  expect(files["NOTES.md"]).toContain("**no Deployment**");
  expect(files["NOTES.md"]).not.toContain("rollout status");
});

test("only a name with a content hash is cached for a year", () => {
  const cached = (path: string) => new RegExp(HASHED_NAME).test(path) && !new RegExp(WORD_NAME).test(path);
  for (const name of ["index-96ry3rq5.css", "main.96ry3rq5.js.map", "logo-0a1b2c3d4e5f6071.svg"]) expect([name, cached(`/assets/${name}`)]).toEqual([name, true]);
  for (const name of ["logo.svg", "hero-1280x720.png", "font-400latin.woff2", "report-2026abcd.pdf", "main.js", "terms-1dec2026.pdf"]) {
    expect([name, cached(`/assets/${name}`)]).toEqual([name, false]);
  }
  expect(`${HASHED_NAME}${WORD_NAME}`).not.toMatch(/[{}\s]/);
});

test("the shape check finds a typo, a gap and a wrong type", () => {
  const object = (spec: Record<string, unknown>): KubeObject => ({
    apiVersion: "v1",
    kind: "Service",
    metadata: { name: "web", namespace: "shop", labels: {} },
    spec,
  });
  expect(shapeErrors(object({ selectors: {}, ports: [{ name: "http", protocol: "TCP", port: "80", targetPort: 1 }] }))).toEqual([
    "Service.spec.selector: missing",
    "Service.spec.selectors: unknown field",
    'Service.spec.ports[0].port: expected number, found "80"',
  ]);
  expect(shapeErrors({ ...object({}), apiVersion: "v2" })).toEqual(["v2 Service: not a kind the standalone target renders"]);
});
