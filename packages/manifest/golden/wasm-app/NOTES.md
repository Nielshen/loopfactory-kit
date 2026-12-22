# notes on your own cluster

`app.yaml` holds plain Kubernetes objects (Kubernetes 1.30 or later). Do these steps first, then apply it.

## 1. Namespace

```sh
kubectl create namespace notes
```

## 2. Image

`registry.example.com/notes@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef` must be a container image in a registry your cluster reaches.
The app listens on port 8080, answers `/healthz` on port 8080, runs as user 1000, and
writes only to `/tmp`.

## 3. Secrets

The app needs none.

## 4. Names and certificates

Point `notes.example.com` at the Gateway `public` in `edge`. Its listener
holds the certificates and must admit routes from the namespace `notes`.

## What needs your attention

- `capabilities.keyvalue`: create the app's key-value buckets on your NATS server before the first start: notes.
- `call[0]`: calls get an answer only if greeter runs too and answers greeter.greet in the same NATS account.

The NetworkPolicy denies the app everything it does not name, and needs a
network plugin that enforces policies. It opens Postgres and NATS only
inside the cluster, on the pods' ports 5432 and 4222; an outside address needs `--allow-egress`.

## Apply

```sh
kubectl apply -f app.yaml
kubectl rollout status deployment/notes --namespace notes
```
