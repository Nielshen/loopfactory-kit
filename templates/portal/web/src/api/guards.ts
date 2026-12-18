/**
 * Guards for every answer under `/api/v1`: each checks a body that
 * `Response.json()` gave as `unknown` against its generated type in
 * `api/gen`, and is the one way a body becomes typed. A guard never throws.
 *
 * Tolerant readers: an unknown field passes, so the component can add a
 * field within v1 and an open tab of the previous build keeps working.
 * Refused at any depth: an own key `__proto__`, `constructor` or
 * `prototype`; a missing field the type requires; a wrong type; a string
 * outside a closed list; `null` where the type has none (the component
 * leaves an absent optional field out, it never sends `null`).
 *
 * `obj` takes a guard for every key of its type, optional ones included,
 * and `oneOf` a record of every value of its union: a field or a value the
 * Rust type gains and a guard lacks does not compile.
 */
import type * as A from '@/api/gen';

/** Narrows an unknown value to `T`, or says no. */
export type Guard<T> = (value: unknown) => value is T;

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

/** A plain JSON object without a key that is never allowed. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => !FORBIDDEN.has(key))
  );
}

const str: Guard<string> = (v): v is string => typeof v === 'string';
const num: Guard<number> = (v): v is number => typeof v === 'number' && Number.isFinite(v);
const bool: Guard<boolean> = (v): v is boolean => typeof v === 'boolean';
const nul: Guard<null> = (v): v is null => v === null;

function lit<const T extends string>(value: T): Guard<T> {
  return (v): v is T => v === value;
}

/** One of a closed list of strings, given as the keys of a record. */
function oneOf<T extends string>(values: Record<T, 0>): Guard<T> {
  const known = new Set<unknown>(Object.keys(values));
  return (v): v is T => known.has(v);
}

function opt<T>(guard: Guard<T>): Guard<T | undefined> {
  return (v): v is T | undefined => v === undefined || guard(v);
}

function arr<T>(guard: Guard<T>): Guard<T[]> {
  return (v): v is T[] => Array.isArray(v) && v.every(guard);
}

function dict<T>(guard: Guard<T>): Guard<Record<string, T>> {
  return (v): v is Record<string, T> => isRecord(v) && Object.values(v).every(guard);
}

function either<L, R>(left: Guard<L>, right: Guard<R>): Guard<L | R> {
  return (v): v is L | R => left(v) || right(v);
}

/** A guard per key of `T`; an optional key's guard must accept `undefined`. */
type Shape<T> = { [K in keyof Required<T>]: Guard<T[K]> };

function obj<T>(shape: Shape<T>): Guard<T> {
  const entries: [string, Guard<unknown>][] = Object.entries(shape);
  return (v): v is T =>
    isRecord(v) && entries.every(([key, guard]) => guard(Object.hasOwn(v, key) ? v[key] : undefined));
}

// ---------------------------------------------------------------------------
// Shared pieces

const errorCode = oneOf<A.ErrorCode>({
  unauthenticated: 0,
  forbidden: 0,
  'not-found': 0,
  invalid: 0,
  conflict: 0,
  'rate-limited': 0,
  timeout: 0,
  unavailable: 0,
  internal: 0,
  gone: 0,
});
const health = oneOf<A.Health>({ ok: 0, warn: 0, bad: 0, off: 0, unknown: 0 });
const severity = oneOf<A.AlertSeverity>({ info: 0, warn: 0, bad: 0 });
const alertState = oneOf<A.AlertState>({ pending: 0, firing: 0, resolved: 0 });
const outcome = oneOf<A.DeploymentOutcome>({ succeeded: 0, failed: 0, progressing: 0, 'rolled-back': 0 });

const actor = obj<A.Actor>({ id: str, kind: oneOf<A.ActorKind>({ human: 0, agent: 0 }), name: str });
const actorRef = obj<A.ActorRef>({ id: str, name: str });
const link = obj<A.Link>({ label: str, url: str });
const anchor = obj<A.Anchor>({ channel: str, message: opt(str) });
const version = obj<A.Version>({ digest: str, commit: opt(str), title: opt(str), ref: opt(str) });

// ---------------------------------------------------------------------------
// Answers, one per route of `api/routes.ts`, and the error envelope

export const errorEnvelope = obj<A.ErrorEnvelope>({
  error: obj<A.ErrorBody>({ code: errorCode, message: str, fields: opt(dict(str)), requestId: str }),
});

export const session = obj<A.Session>({
  user: obj<A.User>({ id: str, name: str, loginName: str }),
  organisation: obj<A.Organisation>({ id: str, name: str }),
  roles: arr(oneOf<A.Role>({ owner: 0, admin: 0, entwickler: 0, lesen: 0, 'platform-admin': 0 })),
  features: arr(str),
  permissions: arr(str),
  poll: obj<A.PollHints>({ focusedMs: num, visibleMs: num, hiddenMs: num }),
  build: str,
  expiresAt: str,
  idleExpiresAt: str,
});

const sectionState = oneOf<A.SectionState>({ ok: 0, stale: 0, unavailable: 0 });

export const pulse = obj<A.Pulse>({
  cursor: str,
  build: str,
  offen: obj<A.OffenCounts>({ mine: num, others: num, rev: str }),
  channels: arr(obj<A.ChannelPulse>({ id: str, lastSeq: opt(str), unread: num, waiting: bool })),
  revs: obj<A.PulseRevs>({ glance: opt(str), projects: opt(str) }),
  sections: obj<A.Sections>({ chat: sectionState, delivery: sectionState, insight: sectionState }),
  pollMs: num,
});

export const glance = obj<A.Glance>({
  projects: arr(obj<A.ProjectHealth>({ id: str, name: str, health, env: opt(str) })),
  health: obj<A.HealthCounts>({ ok: num, warn: num, bad: num, off: num, unknown: num }),
  alerts: obj<A.GlanceAlerts>({
    open: num,
    worst: opt(
      obj<A.WorstAlert>({ id: str, title: str, severity, project: opt(str), env: opt(str), since: str }),
    ),
  }),
  deploys: obj<A.GlanceDeploys>({ today: num, failed: num }),
  tasks: obj<A.GlanceTasks>({ due: num, overdue: num }),
});

const itemSource: Guard<A.ItemSource> = either(
  either(
    obj<Extract<A.ItemSource, { type: 'alert' }>>({
      type: lit('alert'),
      alert: str,
      severity,
      state: alertState,
      env: opt(str),
    }),
    obj<Extract<A.ItemSource, { type: 'task' }>>({
      type: lit('task'),
      task: str,
      kind: oneOf<A.TaskKind>({
        'secret-rotation-due': 0,
        'secret-rotation-overdue': 0,
        'secret-exception-recheck': 0,
      }),
      due: str,
    }),
  ),
  obj<Extract<A.ItemSource, { type: 'mention' }>>({ type: lit('mention'), channel: str, message: str }),
);

export const offen = obj<A.OffenPage>({
  items: arr(
    obj<A.BallItem>({
      id: str,
      source: itemSource,
      reason: oneOf<A.Reason>({ firing: 0, due: 0, overdue: 0, mentioned: 0, reopened: 0 }),
      title: str,
      holder: actor,
      mine: bool,
      from: opt(actor),
      projects: arr(str),
      at: str,
      doneTitle: str,
      choices: arr(obj<A.Choice>({ id: str, label: str, recommended: bool })),
      actions: arr(oneOf<A.OffenAction>({ done: 0, ignore: 0, choose: 0 })),
      anchor: opt(anchor),
      link: opt(link),
    }),
  ),
  nextCursor: opt(str),
});

export const offenAction = obj<A.OffenActionAccepted>({ actionId: str, item: str });

export const channels = obj<A.ChannelList>({
  items: arr(
    obj<A.Channel>({
      id: str,
      kind: oneOf<A.ChannelKind>({ project: 0, general: 0 }),
      name: str,
      project: opt(str),
      lastSeq: opt(str),
      readSeq: opt(str),
      unread: num,
    }),
  ),
});

const messageBody: Guard<A.MessageBody> = either(
  either(
    obj<Extract<A.MessageBody, { type: 'text' }>>({ type: lit('text'), text: str, mentions: arr(str) }),
    obj<Extract<A.MessageBody, { type: 'deploy' }>>({
      type: lit('deploy'),
      project: str,
      env: str,
      outcome,
      title: str,
      commit: opt(str),
    }),
  ),
  obj<Extract<A.MessageBody, { type: 'alert' }>>({
    type: lit('alert'),
    alert: str,
    severity,
    state: alertState,
    title: str,
    env: opt(str),
    link: opt(link),
  }),
);

export const message = obj<A.Message>({
  id: str,
  channel: str,
  seq: str,
  author: actor,
  at: str,
  replyTo: opt(str),
  replies: num,
  body: messageBody,
});

export const messages = obj<A.MessagePage>({ items: arr(message), nextCursor: opt(str) });

export const readCursor = obj<A.ReadCursor>({ channel: str, seq: str });

export const project = obj<A.Project>({
  id: str,
  kind: oneOf<A.ProjectKind>({ app: 0, platform: 0 }),
  name: str,
  health,
  environments: arr(
    obj<A.Environment>({
      name: str,
      kind: oneOf<A.EnvironmentKind>({ sandbox: 0, dev: 0, prod: 0 }),
      health,
      status: obj<A.WorkloadStatus>({ ready: bool, reason: opt(str) }),
      version: opt(version),
      deployedAt: opt(str),
      behindDev: opt(num),
      url: opt(str),
      expiresAt: opt(str),
    }),
  ),
  links: arr(link),
});

export const projects = obj<A.ProjectList>({ items: arr(project) });

const panelName = oneOf<A.PanelName>({ http_rate: 0, http_5xx_rate: 0, http_p95: 0, host_memory: 0 });

export const monitoring = obj<A.Monitoring>({
  panels: arr(
    obj<A.Panel>({
      name: panelName,
      unit: oneOf<A.PanelUnit>({ 'per-second': 0, ratio: 0, seconds: 0, bytes: 0 }),
      start: str,
      stepSeconds: num,
      values: arr(either(num, nul)),
    }),
  ),
  alerts: arr(
    obj<A.Alert>({
      id: str,
      rule: str,
      severity,
      state: alertState,
      title: str,
      summary: opt(str),
      project: opt(str),
      env: opt(str),
      since: str,
      resolvedAt: opt(str),
      silenced: bool,
      panel: opt(panelName),
    }),
  ),
});

export const deployments = obj<A.DeploymentPage>({
  items: arr(
    obj<A.Deployment>({
      id: str,
      project: str,
      env: str,
      at: str,
      outcome,
      version,
      by: opt(actorRef),
    }),
  ),
  nextCursor: opt(str),
});

export const intentCreated = obj<A.IntentCreated>({ id: str, confirmUrl: str, expiresAt: str });

export const intentStatus = obj<A.IntentStatus>({
  id: str,
  state: oneOf<A.IntentState>({ pending: 0, confirmed: 0, expired: 0, failed: 0 }),
});

export const logout = obj<A.LogoutAnswer>({ endSessionUrl: opt(str) });
