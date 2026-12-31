/**
 * Wire types of the console's capability protocol, version 1.
 *
 * A console component calls the platform's capabilities (`identity`,
 * `delivery`, `insight`, `secrets`) over NATS request and reply. Each call
 * carries a JSON request body and gets one JSON reply. `ops.v1.json` lists the
 * ops; this file types their bodies.
 *
 * Rules every type here follows, so that Rust (serde, ts-rs) and
 * TypeScript read the same bytes the same way:
 *
 * - Field names are camelCase; unit enums are kebab-case strings.
 * - Times are RFC 3339 strings in UTC (`Timestamp`). Durations are
 *   integers with the unit in the name (`delayMs`, `stepSeconds`).
 * - Ids, revisions and cursors are strings. No integer on the wire is
 *   larger than 2^32 - 1.
 * - An optional field is absent, never `null`. `null` appears only inside
 *   a panel's `values`, for a gap.
 * - Within v1 a field or an op may be added, nothing else changes. A
 *   reader ignores reply fields it does not know; a capability refuses
 *   request fields it does not know.
 */

// ---------------------------------------------------------------------------
// Common

/** The platform's own services an app may ask for in `app.toml`. */
export type CapabilityName = "identity" | "delivery" | "insight" | "secrets";

/** An RFC 3339 time in UTC, such as `2026-03-02T09:00:00Z`. */
export type Timestamp = string;

/** Health as the console shows it; never colour alone, always with a word. */
export type Health = "ok" | "warn" | "bad" | "off" | "unknown";

/**
 * Project roles in a customer organisation, as Zitadel names them, plus
 * `platform-admin`, a role in the platform's own organisation only.
 */
export type Role = "owner" | "admin" | "entwickler" | "lesen" | "platform-admin";

/** A link the console may show; `url` is absolute `https`. */
export interface Link {
  label: string;
  url: string;
}

/** A person or an agent named in a reply. */
export interface ActorRef {
  id: string;
  name: string;
}

// ---------------------------------------------------------------------------
// Envelope

/**
 * The closed list of error codes. `gone` answers a call on a retired
 * protocol major. A client branches on the code, never on `message`.
 */
export type ErrorCode =
  | "unauthenticated"
  | "forbidden"
  | "not-found"
  | "invalid"
  | "conflict"
  | "rate-limited"
  | "timeout"
  | "unavailable"
  | "internal"
  | "gone";

export interface ErrorBody {
  code: ErrorCode;
  /** For logs and support; never shown as is and never parsed. */
  message: string;
  /** For `invalid`: a field path mapped to what is wrong with it. */
  fields?: Record<string, string>;
  /** The `Lf-Request-Id` of the call. */
  requestId?: string;
  /** For `rate-limited`: when a retry may come. */
  retryAfterMs?: number;
}

export interface ErrorReply {
  error: ErrorBody;
}

/** An answer with a value. `rev` is present exactly on read ops. */
export interface ValueReply<T> {
  rev?: string;
  value: T;
}

/** A read op's answer when the caller's `ifRev` is still current. */
export interface NotModifiedReply {
  rev: string;
  notModified: true;
}

/** Every reply is exactly one of these three shapes. */
export type Reply<T> = ValueReply<T> | NotModifiedReply | ErrorReply;

/** Every read op's request may carry the `rev` the caller already holds. */
export interface ReadRequest {
  ifRev?: string;
}

// ---------------------------------------------------------------------------
// identity

export interface LoginBeginRequest {
  /** Where the user lands after sign-in: a path starting with one `/`. */
  returnTo: string;
}

export interface LoginBegin {
  /** Goes into the short login cookie; nothing else is in it. */
  loginId: string;
  /** Zitadel's authorize URL with state, nonce and PKCE challenge. */
  authorizeUrl: string;
  expiresAt: Timestamp;
}

export interface LoginCompleteRequest {
  /** From the login cookie. */
  loginId: string;
  /** From the callback's query. */
  code: string;
  state: string;
}

export interface LoginComplete {
  /** The opaque session handle for the session cookie. Never logged. */
  handle: string;
  /** The `returnTo` of `login.begin`. */
  returnTo: string;
  expiresAt: Timestamp;
  idleExpiresAt: Timestamp;
}

export type SessionGetRequest = Record<string, never>;

export interface SessionUser {
  id: string;
  name: string;
  /** Such as `mara@nordwerk.test`. */
  loginName: string;
}

export interface Organisation {
  id: string;
  name: string;
}

export interface Session {
  user: SessionUser;
  organisation: Organisation;
  roles: Role[];
  /**
   * Screens that have a source for this app, such as `chat`, `offen`,
   * `projects`, `monitoring`. A screen not listed is hidden.
   */
  features: string[];
  /**
   * Every op and console action the roles allow, from
   * `permissions.v1.json`, in the table's order. Ops open to everyone
   * without a session are not listed.
   */
  permissions: string[];
  authenticatedAt: Timestamp;
  expiresAt: Timestamp;
  idleExpiresAt: Timestamp;
  /** The poll interval the platform asks for; it may raise it under load. */
  pollMs: number;
}

export type LogoutRequest = Record<string, never>;

export interface Logout {
  /** Where to send the browser to end the Zitadel session too, if needed. */
  endSessionUrl?: string;
}

// ---------------------------------------------------------------------------
// delivery

export type ProjectKind = "app" | "platform";
export type EnvironmentKind = "sandbox" | "dev" | "prod";

/** What runs in an environment: the image, and the commit it was built from. */
export interface Version {
  /** `sha256:` and 64 hex digits. */
  digest: string;
  /** The commit, from the image's revision annotation, when it has one. */
  commit?: string;
  /** The change's title, from the image's title annotation. */
  title?: string;
  /** Branch, or a release tag. */
  ref?: string;
}

/**
 * What a static website serves: the files of one release. It has no image,
 * no workload and no replicas.
 */
export interface Site {
  /** The commit the release was built from; it names the release. */
  commit: string;
  /** The change's title. */
  title?: string;
  /** Branch, or a release tag. */
  ref?: string;
}

/** The workload's state, masked: never the cluster's own message text. */
export interface WorkloadStatus {
  /** It answers a request now, or, `asleep`, after a short start. */
  ready: boolean;
  /**
   * A kebab-case reason code, such as `progressing` or `image-pull`. The
   * list is open: a reader shows a code it does not know by `ready` and
   * `health` alone. `asleep` (with `ready: true`, `health: "ok"`): no
   * replicas because nobody asks for the app; the next request wakes it.
   * `waking`: that request came. `stopped`: switched off.
   */
  reason?: string;
}

export interface Environment {
  /** Unique within its project: `dev`, `prod`, or a sandbox's name. */
  name: string;
  kind: EnvironmentKind;
  health: Health;
  status: WorkloadStatus;
  version?: Version;
  /** Present exactly when the environment is a static website; `version` is then absent. */
  site?: Site;
  deployedAt?: Timestamp;
  /** Commits on dev that this environment does not run yet. */
  behindDev?: number;
  url?: string;
  /** Sandboxes end by themselves. */
  expiresAt?: Timestamp;
}

export interface Project {
  id: string;
  kind: ProjectKind;
  name: string;
  health: Health;
  /** In any order; screens order them Sandboxen, dev, prod. */
  environments: Environment[];
  links?: Link[];
}

export type ProjectsRequest = ReadRequest;

export interface Projects {
  items: Project[];
}

export interface ProjectRequest extends ReadRequest {
  project: string;
}

export interface DeploymentsRequest extends ReadRequest {
  /** One project; all projects without it. */
  project?: string;
  /** An environment name; needs `project`. */
  env?: string;
  /** Only deployments at or after this time. */
  since?: Timestamp;
  /** The `nextCursor` of the previous page. */
  after?: string;
  /** 50 by default, 100 at most. */
  limit?: number;
}

export type DeploymentOutcome = "succeeded" | "failed" | "progressing" | "rolled-back";

export interface Deployment {
  id: string;
  project: string;
  env: string;
  at: Timestamp;
  outcome: DeploymentOutcome;
  version: Version;
  by?: ActorRef;
}

/** Newest first. `nextCursor` is absent on the last page. */
export interface Deployments {
  items: Deployment[];
  nextCursor?: string;
}

export type NoticesRequest = ReadRequest;

export type NoticeTone = "info" | "warn" | "bad";

/** A status or maintenance notice of the platform. */
export interface Notice {
  id: string;
  tone: NoticeTone;
  title: string;
  detail?: string;
  startsAt: Timestamp;
  endsAt?: Timestamp;
  link?: Link;
}

export interface Notices {
  items: Notice[];
}

// ---------------------------------------------------------------------------
// insight

export type MonitoringRange = "1h" | "24h" | "7d";

/** The named panels; there is no free query. */
export type PanelName = "http_rate" | "http_5xx_rate" | "http_p95" | "host_memory";

/** `per-second` for rates, `ratio` from 0 to 1, `seconds`, `bytes`. */
export type PanelUnit = "per-second" | "ratio" | "seconds" | "bytes";

export interface MonitoringRequest extends ReadRequest {
  project: string;
  env: string;
  range: MonitoringRange;
}

export interface Panel {
  name: PanelName;
  unit: PanelUnit;
  /** The time of `values[0]`. */
  start: Timestamp;
  stepSeconds: number;
  /** One value per step, oldest first; `null` where there is no data. */
  values: (number | null)[];
}

export interface Monitoring {
  panels: Panel[];
  /** The alerts of this project and environment that are not resolved. */
  alerts: Alert[];
}

export type AlertSeverity = "info" | "warn" | "bad";
export type AlertState = "pending" | "firing" | "resolved";

export interface Alert {
  id: string;
  /** The alert rule's name. */
  rule: string;
  severity: AlertSeverity;
  state: AlertState;
  title: string;
  summary?: string;
  project?: string;
  env?: string;
  since: Timestamp;
  resolvedAt?: Timestamp;
  /** Silenced on the platform: somebody holds it. */
  silenced: boolean;
  /** The panel that shows what fired. */
  panel?: PanelName;
}

export interface AlertsRequest extends ReadRequest {
  /** One project; all projects without it. */
  project?: string;
}

export interface Alerts {
  items: Alert[];
}

export type TasksRequest = ReadRequest;

export type TaskKind = "secret-rotation-due" | "secret-rotation-overdue" | "secret-exception-recheck";

/** An owner task, such as a secret to rotate by hand. Never holds a secret value. */
export interface Task {
  id: string;
  kind: TaskKind;
  title: string;
  /** What to do, in order. */
  steps: string[];
  due: Timestamp;
  project?: string;
  /** The vendor's page where the step is done. */
  link?: Link;
}

export interface Tasks {
  items: Task[];
}

export interface HealthRequest extends ReadRequest {
  /** Only these projects; all projects without it. */
  projects?: string[];
}

export interface HealthEntry {
  project: string;
  env: string;
  health: Health;
  since?: Timestamp;
}

export interface HealthReport {
  items: HealthEntry[];
}

// ---------------------------------------------------------------------------
// secrets

/**
 * Sets a value of an app's own secret, one of those `[secrets]` in its
 * `app.toml` names. The value goes in and never comes out: no reply, error,
 * log line or other op has it.
 */
export interface SetSecretRequest {
  /** The app, as `delivery` names a project. */
  project: string;
  /** One of the organisation's environments, by its name. */
  env: string;
  /** The secret's name in `app.toml`. */
  name: string;
  /**
   * The version this value replaces, 0 for one never set. So a request that
   * comes twice is set once, and `conflict` says that somebody was faster.
   */
  version: number;
  /** Text of at most 32 KiB in UTF-8, not blank; of all control characters only tabs and line ends. */
  value: string;
}

export interface SetSecret {
  /** The version the value has now; at least 1. */
  version: number;
}

/** What is set of one app's own secrets in one environment. */
export interface ListSecretsRequest extends ReadRequest {
  /** The app, as `delivery` names a project. */
  project: string;
  /** One of the organisation's environments, by its name. */
  env: string;
}

/**
 * One secret that the running release asks for. It says nothing of the value:
 * not a part of it, not its length, not a hash.
 */
export interface SecretEntry {
  /** The secret's name in `app.toml`. */
  name: string;
  /** Why the app needs it, as its `app.toml` says. */
  reason: string;
  /** The version `secrets.set` names to replace it: 0 for one never set. */
  version: number;
  /** Since when this version is set. Absent: there is no value now. */
  setAt?: Timestamp;
}

export interface SecretList {
  items: SecretEntry[];
}

// ---------------------------------------------------------------------------
// Reserved: intents, writes through the platform's confirm page. Not served
// yet; no role may call them.

export interface IntentCreateRequest {
  action: string;
  params: Record<string, string | number | boolean>;
}

export interface IntentCreate {
  id: string;
  /** The platform's confirm page for this intent. */
  confirmUrl: string;
  expiresAt: Timestamp;
}

export interface IntentStatusRequest {
  id: string;
}

export type IntentState = "pending" | "confirmed" | "expired" | "failed";

export interface IntentStatus {
  id: string;
  state: IntentState;
}

// ---------------------------------------------------------------------------
// The op map

/** Request and value type of every op, by its id `<cap>.<op>`. */
export interface OpMap {
  "identity.login.begin": { request: LoginBeginRequest; value: LoginBegin };
  "identity.login.complete": { request: LoginCompleteRequest; value: LoginComplete };
  "identity.session.get": { request: SessionGetRequest; value: Session };
  "identity.logout": { request: LogoutRequest; value: Logout };
  "delivery.projects": { request: ProjectsRequest; value: Projects };
  "delivery.project": { request: ProjectRequest; value: Project };
  "delivery.deployments": { request: DeploymentsRequest; value: Deployments };
  "delivery.notices": { request: NoticesRequest; value: Notices };
  "insight.monitoring": { request: MonitoringRequest; value: Monitoring };
  "insight.alerts": { request: AlertsRequest; value: Alerts };
  "insight.tasks": { request: TasksRequest; value: Tasks };
  "insight.health": { request: HealthRequest; value: HealthReport };
  "secrets.set": { request: SetSecretRequest; value: SetSecret };
  "secrets.list": { request: ListSecretsRequest; value: SecretList };
  "identity.intent.create": { request: IntentCreateRequest; value: IntentCreate };
  "identity.intent.status": { request: IntentStatusRequest; value: IntentStatus };
  "delivery.intent.create": { request: IntentCreateRequest; value: IntentCreate };
  "delivery.intent.status": { request: IntentStatusRequest; value: IntentStatus };
  "insight.intent.create": { request: IntentCreateRequest; value: IntentCreate };
  "insight.intent.status": { request: IntentStatusRequest; value: IntentStatus };
  "secrets.intent.create": { request: IntentCreateRequest; value: IntentCreate };
  "secrets.intent.status": { request: IntentStatusRequest; value: IntentStatus };
}

export type OpId = keyof OpMap;
export type RequestOf<Id extends OpId> = OpMap[Id]["request"];
export type ValueOf<Id extends OpId> = OpMap[Id]["value"];
export type ReplyOf<Id extends OpId> = Reply<ValueOf<Id>>;

/**
 * `login`: no session yet. `session`: about the caller's own session.
 * `read`: platform data, cacheable by `rev`. `write`: changes something at
 * once. `intent`: a write through the confirm page (reserved).
 */
export type OpKind = "login" | "session" | "read" | "write" | "intent";

/** `stable`: served. `reserved`: named so nobody takes the name; not served yet. */
export type OpStatus = "stable" | "reserved";

/** One row of `ops.v1.json`. */
export interface OpSpec {
  id: OpId;
  cap: CapabilityName;
  op: string;
  kind: OpKind;
  status: OpStatus;
  /** The call must carry `Lf-Session`. */
  session: boolean;
  /** The request takes `ifRev`, and the reply carries `rev`. */
  ifRev: boolean;
  /** The request takes `after` and `limit`; the reply has `nextCursor`. */
  paged: boolean;
  request: string;
  value: string;
  summary: string;
}

/**
 * `public`: no session needed (sign-in). `session`: any valid session,
 * whatever its roles. `roles`: a valid session holding one of `roles`.
 * `nobody`: refused for everyone (reserved ops). An id without a row is
 * refused too.
 */
export type Access = "public" | "session" | "roles" | "nobody";

/** `org`: the whole organisation. `project` may follow, additively. */
export type Scope = "org";

/** One row of `permissions.v1.json`. */
export interface PermissionRow {
  /** An op id, or a console action `console.<area>.<verb>`. */
  id: string;
  kind: "op" | "action";
  access: Access;
  /** Exactly for `access: "roles"`. */
  roles?: Role[];
  scope: Scope;
  summary: string;
}
