# console on your own cluster

`app.yaml` holds plain Kubernetes objects (Kubernetes 1.30 or later). Do these steps first, then apply it.

## 1. Namespace

```sh
kubectl create namespace console
```

## 2. Image

`registry.example.com/console@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef` must be a container image in a registry your cluster reaches.
The app listens on port 8080, answers `/healthz` on port 8081, runs as user 1000, and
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
  creds: "" # the creds file of a NATS user that may subscribe to $NATS_INBOX_PREFIX.>
```

## 4. Names and certificates

Point `portal.example.com` at the Gateway `public` in `edge`. Its listener
holds the certificates and must admit routes from the namespace `console`.

## What needs your attention

- `capabilities.keyvalue`: create the app's key-value buckets on your NATS server before the first start: chat-state.
- `capabilities.messaging`: create the app's JetStream streams, each <stream> on the subjects <stream>.>, and their consumers on your NATS server before the first start: chat.
- `capabilities.platform[0]`: the platform capability identity exists only on the platform; the standalone target renders nothing for it and the app gets no responder; sign-in needs a client of your own OIDC issuer in the app's code.
- `capabilities.platform[1]`: the platform capability delivery exists only on the platform; the standalone target renders nothing for it and the app gets no responder.
- `capabilities.platform[2]`: the platform capability insight exists only on the platform; the standalone target renders nothing for it and the app gets no responder.

The NetworkPolicy denies the app everything it does not name, and needs a
network plugin that enforces policies. It opens Postgres and NATS only
inside the cluster, on the pods' ports 5432 and 4222; an outside address needs `--allow-egress`.

## Apply

```sh
kubectl apply -f app.yaml
kubectl rollout status deployment/console --namespace console
```
