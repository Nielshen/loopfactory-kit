# console on your own cluster

`app.yaml` holds plain Kubernetes objects (Kubernetes 1.30 or later). First see whether the
NetworkPolicy fits your cluster, then take the steps.

## If the app is not reached, or reaches nothing

The NetworkPolicy `console` denies the app everything it does not name.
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
kubectl delete networkpolicy console --namespace console
kubectl apply -f app.yaml
```

The other way round, a network plugin that does not enforce policies
protects nothing.

## What needs your attention

- `capabilities.keyvalue`: create the app's key-value buckets on your NATS server before the first start: chat-state.
- `capabilities.messaging`: create the app's JetStream streams, each <stream> on the subjects <stream>.> with direct gets allowed (allow_direct), and their consumers on your NATS server before the first start: chat.
- `capabilities.platform[0]`: the platform capability identity exists only on the platform; the standalone target renders nothing for it and the app gets no responder; sign-in needs a client of your own OIDC issuer in the app's code.
- `capabilities.platform[1]`: the platform capability delivery exists only on the platform; the standalone target renders nothing for it and the app gets no responder.
- `capabilities.platform[2]`: the platform capability insight exists only on the platform; the standalone target renders nothing for it and the app gets no responder.

## 1. Namespace

```sh
kubectl create namespace console
```

## 2. Image

`registry.example.com/console@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef`
must be a container image in a registry your cluster reaches.
It listens on port 8080, answers `/healthz` on port 8081, runs as user 1000, and
writes only to `/tmp`.

## 3. Secrets

Fill in the values, keep the file out of git, and apply it.

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: console-nats
  namespace: console
stringData:
  url: "" # tls://host:4222
  ca.crt: "" # PEM, the CA that signed the server's certificate
  creds: "" # the creds file of the NATS user below
```

## 4. The NATS user

These are the rights the platform grants the app's user, and they are
enough. Without the inbox every request times out.

```text
publish:
  $JS.API.INFO
  $JS.API.STREAM.INFO.KV_chat-state
  $JS.API.STREAM.MSG.GET.KV_chat-state
  $JS.API.DIRECT.GET.KV_chat-state.>
  $KV.chat-state.>
  $JS.API.STREAM.INFO.chat
  $JS.API.DIRECT.GET.chat
  $JS.API.CONSUMER.INFO.chat.*
  $JS.API.CONSUMER.MSG.NEXT.chat.*
  $JS.ACK.chat.>
  chat.>
subscribe:
  _INBOX_console.>
```

The app's code must take the inbox from `NATS_INBOX_PREFIX`. If other apps
call this one, it also subscribes to those subjects and may answer them
(`allow_responses`).

## 5. Names and certificates

Point `portal.example.com` at the Gateway `public` in `edge`. Its listener
holds the certificates and must admit routes from the namespace `console`.

## 6. Apply

```sh
kubectl apply -f app.yaml
kubectl rollout status deployment/console --namespace console
```
