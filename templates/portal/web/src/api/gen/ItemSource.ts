// @generated from crates/api/src by crates/api/tests/generate.rs.
// Do not edit: change the Rust type, then run
// `API_GEN=write cargo test -p portal-api --test generate`.
import type { AlertId } from "./AlertId";
import type { AlertSeverity } from "./AlertSeverity";
import type { AlertState } from "./AlertState";
import type { ChannelId } from "./ChannelId";
import type { MessageId } from "./MessageId";
import type { TaskId } from "./TaskId";
import type { TaskKind } from "./TaskKind";
import type { Timestamp } from "./Timestamp";

/**
 * Where an item comes from, with what the row needs of its source.
 */
export type ItemSource = { "type": "alert", alert: AlertId, severity: AlertSeverity, state: AlertState, env?: string, } | { "type": "task", task: TaskId, kind: TaskKind, due: Timestamp, } | { "type": "mention", channel: ChannelId, message: MessageId, };
