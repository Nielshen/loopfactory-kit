// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { Actor } from "./Actor";
import type { Anchor } from "./Anchor";
import type { Choice } from "./Choice";
import type { ItemId } from "./ItemId";
import type { ItemSource } from "./ItemSource";
import type { Link } from "./Link";
import type { OffenAction } from "./OffenAction";
import type { ProjectId } from "./ProjectId";
import type { Reason } from "./Reason";
import type { Timestamp } from "./Timestamp";

/**
 * Something that needs a person: what it is, why it is with them, who
 * holds it, what ✓ does, and where it lives.
 */
export type BallItem = { id: ItemId, 
/**
 * What it is; `source.type` is the item's kind.
 */
source: ItemSource, 
/**
 * Why it is with its holder.
 */
reason: Reason, title: string, 
/**
 * Who has the ball now.
 */
holder: Actor, 
/**
 * The ball is with the signed-in user.
 */
mine: boolean, 
/**
 * Who passed the ball, when someone did.
 */
from?: Actor, 
/**
 * The projects it concerns; one finding across projects is one item.
 * Empty: console-wide.
 */
projects: Array<ProjectId>, 
/**
 * When it became open, or open again.
 */
at: Timestamp, 
/**
 * What ✓ does, such as "Ausblenden, bis der Alarm wieder feuert".
 */
doneTitle: string, 
/**
 * Quick answers; picking one settles the item.
 */
choices: Array<Choice>, 
/**
 * The actions the row offers, in this order.
 */
actions: Array<OffenAction>, 
/**
 * Where it is discussed.
 */
anchor?: Anchor, link?: Link, };
