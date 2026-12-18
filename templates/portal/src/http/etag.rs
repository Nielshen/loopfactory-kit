//! Entity tags from the capabilities' revisions, and `304 Not Modified`.
//!
//! A read op of a capability answers a `rev`; a route's `ETag` is made of
//! the build and the revisions its answer was composed from:
//!
//! ```text
//! "<build>.<rev>"                   a route on one read op
//! "<build>.<part>.<part>…"          a route composed of several (glance)
//! ```
//!
//! Each part is percent-encoded so that `"`, `,`, `.`, `%` and `\` never
//! appear raw: the tag stays one valid `entity-tag`, splits back into its
//! parts, and survives the comma-separated list of `If-None-Match`. The
//! build is part of the tag because the component composes the answer: a
//! new build may answer the same revisions differently, so it must not
//! confirm an old build's body.
//!
//! A route on one read op passes the revision of a matching
//! `If-None-Match` to the capability as `ifRev`; when the capability
//! answers `notModified`, the route answers `304` without building a
//! body. A composed route compares its tag after the calls (see
//! `routes::glance`).

use axum::body::Body;
use axum::http::header::{CACHE_CONTROL, ETAG, IF_NONE_MATCH};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::Response;

use crate::settings::BUILD;

/// The `Cache-Control` of an answer with an `ETag`: the browser keeps it
/// for this user only and revalidates it every time.
pub const CACHE_REVALIDATE_PRIVATE: &str = "private, no-cache";

/// The longest `If-None-Match` the component reads; a longer one is
/// ignored, so a client cannot make it decode much.
const IF_NONE_MATCH_MAX: usize = 4096;

/// An entity tag of this build, as it goes into the `ETag` header.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ETag(String);

impl ETag {
    /// The tag of an answer made from `parts`, usually revisions. `None`
    /// stands for a source that gave no revision (one the caller may not
    /// read, say), and is an empty part.
    pub fn of(parts: &[Option<&str>]) -> Self {
        let mut tag = String::from("\"");
        encode_into(&mut tag, BUILD);
        for part in parts {
            tag.push('.');
            encode_into(&mut tag, part.unwrap_or_default());
        }
        tag.push('"');
        Self(tag)
    }

    /// The tag of a route on one read op.
    pub fn of_rev(rev: &str) -> Self {
        Self::of(&[Some(rev)])
    }

    /// The tag as it is on the wire, quotes included.
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Whether a tag of the request's `If-None-Match` equals this one, by
    /// the weak comparison that `If-None-Match` uses.
    pub fn matches(&self, headers: &HeaderMap) -> bool {
        candidates(headers).any(|opaque| opaque == self.opaque())
    }

    /// `"…"` without the quotes.
    fn opaque(&self) -> &str {
        self.0
            .strip_prefix('"')
            .and_then(|rest| rest.strip_suffix('"'))
            .unwrap_or_default()
    }
}

/// The revision to pass as `ifRev`: the one of the first tag in
/// `If-None-Match` that this build made for a route on one read op.
pub fn if_rev(headers: &HeaderMap) -> Option<String> {
    candidates(headers).find_map(|opaque| {
        let mut parts = opaque.split('.').map(decode);
        match (parts.next(), parts.next(), parts.next()) {
            (Some(Some(build)), Some(Some(rev)), None) if build == BUILD && !rev.is_empty() => {
                Some(rev)
            }
            _ => None,
        }
    })
}

/// Sets `ETag` and the private, revalidating `Cache-Control` on an
/// answer. A tag the header cannot carry is left out, and so is the
/// caching: the frame then sets `no-store`.
pub fn tag(response: &mut Response, etag: &ETag) {
    if let Ok(value) = HeaderValue::from_str(etag.as_str()) {
        let headers = response.headers_mut();
        headers.insert(ETAG, value);
        headers.insert(
            CACHE_CONTROL,
            HeaderValue::from_static(CACHE_REVALIDATE_PRIVATE),
        );
    }
}

/// `304 Not Modified` with the tag, and no body.
pub fn not_modified(etag: &ETag) -> Response {
    let mut response = Response::new(Body::empty());
    *response.status_mut() = StatusCode::NOT_MODIFIED;
    tag(&mut response, etag);
    response
}

/// The opaque parts of every entity tag in `If-None-Match`, weak ones
/// included; `*` and anything malformed are skipped.
fn candidates(headers: &HeaderMap) -> impl Iterator<Item = &str> {
    headers
        .get_all(IF_NONE_MATCH)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .filter(|value| value.len() <= IF_NONE_MATCH_MAX)
        .flat_map(|value| value.split(','))
        .filter_map(|tag| {
            let tag = tag.trim();
            let tag = tag.strip_prefix("W/").unwrap_or(tag);
            tag.strip_prefix('"')?.strip_suffix('"')
        })
}

/// Whether a byte stands for itself in a part.
fn plain(byte: u8) -> bool {
    (0x21..=0x7e).contains(&byte) && !matches!(byte, b'"' | b'%' | b',' | b'.' | b'\\')
}

fn encode_into(out: &mut String, part: &str) {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    for byte in part.bytes() {
        if plain(byte) {
            out.push(char::from(byte));
        } else {
            out.push('%');
            for nibble in [byte >> 4, byte & 0x0f] {
                out.push(HEX.get(usize::from(nibble)).map_or('0', |b| char::from(*b)));
            }
        }
    }
}

/// A part back as it was; `None` for anything [`encode_into`] would not
/// have written.
fn decode(part: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(part.len());
    let mut rest = part.bytes();
    while let Some(byte) = rest.next() {
        if byte == b'%' {
            let high = hex(rest.next()?)?;
            let low = hex(rest.next()?)?;
            let decoded = (high << 4) | low;
            if plain(decoded) {
                return None;
            }
            bytes.push(decoded);
        } else if plain(byte) {
            bytes.push(byte);
        } else {
            return None;
        }
    }
    String::from_utf8(bytes).ok()
}

fn hex(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asking(values: &[&str]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for value in values {
            headers.append(IF_NONE_MATCH, HeaderValue::from_str(value).unwrap());
        }
        headers
    }

    #[test]
    fn a_tag_round_trips_any_revision() {
        for rev in [
            "41",
            "fx-default-projects-1",
            "a.b",
            "\"q\"",
            "%2E",
            "a,b",
            "\\",
            "~!",
        ] {
            let etag = ETag::of_rev(rev);
            assert!(HeaderValue::from_str(etag.as_str()).is_ok(), "{rev}");
            assert_eq!(etag.as_str().matches('"').count(), 2, "{rev}");
            assert!(!etag.as_str().contains(','), "{rev}");
            assert_eq!(if_rev(&asking(&[etag.as_str()])).as_deref(), Some(rev));
            assert!(etag.matches(&asking(&[etag.as_str()])));
        }
    }

    #[test]
    fn a_tag_names_the_build() {
        assert_eq!(ETag::of_rev("41").as_str(), format!("\"{BUILD}.41\""));
        // Another build's tag, or one of several parts, is no ifRev.
        assert_eq!(if_rev(&asking(&["\"other-build.41\""])), None);
        let composed = ETag::of(&[Some("1"), None, Some("3")]);
        assert_eq!(composed.as_str(), format!("\"{BUILD}.1..3\""));
        assert_eq!(if_rev(&asking(&[composed.as_str()])), None);
        assert!(composed.matches(&asking(&[composed.as_str()])));
    }

    #[test]
    fn if_none_match_is_a_list_of_weak_or_strong_tags() {
        let etag = ETag::of_rev("7");
        let list = format!("\"nope\", W/{}, *", etag.as_str());
        assert!(etag.matches(&asking(&[&list])));
        assert_eq!(if_rev(&asking(&[&list])).as_deref(), Some("7"));
        assert!(etag.matches(&asking(&["\"x\"", etag.as_str()])));
        for other in ["*", "", "7", "\"7\"", &format!("\"{BUILD}.8\"")] {
            assert!(!etag.matches(&asking(&[other])), "{other:?}");
        }
        assert!(!etag.matches(&HeaderMap::new()));
    }

    #[test]
    fn a_malformed_or_overlong_tag_gives_no_rev() {
        for bad in [
            format!("\"{BUILD}.\""),
            format!("\"{BUILD}.%4\""),
            format!("\"{BUILD}.%41\""),
            format!("\"{BUILD}.%2e\""),
            format!("\"{BUILD}.a.b\""),
            format!("{BUILD}.41"),
        ] {
            assert_eq!(if_rev(&asking(&[&bad])), None, "{bad}");
        }
        let long = format!("\"{BUILD}.{}\"", "x".repeat(IF_NONE_MATCH_MAX));
        assert_eq!(if_rev(&asking(&[&long])), None);
    }

    #[test]
    fn not_modified_has_the_tag_and_no_body() {
        let etag = ETag::of_rev("41");
        let response = not_modified(&etag);
        assert_eq!(response.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(response.headers()[ETAG], etag.as_str());
        assert_eq!(response.headers()[CACHE_CONTROL], CACHE_REVALIDATE_PRIVATE);
    }
}
