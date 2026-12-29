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

No Kubernetes cluster? `--compose` writes a Docker Compose file instead, for one
Linux server: your app behind Caddy, with Postgres and NATS only if `app.toml`
asks for them. S3 and the OIDC issuer stay outside; you name them in `.env`.

**Nobody has started this bundle with Docker yet.** Tests cover what is
written, the script for the certificate of Postgres, that the `bun-app`
template takes the variables and trusts that certificate, and that it finds its
tables again in the schema a dump brings. The restore itself, `pg_restore` in the
container, is not tested. Try it on a spare server first.

```sh
bun packages/manifest/src/cli.ts standalone path/to/your/app \
  --compose \
  --name shop \
  --image registry.example.com/shop@sha256:<digest> \
  --out leaving/
cd leaving && cp .env.example .env
# fill in .env; with data to take along:
#   pg_dump --format=custom --file initdb/app.dump <your platform database>
docker compose up -d
docker compose ps -a
```

Look at these first, in this order (`docker compose logs <name>`):

1. `postgres-tls` ended with 0. It makes the key and the certificate of Postgres
   at the first start, with the `openssl` of the Postgres image, and keeps them
   afterwards.
2. `postgres` is healthy. If not, see whether it can read its key, and whether
   the restore failed. A failed one is not repeated: `NOTES.md` says how to begin
   anew.
3. `app` runs, and your domain answers through Caddy.

`standalone --help` lists every option. Without `--out` the YAML goes to
stdout. `--name` is the app's name on the platform: a dump has its tables in a
schema of that name. Read `leaving/NOTES.md` next: it lists the steps, the
Secrets to make and what needs your attention.

## The likeliest first failure: the NetworkPolicy

The policy closes everything it does not name, and it knows a common
cluster only. Two things differ often. In both the pod is `Ready`, since the
node's own probes pass.

| You see | Cause | Change in `app.yaml` |
|---|---|---|
| the domain answers 502, 503 or 504, or times out | the requests come from no pod: Cilium's own Gateway or Ingress, a proxy on the host network, or a cloud load balancer that sends straight to pod addresses | without Cilium: add `- ipBlock: { cidr: <subnet of the nodes or the load balancer> }` to `ingress[0].from`. With Cilium: the policy below |
| the app's log says that names do not resolve | DNS is not the pods `k8s-app: kube-dns` in `kube-system`, or the nodes run NodeLocal DNSCache | the labels in `egress[0].to`; for NodeLocal DNSCache add `- ipBlock: { cidr: 169.254.20.10/32 }` there |

To be sure it is the policy, delete it for a moment, try again, and apply
`app.yaml` again. With Cilium, a plain `NetworkPolicy` cannot name its
Gateway, so add this one beside it (for a proxy on the host network with
`[host, remote-node]`):

```yaml
apiVersion: cilium.io/v2
kind: CiliumNetworkPolicy
metadata:
  name: shop-from-gateway
  namespace: shop
spec:
  endpointSelector:
    matchLabels:
      app.kubernetes.io/name: shop
  ingress:
    - fromEntities: [ingress]
      toPorts:
        - ports:
            - port: "8080"
              protocol: TCP
```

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
- **The image** in a registry of your own. It must be a container image. For
  a WebAssembly component (`templates/wasm-app`) the command writes no
  `Deployment`: it needs a host for components, or a build as a container.
- **The services your app uses**, each as a Secret in the app's namespace:

| `app.toml` | Secret | Keys | The app reads |
|---|---|---|---|
| `postgres` | `<app>-postgres` | `url`; `ca.crt` with `--postgres-ca` | `DATABASE_URL`; `PGSSLROOTCERT`, `NODE_EXTRA_CA_CERTS` |
| `keyvalue`, `messaging`, `[[call]]` | `<app>-nats` | `url`, `ca.crt`, `creds` | `NATS_URL`, `NATS_CA`, `NATS_CREDS`, `NATS_INBOX_PREFIX` |
| `blobstore` | `<app>-s3` | `region`, `bucket`, `access-key-id`, `secret-access-key`, `endpoint` (not for AWS) | `FILES_S3_*` |
| `[login]` | `<app>-oidc` | `issuer`, `client-id`, `client-key`; `project` and `organisation` with Zitadel | `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_KEY_FILE`, `OIDC_PROJECT`, `OIDC_ORGANISATION`, and `AUTH_HOSTS` from `public` |
| no `[login]`; `--oidc` | `<app>-oidc` | `issuer`, `client-id`, `client-secret` (not for a public client) | `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` |
| `[secrets]` | `<app>-secrets` | one for each name | files in `APP_SECRETS_DIR` |

Good to know:

- Any Postgres, any NATS with JetStream, any OIDC issuer and any
  S3-compatible store will do. The policy opens Postgres (5432, else
  `--postgres-port`) and NATS (4222, else `--nats-port`) inside the cluster,
  by the pods' ports; a server outside it needs `--allow-egress`. So does an
  S3 store or an issuer on another port than 443 or at a private address.
- Create the NATS buckets, streams and user yourself: `NOTES.md` names them,
  with the user's rights. The app must take its inbox from
  `NATS_INBOX_PREFIX`.
- For `[login]`, register the client at your issuer: `NOTES.md` lists the
  addresses. With an issuer other than Zitadel, `--env OIDC_ANY_USER=true` says
  that every user it has may sign in.
- Other variables your code reads go in with `--env NAME=value`, in clear
  text, so never a secret. `@loopfactory/files` needs
  `FILES_TENANT_QUOTA_BYTES`; the console template takes `ORIGIN`.
- After a change to a Secret, restart the app:
  `kubectl rollout restart deployment/<app>`. Not for `[secrets]`, if the app
  reads the file each time, as `secret()` in the Bun template does: there a
  changed value arrives after some minutes, so withdraw the old one only then.

## What is not included

- **Your data.** The command reads `app.toml` and nothing else. The
  database, the files, the users, the repositories with their issues, the
  secrets and the DNS zone move separately, and the kit has no tool for it.
  The Compose bundle alone restores a dump of the database.
- **Your other apps and services.** Run the command once per app. A
  `[[service]]` of an app is named in the notes, not rendered.
- **The platform's own services.** `platform = ["identity", …]` has no
  counterpart: replace it in your code, sign-in for instance with a client
  of your own OIDC issuer.
- **Operation:** builds and pipelines, a registry, backups, monitoring,
  alerts, updates, mail and support.

The library behind the command, for your own tooling:
[`packages/manifest`](../packages/manifest/README.md#standalone-plain-kubernetes-outside-the-platform).
