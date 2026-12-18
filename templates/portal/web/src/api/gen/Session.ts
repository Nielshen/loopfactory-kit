// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Organisation } from "./Organisation";
import type { PollHints } from "./PollHints";
import type { Role } from "./Role";
import type { Timestamp } from "./Timestamp";
import type { User } from "./User";

/**
 * Who is signed in, what the console may show them, and how often to
 * poll.
 */
export type Session = { user: User, organisation: Organisation, roles: Array<Role>, 
/**
 * Screens that have a source, such as `chat`, `offen`, `projects`,
 * `monitoring`. A screen not listed is hidden.
 */
features: Array<string>, 
/**
 * Every op and console action the roles allow, as `permissions.v1.json`
 * names them. For hiding only: the capability decides.
 */
permissions: Array<string>, poll: PollHints, 
/**
 * The component's build, as in the `Lf-Build` header.
 */
build: string, expiresAt: Timestamp, idleExpiresAt: Timestamp, };
