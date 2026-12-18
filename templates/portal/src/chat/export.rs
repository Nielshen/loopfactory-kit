//! The export of an organisation's chat history, so that the interim
//! history can move behind the `messaging` capability, or be dropped,
//! without losing what was said.
//!
//! The export walks the stream, not the pages: a page keeps only a
//! channel's newest 200 messages, the stream all of them. It reads
//! positions `after + 1` up to the organisation's last stream sequence in
//! its pulse record ([`PulseRecord::stream`](super::PulseRecord)), at most
//! [`EXPORT_SCAN`] positions and about [`EXPORT_MAX_BYTES`] per page, and
//! keeps the messages on the organisation's subjects (`chat.<org>.…`).
//! One key-value read, then one stream read per position. It is a tool of
//! the owner, never polled; the polled paths still never read the stream.
//!
//! A message the stream lost to its limits is skipped; one this build
//! cannot read is an `unreadable` line, so an export never stops at it. A
//! message whose send was refused after its publish (the id of another
//! sender, say) is in the stream, and so in the export, though no page
//! showed it.

use portal_api::{ChatExportLine, Cursor, Seq};
use portal_domain::chat::token;

use super::page::StoredMessage;
use super::store::{Backoff, ChatStore};
use super::{ChatError, pulse_key};
use crate::kit::{Host, Stream};

/// The most stream positions one page reads.
pub const EXPORT_SCAN: u64 = 500;

/// The bytes of messages after which a page ends early.
pub const EXPORT_MAX_BYTES: usize = 4 * 1024 * 1024;

impl<H: Host, B: Backoff> ChatStore<H, B> {
    /// The organisation's messages after the stream position `after`, as
    /// the export's lines, the last one `next` or `end`.
    pub async fn export(&self, org: &str, after: u64) -> Result<Vec<ChatExportLine>, ChatError> {
        let end = self
            .read::<super::PulseRecord>(&pulse_key(org)?)
            .await?
            .value
            .stream;
        let prefix = format!("chat.{}.", token(org));
        let mut lines = Vec::new();
        let mut bytes = 0;
        let mut seq = after;
        while seq < end && seq - after < EXPORT_SCAN && bytes < EXPORT_MAX_BYTES {
            seq += 1;
            let Some(stored) = self.stream.get(seq).await? else {
                continue;
            };
            let ours = stored
                .subject
                .strip_prefix(&prefix)
                .and_then(|rest| rest.strip_suffix(".msg"))
                .is_some();
            if !ours {
                continue;
            }
            bytes += stored.body.len();
            let stream_seq = Seq(seq.to_string());
            lines.push(
                match serde_json::from_slice::<StoredMessage>(&stored.body) {
                    Ok(message) => ChatExportLine::Message {
                        stream_seq,
                        id: message.id,
                        channel: message.channel,
                        author: message.author,
                        at: message.at,
                        reply_to: message.reply_to,
                        body: message.body,
                    },
                    Err(_) => ChatExportLine::Unreadable { stream_seq },
                },
            );
        }
        lines.push(if seq >= end {
            ChatExportLine::End
        } else {
            ChatExportLine::Next {
                cursor: Cursor(seq.to_string()),
            }
        });
        Ok(lines)
    }
}
