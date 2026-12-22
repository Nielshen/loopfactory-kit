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
}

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
 * versions. `insight`: metrics panels and alerts.
 */
export type PlatformCapabilityV1 = "identity" | "delivery" | "insight";

export interface KeyValueOptionsV1 {
  /** Bucket names the app owns. */
  buckets: string[];
}

export interface MessagingOptionsV1 {
  /** Stream names the app owns. */
  streams: string[];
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
  /** The port the app's container listens on; 8080 by default. */
  port?: number;
  /**
   * An existing Secret holding the Postgres connection string, wired as
   * `DATABASE_URL`. `key` is `url` by default. Only used with `postgres`.
   */
  postgresUrlSecret?: SecretKeyRef;
  /**
   * The NATS server, wired as `NATS_URL`, such as `nats://nats.nats:4222`.
   * Must not carry credentials. Only used with `keyvalue`, `messaging` or
   * `[[call]]`.
   */
  natsUrl?: string;
  /**
   * The port the NATS pods listen on, when it differs from the URL's port
   * (a Service port mapped to another target port). A NetworkPolicy
   * matches the pod's port, not the Service's.
   */
  natsPort?: number;
  /**
   * The ingress controller's namespace. With it, only pods there reach the
   * app port; without it, pods of every namespace do.
   */
  ingressNamespace?: string;
  /** The Ingress's class; without it, the cluster's default class serves it. */
  ingressClassName?: string;
}

export interface SecretKeyRef {
  name: string;
  key?: string;
}

export type StandaloneEnvVar =
  | { name: string; value: string }
  | { name: string; valueFrom: { secretKeyRef: { name: string; key: string } } };

/** A plain Kubernetes object: `NetworkPolicy`, `Service` or `Ingress`. */
export interface KubeObject {
  apiVersion: string;
  kind: string;
  metadata: { name: string; namespace: string; labels: Record<string, string> };
  spec: Record<string, unknown>;
}

export type StandaloneWarningCode =
  | "outbound-not-enforced"
  | "postgres-unwired"
  | "nats-unwired"
  | "blobstore-unsupported"
  | "service-not-rendered"
  | "platform-capability-not-available"
  | "static-not-in-cluster"
  | "scaling-not-rendered";

export interface StandaloneWarning {
  code: StandaloneWarningCode;
  /** Field path in `app.toml`, such as `network.outbound[0]`. */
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
  objects: KubeObject[];
  /** What the standalone target does not render or cannot enforce. */
  warnings: StandaloneWarning[];
  /** Present for `kind = "static"` apps: static hosting details without a dynamic backend image. */
  staticSite?: StandaloneStaticSite;
}
