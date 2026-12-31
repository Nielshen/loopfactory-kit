/**
 * Decoders for every answer under `/api/v1`: `decode(decoder, body)` turns
 * a body that `Response.json()` gave as `unknown` into its generated type of
 * `api/gen`, or says no. It never throws. The rules are in `README.md`:
 *
 * - The whole body is scanned once, at any depth and under unknown fields
 *   too, for an own key `__proto__`, `constructor` or `prototype`; one of
 *   them refuses the body.
 * - Tolerant reader: an addition within v1 is not an error. An unknown
 *   field is left out of the result. An unknown value of a display enum
 *   becomes its fallback (an unknown health is `unknown`). A list element
 *   whose type, action, role or other matched value is unknown is dropped.
 *   Each fallback and drop is a `Note` in the result, never silent.
 * - Refused: a missing required field, a wrong type, a count that is not
 *   a whole number from 0 to 2^32 - 1, `null` where the type has none.
 *
 * `obj` takes a decoder for every key of its type, optional ones included,
 * and `oneOf` a record of every value of its union: a field or a value the
 * Rust type gains and a decoder lacks does not compile.
 */
import type * as A from '@/api/gen';

const INVALID: unique symbol = Symbol('invalid');
/** A value of a later build that this one cannot show: its list drops it. */
const UNKNOWN: unique symbol = Symbol('unknown');

/** A value outside v1 as this build knows it, and what became of it. */
export interface Note {
  /** Such as `items.3.source.type`. */
  readonly path: string;
  /** `fallback`: replaced by a known value; `unknown`: found; `dropped`: its list element left out. */
  readonly kind: 'fallback' | 'unknown' | 'dropped';
  readonly value: string;
}

interface Ctx {
  readonly at: (string | number)[];
  readonly notes: Note[];
  /** Where the first refusal was. */
  failed?: string;
}

export type Decoder<T> = (value: unknown, ctx: Ctx) => T | typeof INVALID | typeof UNKNOWN;

export type Decoded<T> =
  | { readonly ok: true; readonly value: T; readonly notes: readonly Note[] }
  | { readonly ok: false; readonly reason: string };

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

/** An own key that is never allowed, anywhere in `value`. */
export function hasForbiddenKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasForbiddenKey);
  if (typeof value !== 'object' || value === null) return false;
  return Object.entries(value).some(([key, item]) => FORBIDDEN.has(key) || hasForbiddenKey(item));
}

export function decode<T>(decoder: Decoder<T>, value: unknown): Decoded<T> {
  if (hasForbiddenKey(value)) return { ok: false, reason: 'a key that is never allowed' };
  const ctx: Ctx = { at: [], notes: [] };
  const out = decoder(value, ctx);
  if (out === INVALID) return { ok: false, reason: `refused at ${ctx.failed ?? '(root)'}` };
  if (out === UNKNOWN) return { ok: false, reason: 'a value of a later build at the root' };
  return { ok: true, value: out, notes: ctx.notes };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function note(ctx: Ctx, kind: Note['kind'], value: string): void {
  ctx.notes.push({ path: ctx.at.join('.'), kind, value });
}

/** Decodes `value` at `key` of the current path; records where it was refused first. */
function at<T>(ctx: Ctx, key: string | number, decoder: Decoder<T>, value: unknown): T | typeof INVALID | typeof UNKNOWN {
  ctx.at.push(key);
  const out = decoder(value, ctx);
  if (out === INVALID) ctx.failed ??= ctx.at.join('.');
  ctx.at.pop();
  return out;
}

const str: Decoder<string> = (v) => (typeof v === 'string' ? v : INVALID);
const bool: Decoder<boolean> = (v) => (typeof v === 'boolean' ? v : INVALID);
/** A measurement: any finite number. */
const real: Decoder<number> = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : INVALID);
/** A count, as Rust's `u32`: a whole number from 0 to 2^32 - 1. */
const count: Decoder<number> = (v) =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffff_ffff ? v : INVALID;
/** A count of at least 1, such as a step. */
const positive: Decoder<number> = (v, ctx) => (v === 0 ? INVALID : count(v, ctx));

/** The shortest interval a poller accepts from the server. */
export const MIN_INTERVAL_MS = 1000;

/** An interval in milliseconds: a count, raised to `MIN_INTERVAL_MS` so that no poller spins. */
const interval: Decoder<number> = (v, ctx) => {
  const ms = count(v, ctx);
  if (typeof ms !== 'number' || ms >= MIN_INTERVAL_MS) return ms;
  note(ctx, 'fallback', String(ms));
  return MIN_INTERVAL_MS;
};

function tag<const T extends string>(value: T): Decoder<T> {
  return (v) => (v === value ? value : INVALID);
}

/**
 * One of a closed list of strings, given as the keys of a record. An
 * unknown string becomes `fallback` where the value is only shown, and is
 * UNKNOWN otherwise, for its list to drop.
 */
function oneOf<T extends string>(values: Record<T, 0>, fallback?: T): Decoder<T> {
  const known = new Set<unknown>(Object.keys(values));
  const isKnown = (v: unknown): v is T => known.has(v);
  return (v, ctx) => {
    if (isKnown(v)) return v;
    if (typeof v !== 'string') return INVALID;
    note(ctx, fallback === undefined ? 'unknown' : 'fallback', v);
    return fallback ?? UNKNOWN;
  };
}

function opt<T>(decoder: Decoder<T>): Decoder<T | undefined> {
  return (v, ctx) => (v === undefined ? undefined : decoder(v, ctx));
}

/** Optional, and absent when its value is of a later build. */
function maybe<T>(decoder: Decoder<T>): Decoder<T | undefined> {
  return (v, ctx) => {
    const out = opt(decoder)(v, ctx);
    return out === UNKNOWN ? undefined : out;
  };
}

function nullable<T>(decoder: Decoder<T>): Decoder<T | null> {
  return (v, ctx) => (v === null ? null : decoder(v, ctx));
}

/** A list; an element of a later build is dropped, and noted. */
function arr<T>(decoder: Decoder<T>): Decoder<T[]> {
  return (v, ctx) => {
    if (!Array.isArray(v)) return INVALID;
    const out: T[] = [];
    for (const [index, item] of v.entries()) {
      const element = at(ctx, index, decoder, item);
      if (element === INVALID) return INVALID;
      if (element === UNKNOWN) {
        ctx.at.push(index);
        note(ctx, 'dropped', '');
        ctx.at.pop();
      } else out.push(element);
    }
    return out;
  };
}

function dict<T>(decoder: Decoder<T>): Decoder<Record<string, T>> {
  return (v, ctx) => {
    if (!isRecord(v)) return INVALID;
    const out: Record<string, T> = {};
    for (const [key, item] of Object.entries(v)) {
      const value = at(ctx, key, decoder, item);
      if (value === INVALID || value === UNKNOWN) return INVALID;
      out[key] = value;
    }
    return out;
  };
}

/** A decoder per key of `T`; an optional key's decoder must allow `undefined`. */
type Shape<T> = { [K in keyof Required<T>]: Decoder<T[K]> };

function obj<T>(shape: Shape<T>): Decoder<T> {
  const entries: [string, Decoder<unknown>][] = Object.entries(shape);
  return (v, ctx) => {
    if (!isRecord(v)) return INVALID;
    const out: Record<string, unknown> = {};
    for (const [key, decoder] of entries) {
      const value = at(ctx, key, decoder, Object.hasOwn(v, key) ? v[key] : undefined);
      if (value === INVALID || value === UNKNOWN) return value;
      if (value !== undefined) out[key] = value;
    }
    // The one cast of `api/`: every key of `T` was decoded by its own decoder above.
    return out as T;
  };
}

/** An internally tagged union on `type`; an unknown tag is UNKNOWN. */
function tagged<T extends { type: string }>(variants: { [K in T['type']]: Decoder<Extract<T, { type: K }>> }): Decoder<T> {
  const table = new Map<unknown, Decoder<T>>(Object.entries<Decoder<T>>(variants));
  return (v, ctx) => {
    const type = isRecord(v) ? v['type'] : undefined;
    if (typeof type !== 'string') return INVALID;
    const decoder = table.get(type);
    if (decoder !== undefined) return decoder(v, ctx);
    ctx.at.push('type');
    note(ctx, 'unknown', type);
    ctx.at.pop();
    return UNKNOWN;
  };
}

// ---------------------------------------------------------------------------
// Shared pieces. Fallbacks: the most neutral value a screen can show.

const health = oneOf<A.Health>({ ok: 0, warn: 0, bad: 0, off: 0, unknown: 0 }, 'unknown');
/** An unknown severity asks for attention rather than hiding as `info`. */
const severity = oneOf<A.AlertSeverity>({ info: 0, warn: 0, bad: 0 }, 'warn');
const alertState = oneOf<A.AlertState>({ pending: 0, firing: 0, resolved: 0 }, 'pending');
const outcome = oneOf<A.DeploymentOutcome>(
  { succeeded: 0, failed: 0, progressing: 0, 'rolled-back': 0 },
  'progressing',
);

const actor = obj<A.Actor>({ id: str, kind: oneOf<A.ActorKind>({ human: 0, agent: 0 }, 'agent'), name: str });
const actorRef = obj<A.ActorRef>({ id: str, name: str });
const link = obj<A.Link>({ label: str, url: str });
const anchor = obj<A.Anchor>({ channel: str, message: opt(str) });
const version = obj<A.Version>({ digest: str, commit: opt(str), title: opt(str), ref: opt(str) });
const site = obj<A.Site>({ commit: str, title: opt(str), ref: opt(str) });

// ---------------------------------------------------------------------------
// Answers, one per route of `api/routes.ts`, and the error envelope

/** Strict on the code: an unknown one refuses the envelope, and the client falls back to the status. */
export const errorEnvelope = obj<A.ErrorEnvelope>({
  error: obj<A.ErrorBody>({
    code: oneOf<A.ErrorCode>({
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
    }),
    message: str,
    fields: opt(dict(str)),
    requestId: str,
  }),
});

/** An unknown role is dropped: it grants nothing. */
export const session = obj<A.Session>({
  user: obj<A.User>({ id: str, name: str, loginName: str }),
  organisation: obj<A.Organisation>({ id: str, name: str }),
  roles: arr(oneOf<A.Role>({ owner: 0, admin: 0, entwickler: 0, lesen: 0, 'platform-admin': 0 })),
  features: arr(str),
  permissions: arr(str),
  poll: obj<A.PollHints>({ focusedMs: interval, visibleMs: interval, hiddenMs: interval }),
  build: str,
  expiresAt: str,
  idleExpiresAt: str,
});

const sectionState = oneOf<A.SectionState>({ ok: 0, stale: 0, unavailable: 0 }, 'stale');

export const pulse = obj<A.Pulse>({
  cursor: str,
  build: str,
  offen: obj<A.OffenCounts>({ mine: count, others: count, rev: str }),
  channels: arr(obj<A.ChannelPulse>({ id: str, lastSeq: opt(str), unread: count, waiting: bool })),
  revs: obj<A.PulseRevs>({ glance: opt(str), projects: opt(str) }),
  sections: obj<A.Sections>({ chat: sectionState, delivery: sectionState, insight: sectionState }),
  pollMs: interval,
});

export const glance = obj<A.Glance>({
  projects: arr(obj<A.ProjectHealth>({ id: str, name: str, health, env: opt(str) })),
  health: obj<A.HealthCounts>({ ok: count, warn: count, bad: count, off: count, unknown: count }),
  alerts: obj<A.GlanceAlerts>({
    open: count,
    worst: opt(
      obj<A.WorstAlert>({ id: str, title: str, severity, project: opt(str), env: opt(str), since: str }),
    ),
  }),
  deploys: obj<A.GlanceDeploys>({ today: count, failed: count }),
  tasks: obj<A.GlanceTasks>({ due: count, overdue: count }),
});

/** An item of an unknown source, task kind or reason is dropped; an unknown action leaves the item. */
export const offen = obj<A.OffenPage>({
  items: arr(
    obj<A.BallItem>({
      id: str,
      source: tagged<A.ItemSource>({
        alert: obj({ type: tag('alert'), alert: str, severity, state: alertState, env: opt(str) }),
        task: obj({
          type: tag('task'),
          task: str,
          kind: oneOf<A.TaskKind>({
            'secret-rotation-due': 0,
            'secret-rotation-overdue': 0,
            'secret-exception-recheck': 0,
          }),
          due: str,
        }),
        mention: obj({ type: tag('mention'), channel: str, message: str }),
      }),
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
      kind: oneOf<A.ChannelKind>({ project: 0, general: 0 }, 'general'),
      name: str,
      project: opt(str),
      lastSeq: opt(str),
      readSeq: opt(str),
      unread: count,
    }),
  ),
});

/** A message whose body type is unknown is dropped from its page. */
export const message = obj<A.Message>({
  id: str,
  channel: str,
  seq: str,
  author: actor,
  at: str,
  replyTo: opt(str),
  replies: count,
  body: tagged<A.MessageBody>({
    text: obj({ type: tag('text'), text: str, mentions: arr(str) }),
    deploy: obj({ type: tag('deploy'), project: str, env: str, outcome, title: str, commit: opt(str) }),
    alert: obj({
      type: tag('alert'),
      alert: str,
      severity,
      state: alertState,
      title: str,
      env: opt(str),
      link: opt(link),
    }),
  }),
});

export const messages = obj<A.MessagePage>({ items: arr(message), nextCursor: opt(str) });

export const readCursor = obj<A.ReadCursor>({ channel: str, seq: str });

export const project = obj<A.Project>({
  id: str,
  kind: oneOf<A.ProjectKind>({ app: 0, platform: 0 }, 'app'),
  name: str,
  health,
  environments: arr(
    obj<A.Environment>({
      name: str,
      kind: oneOf<A.EnvironmentKind>({ sandbox: 0, dev: 0, prod: 0 }, 'sandbox'),
      health,
      status: obj<A.WorkloadStatus>({ ready: bool, reason: opt(str) }),
      version: opt(version),
      site: opt(site),
      deployedAt: opt(str),
      behindDev: opt(count),
      url: opt(str),
      expiresAt: opt(str),
    }),
  ),
  links: arr(link),
});

export const projects = obj<A.ProjectList>({ items: arr(project) });

const panelName = oneOf<A.PanelName>({ http_rate: 0, http_5xx_rate: 0, http_p95: 0, host_memory: 0 });

/** A panel of an unknown name or unit is dropped; an alert keeps itself and loses an unknown panel. */
export const monitoring = obj<A.Monitoring>({
  panels: arr(
    obj<A.Panel>({
      name: panelName,
      unit: oneOf<A.PanelUnit>({ 'per-second': 0, ratio: 0, seconds: 0, bytes: 0 }),
      start: str,
      stepSeconds: positive,
      values: arr(nullable(real)),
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
      panel: maybe(panelName),
    }),
  ),
});

export const deployments = obj<A.DeploymentPage>({
  items: arr(
    obj<A.Deployment>({ id: str, project: str, env: str, at: str, outcome, version, by: opt(actorRef) }),
  ),
  nextCursor: opt(str),
});

export const intentCreated = obj<A.IntentCreated>({ id: str, confirmUrl: str, expiresAt: str });

export const intentStatus = obj<A.IntentStatus>({
  id: str,
  state: oneOf<A.IntentState>({ pending: 0, confirmed: 0, expired: 0, failed: 0 }, 'pending'),
});

export const secretList = obj<A.SecretList>({
  items: arr(obj<A.SecretEntry>({ name: str, reason: str, version: count, setAt: opt(str) })),
});

export const secretSet = obj<A.SecretSet>({ version: positive });

export const logout = obj<A.LogoutAnswer>({ endSessionUrl: opt(str) });
