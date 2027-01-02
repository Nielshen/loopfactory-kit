# @loopfactory/manifest

The schema of an app's `app.toml`, its parser, `lf-manifest check`, and
`lf-manifest standalone`, which renders it for any Kubernetes cluster.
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
keyvalue = { buckets = ["carts", "cache"], no_backup = ["cache"] } # or true
messaging = true                         # or { streams = [...] }
platform = ["identity", "insight"]       # the platform's own services

[login]                                  # the app's users sign in
users = "team"
native = ["https://shop.example.com/app/callback"] # optional, for a phone app

[secrets]                                # secrets of the app's own: name = what for
mail-key = "send mail through the provider"

[postgres]                               # how the app uses its database
password_file = 2                        # the form of the password file its code reads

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
  `[scaling]`, `[postgres]` and `[secrets]`).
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
- **Names** of apps, services, buckets, streams and secrets: lower-case letters,
  digits and `-`, starting with a letter, at most 32 characters.
- **`no_backup`:** those of the app's `buckets` or `streams` that the
  platform's backup leaves out. Without it all are backed up, also with
  `keyvalue = true` or `messaging = true`. Name only what the app can make
  again, such as a cache or sessions: after a loss it comes back empty.
  Outside the platform the field says nothing: back the streams up yourself.
- **`[[call]]`:** one NATS subject, no `*` or `>`.
- **`platform`:** services the platform itself offers the app, from a
  closed list: `identity` (sign-in and sessions), `delivery` (projects,
  environments and versions), `insight` (metrics panels and alerts) and
  `secrets` (sets a value of an app's own secret). Another name or a name
  listed twice is refused. The platform grants each one only if the tenant's
  allowance names it for the app. `platform = ["secrets"]` is for a console in
  which people set values; an app that needs a secret itself names it in the
  table `[secrets]` and does not ask for this.
- **`[login]`:** the app's users sign in at the platform's OpenID Connect
  issuer, with a client of the app's own; the kit's
  [`auth`](../auth/README.md) package is the other half. It needs
  `postgres = true`, where the sessions live, and is refused with
  `kind = "static"`. `users = "team"` are the customer's own people; `"own"`,
  users of the app's own, is refused for now. The return address on the web is
  `https://<host>/auth/callback` on each host of the app and is not written
  here; nor are roles, which a reviewer grants. `native` lists the return
  addresses of a phone app: `https` on a domain in `public`, not below `/auth/`,
  or a scheme of the app's own that is a reversed domain name
  (`com.example.shop:/callback`). Prefer the first: another app can claim the
  same scheme. Nothing here checks whose domain a scheme names, so whoever
  reviews the file has to. It is not `platform = ["identity"]`, which is for the platform's
  own consoles. The platform refuses the field until it renders it.
- **`[secrets]`:** secrets that somebody outside gives the app's owner, such as
  a mail provider's key; at most 20. **Never write a value here:** each name
  stands with what the secret is for, in two words or more on one line of at
  most 200 characters. That refuses most keys and passwords put there by
  mistake, not all. A person sets the value apart from this file, and the app
  finds it in the file `<name>` in the directory `APP_SECRETS_DIR` names; read
  it each time it is needed, and a changed value works without a restart, after
  some minutes: withdraw the old one only then. An error names the entry by its
  place in the table, since a name may be a value put there by mistake. What
  the platform gives by itself, such as the database's password, does not
  stand here. The platform refuses the field until it renders it.
- **`[postgres]`:** `password_file` says which form of the file in
  `DATABASE_PASSWORD_FILE` the app's code reads. It is the author's word, not a
  proof. The one form known is `2`: line 1 is the password now, line 2, if there
  is one, the next. The app reads the file for each new connection, takes only a
  whole one, and tries the other line once the server refused one. It needs
  `postgres = true`; an app without a database leaves the table out. The platform
  can refuse an app with a database that does not say `2`, since it would lose
  the database once its password is renewed.

  **An app copied from an older `bun-app`** gets the code first and then the
  field: take [`src/kit/`](../../templates/bun-app/src/kit) over from the
  template as a whole, where nothing is the app's own. At the least that is
  `db.ts`, `db-errors.ts`, `password-file.ts`, `mounted-file.ts` and
  `testing.ts`, the tests there are for them, and `endpoint.test.ts`; and from
  `package.json` the package `postgres` and the script `check`, if they are
  missing. Then add the two lines to `app.toml`; `bun run check` in the app
  shows whether the two fit. Code of your own that reads the file another way
  must not say `2`.
- **`runtime = "bun"`** passes with a warning: a Bun service exists only
  as an exception the platform owner registers.

The JSON Schema is [`schema/app.v1.json`](schema/app.v1.json), for
editors; the parser adds what JSON Schema cannot say, such as unique
service names.

## Use

```sh
bunx --no-install lf-manifest check [dir]         # reads dir/app.toml; exit 0 valid, 1 invalid, 2 usage
bunx --no-install lf-manifest standalone --help   # plain Kubernetes YAML from it, see below
```

`check` knows the schema. What the platform does not run yet, and the rest of the
repository, [`lf check`](../lf/README.md) looks at. That list is exported as
`NOT_YET_RUN`: each entry has its field, what to do and an example, and
`notYetRun(text)` gives those a file asks for.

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
platform. It is a pure function and needs no platform component. The guide
for a person who leaves is [`docs/leaving.md`](../../docs/leaving.md); the
command is `lf-manifest standalone`, and `standaloneBundle(manifest, ctx)`
returns the files it writes, for tools of your own.

```ts
import { parseAppManifest, renderStandalone } from "@loopfactory/manifest";

const parsed = parseAppManifest(text);
if ("errors" in parsed) throw new Error("invalid app.toml");
const { objects, warnings } = renderStandalone(parsed.manifest, {
  namespace: "shop",
  appName: "web",                               // an RFC 1035 label: it names the Service
  image: "registry.example.com/web@sha256:…",   // without it: no Deployment
  port: 8080,                                   // the container port, 8080 by default; given, also set as PORT
  gateway: { name: "public", namespace: "edge" }, // else an Ingress, ingressClassName names its class
  ingressNamespace: "edge",                     // only the proxy's pods reach the app
  postgresUrlSecret: { name: "web-postgres" },  // key "url" by default; caKey for a CA of your own
  natsSecret: { name: "web-nats" },             // or natsUrl, for a server without TLS and user
  s3Secret: { name: "web-s3" },
  allowEgress: [{ cidr: "203.0.113.7/32", port: 5432 }],
});
```

| `app.toml` | Rendered |
| --- | --- |
| always | a `NetworkPolicy` for the pods with `app.kubernetes.io/name: <appName>`, which denies them everything but what this table names: ingress closed, egress DNS only (`kube-dns` in `kube-system`, port 53) |
| always, with `image` | a `Deployment` that meets the Pod Security Standard `restricted`: user 1000, read-only root, `/tmp` as an `emptyDir`, probes on `/healthz`. Without `image`, your own Deployment carries `podLabels`, `env`, `volumes` and `volumeMounts` from the result |
| `public` | ingress on the app port from pods in `ingressNamespace`, or in every namespace without it; a `Service` on port 80; with `gateway` an `HTTPRoute`, whose TLS is the Gateway's; else an `Ingress` with one rule per domain and TLS from the Secret `<appName>-tls`, which you provide |
| `postgres` with `postgresUrlSecret` | `DATABASE_URL` from the Secret by `secretKeyRef`; with `caKey` the CA as a file, named by `PGSSLROOTCERT` and `NODE_EXTRA_CA_CERTS`; egress to pods in the cluster on `postgresPort` (5432 by default) |
| `keyvalue`, `messaging` or `[[call]]` | with `natsSecret`: `NATS_URL`, and `NATS_CA` and `NATS_CREDS` as files, `NATS_INBOX_PREFIX` as `_INBOX_<appName>`; with `natsUrl`: `NATS_URL` alone; egress to pods in the cluster on `natsPort`, else the URL's port (4222 by default). Buckets, streams and called apps become warnings: you create them |
| `blobstore` with `s3Secret` | the `FILES_S3_*` variables of `@loopfactory/files`; without it a warning |
| `[login]` with `oidcSecret` | what `@loopfactory/auth` reads: `OIDC_ISSUER`, `OIDC_CLIENT_ID`, the client's key as a file in `OIDC_CLIENT_KEY_FILE`, `OIDC_PROJECT` and `OIDC_ORGANISATION` if the Secret has them, the `public` domains as `AUTH_HOSTS`; a warning lists the addresses to register. Without `oidcSecret` a warning |
| `[secrets]` with `appSecret` | each name as a file of that name in `/etc/app/secrets`, from the key of that name; the directory as `APP_SECRETS_DIR`. Without `appSecret` a warning |
| `outbound` | each entry becomes a warning; closed, or with `openOutbound` its port open to every public address |
| `platform` | nothing: each entry becomes a warning with code `platform-capability-not-available` |
| `[[service]]` | nothing, with a warning |
| `[scaling]` | `min_replicas`, at least 1; warning with code `scaling-not-rendered` (plain Kubernetes has no HTTP scale-to-zero; the KEDA HTTP add-on brings it) |
| `kind = "static"` | no cluster objects (`objects: []`, `podLabels: {}`), `staticSite` metadata (`dir`, `spa`, `hosts`) and a `static-not-in-cluster` note; `renderCaddyfile(staticSite)` serves it |

Without `[login]`, `oidcSecret` is for sign-in code of your own and is wired
whenever it is given: `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`. `env` adds
further variables in clear text. The keys of the Secrets are
`STANDALONE_SECRET_KEYS`.

Connection strings only ever come from Secrets you reference; the result
holds no secret value, and a `natsUrl` with credentials is refused. A
capability without its context entry stays closed with a warning, and a
context entry without its capability is not wired. Postgres and NATS are
opened only to pods inside the cluster: for a managed one outside it, add
its address to `allowEgress`. S3 and OIDC are HTTPS, usually outside, so
they need a rule for 443 in `allowEgress`, or `openOutbound`. A warning
stays until such a rule is there, since the address stands in a Secret: a
store on another port or at a private address needs a rule of its own.

`standalone --compose` (`renderComposeBundle`) writes a Docker Compose file for
one server instead. Nobody has started it with Docker yet:
[`docs/leaving.md`](../../docs/leaving.md) says what to try first. The app reaches its
Postgres with `sslmode=verify-full`; `postgres-tls.sh` makes the certificate at
the first start, and `initdb/zz-app.sh` restores `initdb/app.dump`, if there is
one, and points the database at the app's schema.

Assumptions about the cluster:

- **Kubernetes 1.30 or later**, for the `preStop` sleep, with a network
  plugin that enforces `NetworkPolicy`.
- **DNS** is CoreDNS with the label `k8s-app: kube-dns` in `kube-system`.
  NodeLocal DNSCache, or a distribution with other DNS labels or
  namespaces, needs a DNS rule of your own.
- **Ports** in a `NetworkPolicy` match the pod's port, not the Service's.
  If the NATS Service maps its port to another target port, pass that
  target port as `natsPort`. Postgres is assumed on 5432, or
  `postgresPort`, since the connection string stays in the Secret.
- **Requests** come from pods. Without `ingressNamespace`, every pod in the
  cluster reaches the app port; name the proxy's namespace to narrow it. A
  proxy on the host network, or Cilium's own Gateway, is no pod to a
  `NetworkPolicy` and may need a policy of your own. Without `gateway` and
  `ingressClassName`, the cluster needs a default `IngressClass`.
- **Names:** `namespace` is an RFC 1123 label, `appName` an RFC 1035
  label (it starts with a letter), and Secret and class names RFC 1123
  subdomains. An invalid context throws.

A WebAssembly component is no container image: with `component: true` there
is no `Deployment` and a warning. The command sees it by the app's
`.wash/config.yaml`, since `app.toml` does not say it.

The golden bundles in [`golden/`](golden) show the output for each template
and for an `app.toml` that uses every field. The tests hold the objects to a
hand-written list of the fields Kubernetes knows, not to an API server.

**Why `outbound` stays closed.** A plain `NetworkPolicy` matches IP
blocks, not host names, and the addresses behind a name change. The
standalone target keeps egress closed by default: a manifest never opens
more on a plain cluster than it names. An app that needs its outside hosts
then fails until the operator opens them, so each `outbound` entry comes
back as a warning with code `outbound-not-enforced`. There are three ways:
`allowEgress` for an address that does not change, `openOutbound` for the
declared ports to every public address (never a private one), or a CNI that
filters by name (Cilium's `toFQDNs`, for instance), as the platform does.

**Why `platform` renders nothing.** The platform capabilities are
services the platform runs, scoped to the tenant and the app; a plain
cluster has no responder for them. The standalone target does not open
anything in their place, so an app that asks for one runs without it and
should handle its absence.

TOML is parsed with [smol-toml](https://github.com/squirrelchat/smol-toml)
(TOML 1.0, no dependencies), integers kept apart from floats so
`schema = 1.0` is refused.
