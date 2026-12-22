# hello on your own cluster

`app.yaml` holds plain Kubernetes objects (Kubernetes 1.30 or later). First see whether the
NetworkPolicy fits your cluster, then take the steps.

## If the app is not reached, or reaches nothing

The NetworkPolicy `hello` denies the app everything it does not name.
It fits a common cluster; look here first when yours differs.

- **Requests must come from a pod.** They do not with Cilium's own Gateway or
  Ingress, a proxy on the host network, or a cloud load balancer that sends
  straight to pod addresses.
  You see: the pod is `Ready`, but the domain answers 502, 503 or 504, or
  times out.
  Change: with Cilium, add a `CiliumNetworkPolicy` for the app's pods with
  `fromEntities: [ingress]` (`[host, remote-node]` for a proxy on the host
  network) to port 8080. Elsewhere add `- ipBlock: { cidr: <its subnet> }`
  to `ingress[0].from` in `app.yaml`: the nodes' or the load balancer's.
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
kubectl delete networkpolicy hello --namespace hello
kubectl apply -f app.yaml
```

The other way round, a network plugin that does not enforce policies
protects nothing.

## What needs your attention

- `scaling`: the Deployment always runs 1 replica: plain Kubernetes has no HTTP scale-to-zero (the KEDA HTTP add-on brings it), and no autoscaler is rendered.

## 1. Namespace

```sh
kubectl create namespace hello
```

## 2. Image

`registry.example.com/hello@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef`
must be a container image in a registry your cluster reaches.
It listens on port 8080, answers `/healthz` on port 8080, runs as user 1000, and
writes only to `/tmp`.

## 3. Secrets

Fill in the values, keep the file out of git, and apply it.

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: hello-postgres
  namespace: hello
stringData:
  url: "" # postgres://user:password@host:5432/database?sslmode=verify-full
```

## 4. Names and certificates

Point `hello.example.com` at the Gateway `public` in `edge`. Its listener
holds the certificates and must admit routes from the namespace `hello`.

## 5. Apply

```sh
kubectl apply -f app.yaml
kubectl rollout status deployment/hello --namespace hello
```
