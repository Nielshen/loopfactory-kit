/**
 * The op list and the permission table, read from `v1/ops.v1.json` and
 * `v1/permissions.v1.json`. The JSON files are the source; this module
 * gives them types and the two questions every party asks: which op is
 * this, and may these roles use it.
 */
import opsFile from "../v1/ops.v1.json";
import permissionsFile from "../v1/permissions.v1.json";
import type { ErrorCode, OpId, OpSpec, PermissionRow, Role } from "./types.ts";

/** Every op id, in the order of `ops.v1.json`; a test keeps both equal. */
export const OP_IDS = [
  "identity.login.begin",
  "identity.login.complete",
  "identity.session.get",
  "identity.logout",
  "delivery.projects",
  "delivery.project",
  "delivery.deployments",
  "delivery.notices",
  "insight.monitoring",
  "insight.alerts",
  "insight.tasks",
  "insight.health",
  "secrets.set",
  "secrets.list",
  "identity.intent.create",
  "identity.intent.status",
  "delivery.intent.create",
  "delivery.intent.status",
  "insight.intent.create",
  "insight.intent.status",
  "secrets.intent.create",
  "secrets.intent.status",
] as const satisfies readonly OpId[];

// Fails to compile when `OpMap` has an op that `OP_IDS` lacks.
type Missing = Exclude<OpId, (typeof OP_IDS)[number]>;
const everyOpListed: [Missing] extends [never] ? true : Missing = true;
void everyOpListed;

export const ROLES: readonly Role[] = ["owner", "admin", "entwickler", "lesen", "platform-admin"];

export const ERROR_CODES: readonly ErrorCode[] = [
  "unauthenticated",
  "forbidden",
  "not-found",
  "invalid",
  "conflict",
  "rate-limited",
  "timeout",
  "unavailable",
  "internal",
  "gone",
];

/** The protocol's revision within v1; every additive change raises it. */
export const PROTOCOL_REVISION: number = opsFile.revision;

/** How long a caller waits for a reply before it gives up. */
export const REPLY_WITHIN_MS: number = opsFile.replyWithinMs;

export const PAGE_LIMITS = { default: opsFile.page.defaultLimit, max: opsFile.page.maxLimit } as const;

/** The HTTP status a component answers for a capability's error code. */
export const ERROR_HTTP_STATUS = Object.fromEntries(
  opsFile.errors.map((e) => [e.code, e.httpStatus]),
) as Readonly<Record<ErrorCode, number>>;

export const OPS: readonly OpSpec[] = opsFile.ops as OpSpec[];

const OPS_BY_ID = new Map<string, OpSpec>(OPS.map((spec) => [spec.id, spec]));

export function isOpId(id: string): id is OpId {
  return OPS_BY_ID.has(id);
}

export function opSpec(id: OpId): OpSpec {
  const spec = OPS_BY_ID.get(id);
  if (spec === undefined) throw new Error(`unknown op ${id}`);
  return spec;
}

/** The ops a capability serves today, without the reserved ones. */
export const STABLE_OPS: readonly OpSpec[] = OPS.filter((spec) => spec.status === "stable");

export const PERMISSION_ROWS: readonly PermissionRow[] = permissionsFile.rows as PermissionRow[];

const ROWS_BY_ID = new Map<string, PermissionRow>(PERMISSION_ROWS.map((row) => [row.id, row]));

export function permissionRow(id: string): PermissionRow | undefined {
  return ROWS_BY_ID.get(id);
}

/**
 * Whether a caller may use an op or a console action. `roles` is
 * `undefined` without a session. Deny by default: an id without a row is
 * refused for everyone.
 */
export function allowed(id: string, roles: readonly Role[] | undefined): boolean {
  const row = ROWS_BY_ID.get(id);
  if (row === undefined) return false;
  switch (row.access) {
    case "public":
      return true;
    case "session":
      return roles !== undefined;
    case "roles":
      return roles !== undefined && (row.roles ?? []).some((role) => roles.includes(role));
    default:
      return false;
  }
}

/**
 * What `identity.session.get` lists as `permissions` for these roles:
 * every id the roles allow, in the table's order, without the public ones.
 */
export function permissionsFor(roles: readonly Role[]): string[] {
  return PERMISSION_ROWS.filter((row) => row.access !== "public" && allowed(row.id, roles)).map((row) => row.id);
}
