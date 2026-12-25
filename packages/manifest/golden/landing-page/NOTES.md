# site on your own cluster

`app.yaml` holds plain Kubernetes objects (Kubernetes 1.30 or later). First see whether the
NetworkPolicy fits your cluster, then take the steps.

## If the app is not reached, or reaches nothing

The NetworkPolicy `site` denies the app everything it does not name.
It fits a common cluster; look here first when yours differs.

- **DNS must be the pods `k8s-app: kube-dns` in `kube-system`.** NodeLocal
  DNSCache and some distributions differ.
  You see: the app's log says that names do not resolve, or time out.
  `kubectl get pods --namespace kube-system --selector k8s-app=kube-dns`
  must list pods.
  Change: the labels in `egress[0].to` in `app.yaml`. For NodeLocal
  DNSCache add `- ipBlock: { cidr: 169.254.20.10/32 }` there, or the address
  your cluster gives it.
- **Postgres and NATS must be pods**, on the ports 5432 and 4222 of the
  pods, not of a Service (`--postgres-port`, `--nats-port`). A server outside
  the cluster needs `--allow-egress <cidr>:<port>`.

To see whether it is the policy, take it away for a moment, try again, and
put it back:

```sh
kubectl delete networkpolicy site --namespace site
kubectl apply -f app.yaml
```

The other way round, a network plugin that does not enforce policies
protects nothing.

## What needs your attention

Nothing in `app.toml` was left out.

## 1. Namespace

```sh
kubectl create namespace site
```

## 2. Image

`registry.example.com/site@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef`
must be a container image in a registry your cluster reaches.
It listens on port 8080, answers `/healthz` on port 8080, runs as user 1000, and
writes only to `/tmp`.

## 3. Secrets

The app needs none.

## 4. Apply

```sh
kubectl apply -f app.yaml
kubectl rollout status deployment/site --namespace site
```
