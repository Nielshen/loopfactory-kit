# notes on your own cluster

`app.yaml` holds plain Kubernetes objects (Kubernetes 1.30 or later). First see whether the
NetworkPolicy fits your cluster, then take the steps.

## If the app is not reached, or reaches nothing

The NetworkPolicy `notes` denies the app everything it does not name.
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
kubectl delete networkpolicy notes --namespace notes
kubectl apply -f app.yaml
```

The other way round, a network plugin that does not enforce policies
protects nothing.

## What needs your attention

- `capabilities.keyvalue`: create the app's key-value buckets on your NATS server before the first start: notes.
- `call[0]`: calls get an answer only if greeter runs too and answers greeter.greet in the same NATS account.
- `component`: the app is a WebAssembly component, not a container image, so no Deployment is rendered: run it on a host for components, or build the app as a container; the policy and the Service find its pods by the label app.kubernetes.io/name.

## 1. Namespace

```sh
kubectl create namespace notes
```

## 2. The component

The app is a WebAssembly component. `app.yaml` holds **no Deployment**: a
cluster runs container images, and a component is none. Run it on a host for
components, or build the app as a container image and render again.

## 3. Secrets

The app needs none.

## 4. Names and certificates

Point `notes.example.com` at the Gateway `public` in `edge`. Its listener
holds the certificates and must admit routes from the namespace `notes`.

## 5. Apply

```sh
kubectl apply -f app.yaml
```
