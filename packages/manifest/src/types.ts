/**
 * `service`: a dynamic workload (container/microVM) answering HTTP or NATS traffic.
 * `static`: a static site: built files the platform serves from object storage, without pods of its own.
 */
export type AppKindV1 = "service" | "static";

export interface StaticV1 {
  /** Build output directory relative to the app root; `"dist"` by default. */
  dir: string;
  /**
   * Serve `index.html` with status 200 for unknown paths, for client-side
   * routes; `false` by default. A missing file below `/assets/` stays a 404.
   */
  spa?: boolean;
}

export interface ScalingV1 {
  /** Scale idle replicas to 0 and wake on incoming HTTP traffic. */
  scale_to_zero?: boolean;
  /** Seconds of HTTP inactivity before scaling to 0 (60..3600). */
  idle_seconds?: number;
  /** Minimum running replicas (0..10). Must be 0 when `scale_to_zero = true` and >= 1 otherwise. */
  min_replicas?: number;
  /** Maximum replicas (1..10, >= min_replicas). */
  max_replicas?: number;
}

/**
 * Version 1 of an app's `app.toml`: everything the app asks the platform
 * for. Everything not named here is denied. The platform renders the
 * grants from it after checking them against the tenant's allowance; the
 * manifest itself grants nothing.
 */
export interface AppManifestV1 {
  /** The schema version; this package reads 1. */
  schema: 1;
  /** Workload kind: `"service"` (default) or `"static"` (built files, no pods). */
  kind?: AppKindV1;
  network?: NetworkV1;
  capabilities?: CapabilitiesV1;
  /** Calls to other apps of the same tenant, over NATS subjects. */
  call?: CallV1[];
  /** Further services of the app, built by the platform's pipeline. */
  service?: ServiceV1[];
  /** Static site build output settings; only allowed when `kind = "static"`. */
  static?: StaticV1;
  /** Replica and scale-to-zero settings; only allowed when `kind = "service"`. */
  scaling?: ScalingV1;
  /** The app's users sign in; needs `capabilities.postgres`, where the sessions live. */
  login?: LoginV1;
  /**
   * Secrets of the app's own, such as a mail provider's key: each name with
   * what it is for, never the value. The app finds each value in a file of that
   * name. Not for what the platform gives by itself, such as the database's
   * password.
   */
  secrets?: Record<string, string>;
  /** How the app uses its database; needs `capabilities.postgres`. */
  postgres?: PostgresV1;
}

/** What the app's code can do, in its author's word: nothing here asks for more. */
export interface PostgresV1 {
  /**
   * The form of the file in `DATABASE_PASSWORD_FILE` that the app's code reads.
   * 2: line 1 is the password now, line 2, if there is one, the next; the app
   * reads the file for each new connection, only takes a whole one, and tries
   * the other line once one is refused. The code and this field change together.
   */
  password_file?: PasswordFileFormV1;
}

export type PasswordFileFormV1 = 2;

/**
 * The app gets a client of its own at the platform's OpenID Connect issuer.
 * Its return address on the web is `https://<host>/auth/callback` for each host
 * it is served on, and none that the app writes. Roles do not stand here: whose
 * users may come in, and as what, is for the platform's reviewers to say.
 */
export interface LoginV1 {
  /** `team`: the customer's own people. `own`, users of the app's own, is refused for now. */
  users: LoginUsersV1;
  /**
   * Return addresses of the app on a phone: an `https` address on one of the
   * `public` domains, or weaker, since another app can claim the same, a scheme
   * of the app's own such as `com.example.shop:/callback`. Whose
   * domain it names is for the reviewer to check.
   */
  native?: string[];
}

export type LoginUsersV1 = "team";

export interface NetworkV1 {
  /**
   * Outside hosts the app may reach: `host` (port 443) or `host:port`.
   * `*.example.com` matches one level below `example.com`; a bare `*`,
   * deeper wildcards and IP addresses are refused.
   */
  outbound?: string[];
  /** Exact domain names the app answers on, served over TLS. */
  public?: string[];
}

export interface CapabilitiesV1 {
  /** An own database role, reached through the pooler only. */
  postgres?: boolean;
  /** An own prefix in the tenant's bucket, through presigned URLs. */
  blobstore?: boolean;
  /** Key-value buckets in the tenant's NATS account. */
  keyvalue?: boolean | KeyValueOptionsV1;
  /** Streams in the tenant's NATS account. */
  messaging?: boolean | MessagingOptionsV1;
  /**
   * Services the platform itself offers the app, each by name from a
   * closed list. The platform grants each one only if the tenant's
   * allowance names it for this app.
   */
  platform?: PlatformCapabilityV1[];
}

/**
 * `identity`: sign-in and sessions. `delivery`: projects, environments and
 * versions. `insight`: metrics panels and alerts. `secrets`: sets a value of an
 * app's own secret, for a console; an app reads its own through `[secrets]`.
 */
export type PlatformCapabilityV1 = "identity" | "delivery" | "insight" | "secrets";

export interface KeyValueOptionsV1 {
  /** Bucket names the app owns. */
  buckets: string[];
  /**
   * Those of `buckets` the platform's backup leaves out: after a loss they
   * come back empty. Only for what the app can make again, such as caches and
   * sessions. Without it every bucket is backed up.
   */
  no_backup?: string[];
}

export interface MessagingOptionsV1 {
  /** Stream names the app owns. */
  streams: string[];
  /** Those of `streams` the platform's backup leaves out, as with buckets. */
  no_backup?: string[];
}

export interface CallV1 {
  /** The app called, of the same tenant. */
  app: string;
  /** The NATS subject the caller publishes to; no wildcards. */
  subject: string;
}

/**
 * `wasm`: a WebAssembly component. `native`: a native binary in a
 * sandboxed pod. `bun`: a Bun service, only as an exception the platform
 * owner registers; the check passes with a warning.
 */
export type ServiceRuntimeV1 = "wasm" | "native" | "bun";

export interface ServiceV1 {
  name: string;
  runtime: ServiceRuntimeV1;
}

export type ManifestErrorCode =
  | "toml"
  | "too-large"
  | "schema-version"
  | "required"
  | "type"
  | "unknown-field"
  | "duplicate"
  | "name"
  | "host"
  | "wildcard"
  | "port"
  | "domain"
  | "subject"
  | "runtime"
  | "platform-capability"
  | "kind"
  | "path"
  | "range"
  | "login-users"
  | "login-address"
  | "secret-reason"
  | "password-file"
  | "incompatible";

export interface ManifestError {
  code: ManifestErrorCode;
  /** Field path such as `network.outbound[1]`; empty for the whole file. */
  path: string;
  message: string;
  /** 1-based position, for TOML syntax errors. */
  line?: number;
  column?: number;
}

export type ManifestWarningCode = "bun-exception";

export interface ManifestWarning {
  code: ManifestWarningCode;
  path: string;
  message: string;
}

export type ParseResult =
  | { manifest: AppManifestV1; warnings: ManifestWarning[] }
  | { errors: ManifestError[] };

/** An `outbound` entry split into its parts. */
export interface OutboundHost {
  /** The host name, `*.` included for a wildcard. */
  host: string;
  port: number;
  wildcard: boolean;
}

/** Where `renderStandalone` puts the app, and how it reaches its services. */
export interface StandaloneContext {
  /** The namespace the objects are written into. */
  namespace: string;
  /**
   * The app's name: object names and the pod label `app.kubernetes.io/name`.
   * An RFC 1035 label, since it names the Service.
   */
  appName: string;
  /**
   * The app's container image, best by digest. With it the result holds a
   * Deployment; without it your own Deployment carries `podLabels`, `env`,
   * `volumes` and `volumeMounts` from the result.
   */
  image?: string;
  /** An existing `kubernetes.io/dockerconfigjson` Secret for a private registry. */
  imagePullSecret?: string;
  /**
   * The app is a WebAssembly component, which no container image holds: no
   * Deployment, whatever `image` says, and a warning.
   */
  component?: boolean;
  /** The port the app's container listens on; 8080 by default. Given, it is also set as `PORT`. */
  port?: number;
  /** The port that answers the probes on `/healthz`, when it is not `port`. Given, it is also set as `HEALTH_PORT`. */
  healthPort?: number;
  /**
   * An existing Secret holding the Postgres connection string, wired as
   * `DATABASE_URL`. `key` is `url` by default. With `caKey`, that key holds
   * the CA of the server's certificate, mounted as a file. Only used with
   * `postgres`.
   */
  postgresUrlSecret?: SecretKeyRef & { caKey?: string };
  /** The port the Postgres pods listen on; 5432 by default. As with `natsPort`, not the Service's. */
  postgresPort?: number;
  /**
   * The NATS server, wired as `NATS_URL`, such as `nats://nats.nats:4222`.
   * Must not carry credentials. Only used with `keyvalue`, `messaging` or
   * `[[call]]`. Not together with `natsSecret`.
   */
  natsUrl?: string;
  /**
   * An existing Secret with the keys `url`, `ca.crt` and `creds`: a NATS
   * server with TLS and a user for the app. Used like `natsUrl`.
   */
  natsSecret?: SecretRef;
  /**
   * The port the NATS pods listen on, when it differs from the URL's port
   * (a Service port mapped to another target port), or from 4222 with
   * `natsSecret`. A NetworkPolicy matches the pod's port, not the Service's.
   */
  natsPort?: number;
  /**
   * An existing Secret with the keys `region`, `bucket`, `access-key-id`,
   * `secret-access-key` and, for any store but AWS, `endpoint`; wired as the
   * `FILES_S3_*` variables `@loopfactory/files` reads. Only used with
   * `blobstore`.
   */
  s3Secret?: SecretRef;
  /**
   * An existing Secret for the app's client at an OpenID Connect issuer, with
   * the keys `issuer` and `client-id`, wired as `OIDC_ISSUER` and
   * `OIDC_CLIENT_ID`. With `[login]`, what `@loopfactory/auth` reads comes
   * along: the client's key as a file from the key `client-key`,
   * `OIDC_PROJECT` and `OIDC_ORGANISATION` where the Secret has `project` and
   * `organisation`, and the `public` domains as `AUTH_HOSTS`. Without `[login]`
   * it is for sign-in code of your own and is wired whenever it is given; a
   * confidential client then has `client-secret`, as `OIDC_CLIENT_SECRET`.
   */
  oidcSecret?: SecretRef;
  /**
   * An existing Secret with a key for each name in `[secrets]`, mounted as files
   * in the directory `APP_SECRETS_DIR` names. Only used with `[secrets]`.
   */
  appSecret?: SecretRef;
  /** Further variables, in clear text in the result: never a secret. */
  env?: Readonly<Record<string, string>>;
  /** Outside addresses the app may reach, such as a managed database's. */
  allowEgress?: readonly EgressRule[];
  /**
   * Opens the ports of `outbound`, and 443 for S3 and OIDC, to every public
   * address, since a plain NetworkPolicy cannot name hosts. `false` by
   * default: they stay closed.
   */
  openOutbound?: boolean;
  /**
   * The Gateway that serves the `public` domains: they become an
   * `HTTPRoute`. Without it they become an `Ingress`.
   */
  gateway?: GatewayRef;
  /**
   * The namespace of the pods that send the requests: the Gateway's proxy or
   * the ingress controller. With it, only pods there reach the app port;
   * without it, pods of every namespace do.
   */
  ingressNamespace?: string;
  /** The Ingress's class; without it, the cluster's default class serves it. */
  ingressClassName?: string;
}

export interface SecretRef {
  name: string;
}

export interface SecretKeyRef extends SecretRef {
  key?: string;
}

/** A Gateway of the Gateway API, by the names an `HTTPRoute` attaches to. */
export interface GatewayRef {
  name: string;
  /** The Gateway's namespace; the app's without it. */
  namespace?: string;
  /** One listener of the Gateway; all of them without it. */
  sectionName?: string;
}

export interface EgressRule {
  /** `203.0.113.7/32` or `2001:db8::/48`. */
  cidr: string;
  /** A TCP port. */
  port: number;
}

export type StandaloneEnvVar =
  | { name: string; value: string }
  | { name: string; valueFrom: { secretKeyRef: { name: string; key: string; optional?: true } } };

/** A volume with one Secret's files, for the app's pod. */
export interface StandaloneVolume {
  name: string;
  secret: { secretName: string; defaultMode: number; items: { key: string; path: string }[] };
}

export interface StandaloneVolumeMount {
  name: string;
  mountPath: string;
  readOnly: true;
}

/** A plain Kubernetes object: `NetworkPolicy`, `Service`, `Deployment`, `HTTPRoute` or `Ingress`. */
export interface KubeObject {
  apiVersion: string;
  kind: string;
  metadata: { name: string; namespace: string; labels: Record<string, string> };
  spec: Record<string, unknown>;
}

export type StandaloneWarningCode =
  | "outbound-not-enforced"
  | "egress-closed"
  | "variable-missing"
  | "login-unwired"
  | "login-client"
  | "secrets-unwired"
  | "postgres-unwired"
  | "nats-unwired"
  | "nats-resources-not-created"
  | "call-needs-app"
  | "blobstore-unsupported"
  | "service-not-rendered"
  | "platform-capability-not-available"
  | "static-not-in-cluster"
  | "scaling-not-rendered"
  | "image-not-pinned"
  | "component-not-rendered";

export interface StandaloneWarning {
  code: StandaloneWarningCode;
  /** Field path in `app.toml`, such as `network.outbound[0]`; a context field for `image`. */
  path: string;
  message: string;
}

export interface StandaloneStaticSite {
  /** Relative build output directory to upload or serve. */
  dir: string;
  /** Whether unknown paths outside `/assets/` fall back to `index.html`. */
  spa: boolean;
  /** Public host names to bind on the static host. */
  hosts: string[];
}

export interface StandaloneResult {
  /** Labels the app's pods must carry; the policy and the Service select them. */
  podLabels: Record<string, string>;
  /** Environment entries for the app's container. */
  env: StandaloneEnvVar[];
  /** Files the `env` entries point at; absent when there are none. */
  volumes?: StandaloneVolume[];
  volumeMounts?: StandaloneVolumeMount[];
  /** In the order to apply them: the policy stands before the first pod. */
  objects: KubeObject[];
  /** What the standalone target does not render or cannot enforce. */
  warnings: StandaloneWarning[];
  /** Present for `kind = "static"` apps: static hosting details without a dynamic backend image. */
  staticSite?: StandaloneStaticSite;
}
