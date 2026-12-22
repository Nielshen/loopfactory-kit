# @loopfactory/manifest

The schema of an app's `app.toml`, its parser and `lf-manifest check`.
`app.toml` lives next to the app and names what the app asks the
platform for; everything it does not name is denied. The platform renders
network rules, roles and routes from it after checking each request
against the tenant's allowance. The manifest itself grants nothing.

**Why it is a package:** the platform and every app must read the same
file the same way. One versioned parser keeps the local check, the
agent's check and the platform's renderer in step.

Pre-release and optional, like every package in this kit.

## app.toml, version 1

```toml
schema = 1                               # required, first
kind = "service"                         # optional: "service" (default) or "static"

[network]
outbound = ["api.payments.example", "*.example.org", "smtp.example.net:587"]
public = ["shop.example.com"]

[scaling]
scale_to_zero = true                     # optional; implies min_replicas = 0
idle_seconds = 300                       # 60..3600
max_replicas = 3                         # 1..10

[capabilities]
postgres = true                          # own role, through the pooler
blobstore = true                         # own prefix, presigned URLs
keyvalue = { buckets = ["sessions"] }    # or true
messaging = true                         # or { streams = [...] }
platform = ["identity", "insight"]       # the platform's own services

[[call]]
app = "billing"
subject = "billing.invoice.create"

[[service]]
name = "pdf"
runtime = "native"                       # wasm, native or bun
```

For a static site (built files, no pods):

```toml
schema = 1
kind = "static"

[network]
public = ["site.example.com"]

[static]
dir = "dist"                             # safe relative directory (default "dist")
spa = false                              # index.html for unknown paths (default false)
```

- **Unknown fields are refused** at every level, with a hint for a typo.
- **`kind`:** `"service"` (default) for dynamic workloads, or `"static"` for
  built files the platform serves from object storage. A `"static"` app
  refuses dynamic-only capabilities (`postgres`, `blobstore`, NATS `keyvalue` /
  `messaging` / `[[call]]`, `platform`, `network.outbound`, `[[service]]`,
  and `[scaling]`).
- **`[static]`:** only allowed with `kind = "static"`. `dir` defaults to
  `"dist"` and must be a safe relative path (no leading `/`, no `..`, no
  null bytes). `spa` defaults to `false`: an unknown path is a 404. With
  `spa = true` it answers 200 with `index.html`, for client-side routes; on
  a normal site that hides broken links from people and search engines.
- **How the platform serves a static site:** Caddy reads the files from a
  private bucket. Each release is an immutable directory
  `<tenant>/<site>/<git-sha>/`, and a host table rendered from git names the
  release each host serves. There is no CDN. Files below `/assets/` are sent
  as `immutable`, so put only files with a content hash in their name there.
  A missing file below `/assets/` is a 404, also with `spa = true`.
- **`[scaling]`:** only allowed with `kind = "service"`. `idle_seconds` is
  bounded to `60..3600` and requires `scale_to_zero = true`; `min_replicas`
  is `0..10` (`0` only when `scale_to_zero = true`, `1..10` otherwise) and
  `max_replicas` is `1..10` with `min_replicas <= max_replicas`.
  `scale_to_zero = true` implies `min_replicas = 0` and refuses
  `min_replicas > 0`.
- **Scale to zero** comes from the KEDA HTTP add-on, which holds a request
  while the app starts. Only HTTP requests wake an app, NATS messages do
  not. The app must answer `/healthz` and finish its open requests on
  `SIGTERM`. Expect a wake-up to take 1 to 4 s. This is an estimate until it
  is measured, not a promise.
- **`outbound`:** `host` (port 443) or `host:port`, lower case, two
  labels or more. `*.example.org` matches one level below `example.org`;
  a bare `*`, `*.*.example.org`, `*.org` and IP addresses are refused.
- **`public`:** exact domain names, no port, no wildcard.
- **Names** of apps, services, buckets and streams: lower-case letters,
  digits and `-`, starting with a letter, at most 32 characters.
- **`[[call]]`:** one NATS subject, no `*` or `>`.
- **`platform`:** services the platform itself offers the app, from a
  closed list: `identity` (sign-in and sessions), `delivery` (projects,
  environments and versions) and `insight` (metrics panels and alerts).
  Another name or a name listed twice is refused. The platform grants
  each one only if the tenant's allowance names it for the app.
- **`runtime = "bun"`** passes with a warning: a Bun service exists only
  as an exception the platform owner registers.

The JSON Schema is [`schema/app.v1.json`](schema/app.v1.json), for
editors; the parser adds what JSON Schema cannot say, such as unique
service names.

## Use

```sh
bunx lf-manifest check [dir]    # reads dir/app.toml; exit 0 valid, 1 invalid, 2 usage
```

```ts
import { parseAppManifest, outboundHost } from "@loopfactory/manifest";

const result = parseAppManifest(text);
if ("errors" in result) {
  for (const e of result.errors) console.error(`${e.path}: ${e.message}`);
} else {
  for (const entry of result.manifest.network?.outbound ?? []) outboundHost(entry); // { host, port, wildcard }
}
```

## Standalone: plain Kubernetes outside the platform

`renderStandalone(manifest, ctx)` renders the same `app.toml` into plain
Kubernetes objects, so a kit app runs on any cluster without the
platform. It needs no platform component and renders no Deployment: your
Deployment carries the returned `podLabels` and `env`.

```ts
import { parseAppManifest, renderStandalone } from "@loopfactory/manifest";

const parsed = parseAppManifest(text);
if ("errors" in parsed) throw new Error("invalid app.toml");
const { podLabels, env, objects, warnings } = renderStandalone(parsed.manifest, {
  namespace: "shop",
  appName: "web",                               // an RFC 1035 label: it names the Service
  port: 8080,                                   // the container port, 8080 by default
  postgresUrlSecret: { name: "web-db" },        // key "url" by default
  natsUrl: "nats://nats.nats:4222",             // no credentials in the URL
  natsPort: 4222,                               // the NATS pods' port, if not the URL's
  ingressNamespace: "ingress-nginx",            // only the controller reaches the app
  ingressClassName: "nginx",                    // else the cluster's default class
});
```

| `app.toml` | Rendered |
| --- | --- |
| always | a `NetworkPolicy` for the pods with `app.kubernetes.io/name: <appName>`: ingress closed, egress DNS only (`kube-dns` in `kube-system`, port 53) |
| `public` | ingress on the app port from pods in `ingressNamespace`, or in every namespace without it; a `Service` on port 80 and an `Ingress` with one rule per domain and TLS from the Secret `<appName>-tls`, which you provide |
| `postgres` with `postgresUrlSecret` | `DATABASE_URL` from the Secret by `secretKeyRef`; egress on TCP 5432 to pods in the cluster |
| `keyvalue`, `messaging` or `[[call]]` with `natsUrl` | `NATS_URL`; egress to pods in the cluster on `natsPort`, else the URL's port (4222 by default) |
| `outbound` | nothing: each entry stays closed and becomes a warning |
| `blobstore`, `[[service]]` | nothing, with a warning |
| `platform` | nothing: each entry becomes a warning with code `platform-capability-not-available` |
| `[scaling]` | nothing: warning with code `scaling-not-rendered` (plain Kubernetes has no HTTP scale-to-zero; the KEDA HTTP add-on brings it) |
| `kind = "static"` | no cluster objects (`objects: []`, `podLabels: {}`), `staticSite` metadata (`dir`, `spa`, `hosts`) and a `static-not-in-cluster` note |

Connection strings only ever come from Secrets you reference; the result
holds no secret value, and a `natsUrl` with credentials is refused. A
capability without its context entry stays closed with a warning, and a
context entry without its capability is not wired. Postgres and NATS are
opened only to pods inside the cluster, not to outside addresses: for a
managed database outside the cluster, add a policy of your own. An
ingress controller on the host network may need one too.

Assumptions about the cluster:

- **DNS** is CoreDNS with the label `k8s-app: kube-dns` in `kube-system`.
  NodeLocal DNSCache, or a distribution with other DNS labels or
  namespaces, needs a DNS rule of your own.
- **Ports** in a `NetworkPolicy` match the pod's port, not the Service's.
  If the NATS Service maps its port to another target port, pass that
  target port as `natsPort`. Postgres is assumed on 5432, since the
  connection string stays in the Secret.
- **Ingress:** without `ingressNamespace`, every pod in the cluster
  reaches the app port, not only the ingress controller; name the
  controller's namespace to narrow it. Without `ingressClassName`, the
  cluster needs a default `IngressClass`.
- **Names:** `namespace` is an RFC 1123 label, `appName` an RFC 1035
  label (it starts with a letter), and Secret and class names RFC 1123
  subdomains. An invalid context throws.

**Why `outbound` stays closed.** A plain `NetworkPolicy` matches IP
blocks, not host names, and the addresses behind a name change. The
standalone target could open TCP 443 to every address, which lets the app
reach any host, or keep egress closed, which breaks an app that needs its
outside hosts until the operator opens them. It keeps egress closed: a
manifest never opens more on a plain cluster than it names. Each
`outbound` entry comes back as a warning with code
`outbound-not-enforced`, so you can open it with a policy of your own or
a CNI that filters by name (Cilium's `toFQDNs`, for instance). This
choice is open for review; the platform's own renderer enforces the
hosts by name.

**Why `platform` renders nothing.** The platform capabilities are
services the platform runs, scoped to the tenant and the app; a plain
cluster has no responder for them. The standalone target does not open
anything in their place, so an app that asks for one runs without it and
should handle its absence.

TOML is parsed with [smol-toml](https://github.com/squirrelchat/smol-toml)
(TOML 1.0, no dependencies), integers kept apart from floats so
`schema = 1.0` is refused.
