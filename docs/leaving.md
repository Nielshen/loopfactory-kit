# Leaving: run your app anywhere

Your app needs no platform to run. From its `app.toml`, one command writes
plain Kubernetes YAML for any cluster: no operator, no custom resource but
the Gateway API's `HTTPRoute`, and nothing that points back to the platform.

```sh
git clone https://github.com/Nielshen/loopfactory-kit.git && cd loopfactory-kit
bun install
bun packages/manifest/src/cli.ts standalone path/to/your/app \
  --name shop \
  --image registry.example.com/shop@sha256:<digest> \
  --gateway <namespace>/<name> \
  --out leaving/
```

`standalone --help` lists every option. Without `--out` the YAML goes to
stdout. Read `leaving/NOTES.md` next: it lists the steps, the Secrets to
make and what needs your attention.

## What you get

| File | Holds |
|---|---|
| `app.yaml` | a `NetworkPolicy`, a `Deployment` and, for public domains, a `Service` and an `HTTPRoute` (or an `Ingress` with `--ingress-class`) |
| `NOTES.md` | the namespace, a template for each Secret, the names to point at your cluster, and each thing `app.toml` asks for that plain Kubernetes cannot give |
| `Caddyfile` | instead of `app.yaml`, for a static site: serve the built files with Caddy, or on any static host |

The pod runs as on the platform: not root, a read-only root file system, no
capabilities, probes on `/healthz`, the same requests and limits. Three
things differ:

- **It does not sleep.** The app always runs, at least one replica. The KEDA
  HTTP add-on can bring scale to zero back; the command does not set it up.
- **Outside hosts are closed** until you open them. A plain `NetworkPolicy`
  cannot name hosts, only addresses. `--allow-egress <cidr>:<port>` opens
  one address. `--open-outbound` opens the declared ports to every public
  address, which is more than `app.toml` asks for.
- **A container is the only wall.** The YAML names no `RuntimeClass`. If your
  cluster has one with stronger isolation, add it to the `Deployment`.

## What you bring

- **A cluster** with Kubernetes 1.30 or later, a network plugin that
  enforces `NetworkPolicy`, and a Gateway or an ingress controller with
  certificates for your domains.
- **The image** in a registry of your own. It must be a container image: a
  WebAssembly component (`templates/wasm-app`) needs a host for components,
  and this YAML is none.
- **The services your app uses**, each as a Secret in the app's namespace:

| `app.toml` | Secret | Keys | The app reads |
|---|---|---|---|
| `postgres` | `<app>-postgres` | `url`; `ca.crt` with `--postgres-ca` | `DATABASE_URL`; `PGSSLROOTCERT`, `NODE_EXTRA_CA_CERTS` |
| `keyvalue`, `messaging`, `[[call]]` | `<app>-nats` | `url`, `ca.crt`, `creds` | `NATS_URL`, `NATS_CA`, `NATS_CREDS`, `NATS_INBOX_PREFIX` |
| `blobstore` | `<app>-s3` | `region`, `bucket`, `access-key-id`, `secret-access-key`, `endpoint` (not for AWS) | `FILES_S3_*` |
| no field; `--oidc` | `<app>-oidc` | `issuer`, `client-id`, `client-secret` (not for a public client) | `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` |

Good to know:

- Any Postgres, any NATS with JetStream, any OIDC issuer and any
  S3-compatible store will do. The policy opens Postgres (5432) and NATS
  (4222) inside the cluster; a server outside it needs `--allow-egress`.
- Create the NATS buckets and streams yourself: `NOTES.md` names them.
- Other variables your code reads go in with `--env NAME=value`, in clear
  text, so never a secret. `@loopfactory/files` needs
  `FILES_TENANT_QUOTA_BYTES`; the console template takes `ORIGIN`.
- After a change to a Secret, restart the app:
  `kubectl rollout restart deployment/<app>`.

## What is not included

- **Your data.** The command reads `app.toml` and nothing else. The
  database, the files, the users, the repositories with their issues, the
  secrets and the DNS zone move separately, and the kit has no tool for it.
- **Your other apps and services.** Run the command once per app. A
  `[[service]]` of an app is named in the notes, not rendered.
- **The platform's own services.** `platform = ["identity", …]` has no
  counterpart: replace it in your code, sign-in for instance with a client
  of your own OIDC issuer.
- **Operation:** builds and pipelines, a registry, backups, monitoring,
  alerts, updates, mail and support.

The library behind the command, for your own tooling:
[`packages/manifest`](../packages/manifest/README.md#standalone-plain-kubernetes-outside-the-platform).
