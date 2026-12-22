//! The one place that builds log lines: a JSON line per request on the
//! host's log, with allow-listed fields only, and one per event of the
//! server itself ([`event`]).
//!
//! A request's line holds `ts`, `level`, `event`, `requestId`, `method`, `route` (the
//! template, never the raw path), `status`, `durationMs`, for an error its
//! `code`, `cause` and, when a capability call failed, its `op`, and
//! `inboundRequestId` when the request came with an `X-Request-Id` in UUID
//! form (checked, so no client text gets in). It never holds a cookie, any
//! other header, the query, a body, a config value or a host's or a
//! capability's error text: the types below have no field that could
//! carry one, `cause` is a `&'static str`, and `op` is made of the op
//! table's own names.

use std::sync::Arc;
use std::{fmt, panic};

use axum::http::Method;
use portal_api::ErrorCode;
use serde::{Serialize, Serializer};

use crate::Ambient;
use crate::platform::wire::OpSpec;

/// A capability op, such as `delivery.projects`, from the op table: its
/// two names are `&'static str`, so nothing else can be written here.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Op {
    capability: &'static str,
    op: &'static str,
}

impl Op {
    /// The op of `spec`.
    pub fn of(spec: &OpSpec) -> Self {
        Self {
            capability: spec.cap.as_str(),
            op: spec.op,
        }
    }
}

impl fmt::Display for Op {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}", self.capability, self.op)
    }
}

impl Serialize for Op {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

/// What the request frame knows when it answers.
#[derive(Debug, Clone, Copy)]
pub struct RequestOutcome<'a> {
    /// The request's id.
    pub request_id: &'a str,
    /// The inbound `X-Request-Id`, if it was a UUID: client-supplied, so
    /// only for joining with the Gateway's log.
    pub inbound_request_id: Option<&'a str>,
    /// The request's method; any other than the standard ones is `other`.
    pub method: &'a Method,
    /// The matched route's template, or `fallback`.
    pub route: &'a str,
    /// The response's status.
    pub status: u16,
    /// From the first read of the clock to the answer.
    pub duration_ms: u64,
    /// The error code of an error response.
    pub code: Option<ErrorCode>,
    /// Why, for the log only: a fixed name such as `settings.origin`.
    pub cause: Option<&'static str>,
    /// The capability op that failed, if one did.
    pub op: Option<Op>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Line<'a> {
    ts: String,
    level: &'static str,
    event: &'static str,
    request_id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    inbound_request_id: Option<&'a str>,
    method: &'static str,
    route: &'a str,
    status: u16,
    duration_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<ErrorCode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cause: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    op: Option<Op>,
}

/// How much an event matters.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    /// Worth knowing.
    Info,
    /// Something is wrong.
    Error,
}

/// Writes the line of something that happened outside a request, such as
/// `nats.disconnected`: its time, its level and its fixed name.
pub fn event<H: Ambient + ?Sized>(host: &H, level: Level, event: &'static str) {
    write_event(host, level, event, None);
}

/// The same with a detail the server itself wrote, such as the name of a
/// missing variable. Never a value, a host's text or a client's.
pub fn event_with<H: Ambient + ?Sized>(host: &H, level: Level, event: &'static str, detail: &str) {
    write_event(host, level, event, Some(detail));
}

/// From now on logs where a panic happened, on any thread, as a line like
/// every other. Not its message: that can hold a value.
pub fn panics<H: Ambient>(host: Arc<H>) {
    panic::set_hook(Box::new(move |info| {
        let place = info.location().map_or_else(
            || "unknown".to_owned(),
            |place| format!("{}:{}", place.file(), place.line()),
        );
        event_with(&*host, Level::Error, "server.panic", &place);
    }));
}

#[derive(Serialize)]
struct EventLine<'a> {
    ts: String,
    level: Level,
    event: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<&'a str>,
}

fn write_event<H: Ambient + ?Sized>(
    host: &H,
    level: Level,
    event: &'static str,
    detail: Option<&str>,
) {
    let line = EventLine {
        ts: rfc3339_ms(host.now_unix_ms()),
        level,
        event,
        detail,
    };
    if let Ok(line) = serde_json::to_string(&line) {
        host.log(&line);
    }
}

/// Writes the line of one request: `error` for a 5xx, else `info`.
pub fn request<H: Ambient + ?Sized>(host: &H, outcome: &RequestOutcome<'_>) {
    let line = Line {
        ts: rfc3339_ms(host.now_unix_ms()),
        level: if outcome.status >= 500 {
            "error"
        } else {
            "info"
        },
        event: "request",
        request_id: outcome.request_id,
        inbound_request_id: outcome.inbound_request_id,
        method: method_name(outcome.method),
        route: outcome.route,
        status: outcome.status,
        duration_ms: outcome.duration_ms,
        code: outcome.code,
        cause: outcome.cause,
        op: outcome.op,
    };
    // Serialising these fields cannot fail; if it ever did, the line is
    // lost, not the response.
    if let Ok(line) = serde_json::to_string(&line) {
        host.log(&line);
    }
}

fn method_name(method: &Method) -> &'static str {
    match *method {
        Method::GET => "GET",
        Method::HEAD => "HEAD",
        Method::POST => "POST",
        Method::PUT => "PUT",
        Method::PATCH => "PATCH",
        Method::DELETE => "DELETE",
        Method::OPTIONS => "OPTIONS",
        _ => "other",
    }
}

/// `2026-12-18T09:30:00.250Z` from milliseconds since the Unix epoch.
pub fn rfc3339_ms(unix_ms: u64) -> String {
    let secs = unix_ms / 1000;
    let (days, secs_of_day) = (secs / 86_400, secs % 86_400);
    // Days to a civil date, after Howard Hinnant's `civil_from_days`.
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + u64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        secs_of_day / 3600,
        secs_of_day % 3600 / 60,
        secs_of_day % 60,
        unix_ms % 1000
    )
}

#[cfg(test)]
mod tests {
    use super::rfc3339_ms;

    #[test]
    fn timestamps_are_rfc3339_utc_with_milliseconds() {
        assert_eq!(rfc3339_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(rfc3339_ms(951_782_400_000), "2000-02-29T00:00:00.000Z");
        assert_eq!(rfc3339_ms(1_797_586_200_250), "2026-12-18T09:30:00.250Z");
        assert_eq!(rfc3339_ms(1_798_761_599_999), "2026-12-31T23:59:59.999Z");
        assert_eq!(rfc3339_ms(4_107_542_400_000), "2100-03-01T00:00:00.000Z");
    }
}
