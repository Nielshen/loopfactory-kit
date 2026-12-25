# shop on your own cluster

`app.yaml` holds plain Kubernetes objects (Kubernetes 1.30 or later). First see whether the
NetworkPolicy fits your cluster, then take the steps.

## If the app is not reached, or reaches nothing

The NetworkPolicy `shop` denies the app everything it does not name.
It fits a common cluster; look here first when yours differs.

- **Requests must come from a pod.** They do not with Cilium's own Gateway or
  Ingress, a proxy on the host network, or a cloud load balancer that sends
  straight to pod addresses.
  You see: the pod is `Ready`, but the domain answers 502, 503 or 504, or
  times out.
  Change: with Cilium, add a `CiliumNetworkPolicy` for the app's pods with
  `fromEntities: [ingress]` (`[host, remote-node]` for a proxy on the host
  network) to port 3000. Elsewhere add `- ipBlock: { cidr: <its subnet> }`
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
kubectl delete networkpolicy shop --namespace production
kubectl apply -f app.yaml
```

The other way round, a network plugin that does not enforce policies
protects nothing.

## What needs your attention

- `network.outbound[0]`: a plain NetworkPolicy cannot name hosts: for api.payments.example, port 443 is open to every public address; a CNI that filters by name can narrow it.
- `network.outbound[1]`: a plain NetworkPolicy cannot name hosts: for smtp.example.net:587, port 587 is open to every public address; a CNI that filters by name can narrow it.
- `capabilities.blobstore`: the S3 store is reached on port 443 of a public address; on another port, or at a private address, it stays closed without an allowEgress rule (--allow-egress) of its own.
- `oidcSecret`: the OIDC issuer is reached on port 443 of a public address; on another port, or at a private address, it stays closed without an allowEgress rule (--allow-egress) of its own.
- `login`: register a client at your OIDC issuer that proves itself with a key (private_key_jwt): return address https://shop.example.com/auth/callback, https://www.example.com/auth/callback; address after signing out https://shop.example.com/, https://www.example.com/. For the phone, register a public client with the return addresses https://shop.example.com/app/callback, com.example.shop:/callback. With Zitadel as the issuer, give the Secret project and organisation; with any other, OIDC_ANY_USER=true (--env) lets in every user it has.
- `capabilities.keyvalue`: create the app's key-value buckets on your NATS server before the first start: sessions.
- `capabilities.messaging`: create the app's JetStream streams, each <stream> on the subjects <stream>.> with direct gets allowed (allow_direct), and their consumers on your NATS server before the first start: orders.
- `call[0]`: calls get an answer only if billing runs too and answers billing.invoice.create in the same NATS account.
- `capabilities.platform[0]`: the platform capability identity exists only on the platform; the standalone target renders nothing for it and the app gets no responder; sign-in needs a client of your own OIDC issuer in the app's code.
- `service[0]`: service pdf is not rendered; the standalone target renders the app alone.
- `scaling`: the Deployment always runs 2 replicas: plain Kubernetes has no HTTP scale-to-zero (the KEDA HTTP add-on brings it), and no autoscaler is rendered.

## 1. Namespace

```sh
kubectl create namespace production
```

## 2. Image

`registry.example.com/shop@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef`
must be a container image in a registry your cluster reaches, with the pull Secret `registry`.
It listens on port 3000, answers `/healthz` on port 3000, runs as user 1000, and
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
  project: "" # Zitadel's id of the app's project; leave the line out if there is none
  organisation: "" # Zitadel's id of the organisation whose users come in; leave the line out if there is none
  client-key: "" # the client's key: {"keyId": "...", "key": "<RSA private key, PEM>"}, the file Zitadel hands out
---
apiVersion: v1
kind: Secret
metadata:
  name: shop-nats
  namespace: production
stringData:
  url: "" # tls://host:4222
  ca.crt: "" # PEM, the CA that signed the server's certificate
  creds: "" # the creds file of the NATS user below
---
apiVersion: v1
kind: Secret
metadata:
  name: shop-secrets
  namespace: production
stringData:
  mail-key: "" # send mail through the provider
  signing-key: "" # sign the invoices we hand out
```

## 4. The NATS user

These are the rights the platform grants the app's user, and they are
enough. Without the inbox every request times out.

```text
publish:
  billing.invoice.create
  $JS.API.INFO
  $JS.API.STREAM.INFO.KV_sessions
  $JS.API.STREAM.MSG.GET.KV_sessions
  $JS.API.DIRECT.GET.KV_sessions.>
  $KV.sessions.>
  $JS.API.STREAM.INFO.orders
  $JS.API.DIRECT.GET.orders
  $JS.API.CONSUMER.INFO.orders.*
  $JS.API.CONSUMER.MSG.NEXT.orders.*
  $JS.ACK.orders.>
  orders.>
subscribe:
  _INBOX_shop.>
```

The app's code must take the inbox from `NATS_INBOX_PREFIX`. If other apps
call this one, it also subscribes to those subjects and may answer them
(`allow_responses`).

## 5. Names and certificates

Point `shop.example.com`, `www.example.com` at the Gateway `public` in `edge`. Its listener
holds the certificates and must admit routes from the namespace `production`.

## 6. Apply

```sh
kubectl apply -f app.yaml
kubectl rollout status deployment/shop --namespace production
```
