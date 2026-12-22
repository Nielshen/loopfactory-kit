# hello on your own cluster

`app.yaml` holds plain Kubernetes objects (Kubernetes 1.30 or later). Do these steps first, then apply it.

## 1. Namespace

```sh
kubectl create namespace hello
```

## 2. Image

`registry.example.com/hello@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef` must be a container image in a registry your cluster reaches.
The app listens on port 8080, answers `/healthz` on port 8080, runs as user 1000, and
writes only to `/tmp`.

## 3. Secrets

The app needs none.

## 4. Names and certificates

Point `hello.example.com` at the Gateway `public` in `edge`. Its listener
holds the certificates and must admit routes from the namespace `hello`.

## What needs your attention

- `scaling`: the Deployment always runs 1 replica: plain Kubernetes has no HTTP scale-to-zero (the KEDA HTTP add-on brings it), and no autoscaler is rendered.

The NetworkPolicy denies the app everything it does not name, and needs a
network plugin that enforces policies. It opens Postgres and NATS only
inside the cluster, on the pods' ports 5432 and 4222; an outside address needs `--allow-egress`.

## Apply

```sh
kubectl apply -f app.yaml
kubectl rollout status deployment/hello --namespace hello
```
