# shop on your own cluster

`app.yaml` holds plain Kubernetes objects (Kubernetes 1.30 or later). Do these steps first, then apply it.

## 1. Namespace

```sh
kubectl create namespace production
```

## 2. Image

`registry.example.com/shop@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef` must be a container image in a registry your cluster reaches, with the pull Secret `registry`.
The app listens on port 3000, answers `/healthz` on port 3000, runs as user 1000, and
writes only to `/tmp`.

## 3. Secrets

Fill in the values, keep the file out of git, and apply it.

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: shop-postgres
  namespace: production
stringData:
  url: "" # postgres://user:password@host:5432/database?sslmode=verify-full
  ca.crt: "" # PEM, the CA that signed the server's certificate
---
apiVersion: v1
kind: Secret
metadata:
  name: shop-s3
  namespace: production
stringData:
  endpoint: "" # https://s3.example.com, for any store but AWS; leave the line out if there is none
  region: "" # the bucket's region
  bucket: "" # the bucket's name
  access-key-id: "" # of a key for this bucket alone
  secret-access-key: "" # of the same key
---
apiVersion: v1
kind: Secret
metadata:
  name: shop-oidc
  namespace: production
stringData:
  issuer: "" # https://login.example.com
  client-id: "" # the app's client at the issuer
  client-secret: "" # of a confidential client; leave the line out if there is none
---
apiVersion: v1
kind: Secret
metadata:
  name: shop-nats
  namespace: production
stringData:
  url: "" # tls://host:4222
  ca.crt: "" # PEM, the CA that signed the server's certificate
  creds: "" # the creds file of a NATS user that may subscribe to $NATS_INBOX_PREFIX.>
```

## 4. Names and certificates

Point `shop.example.com`, `www.example.com` at the Gateway `public` in `edge`. Its listener
holds the certificates and must admit routes from the namespace `production`.

## What needs your attention

- `network.outbound[0]`: a plain NetworkPolicy cannot name hosts: for api.payments.example, port 443 is open to every public address; a CNI that filters by name can narrow it.
- `network.outbound[1]`: a plain NetworkPolicy cannot name hosts: for smtp.example.net:587, port 587 is open to every public address; a CNI that filters by name can narrow it.
- `capabilities.keyvalue`: create the app's key-value buckets on your NATS server before the first start: sessions.
- `capabilities.messaging`: create the app's JetStream streams, each <stream> on the subjects <stream>.>, and their consumers on your NATS server before the first start: orders.
- `call[0]`: calls get an answer only if billing runs too and answers billing.invoice.create in the same NATS account.
- `capabilities.platform[0]`: the platform capability identity exists only on the platform; the standalone target renders nothing for it and the app gets no responder; sign-in needs a client of your own OIDC issuer in the app's code.
- `service[0]`: service pdf is not rendered; the standalone target renders the app alone.
- `scaling`: the Deployment always runs 2 replicas: plain Kubernetes has no HTTP scale-to-zero (the KEDA HTTP add-on brings it), and no autoscaler is rendered.

The NetworkPolicy denies the app everything it does not name, and needs a
network plugin that enforces policies. It opens Postgres and NATS only
inside the cluster, on the pods' ports 5432 and 4222; an outside address needs `--allow-egress`.

## Apply

```sh
kubectl apply -f app.yaml
kubectl rollout status deployment/shop --namespace production
```
