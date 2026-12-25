//! The session cookie, the login cookie, and who a request is for the
//! platform.
//!
//! The browser holds one long cookie, the session handle, and for the
//! minutes of a sign-in a second one, the login id. Neither is a token:
//! both are opaque ids that only `identity` can resolve. The server
//! carries the handle from the cookie to the `Lf-Session` header of a
//! capability call and never anywhere else: not into a log line, a URL, a
//! response body or a `Debug` output.
//!
//! | Cookie | Attributes | Why |
//! |---|---|---|
//! | `__Host-lf_session` | `Path=/; Secure; HttpOnly; SameSite=Strict`, no `Max-Age` | `__Host-` pins it to this origin (no `Domain`, so no sibling host can set or read it); `Strict` keeps it off every cross-site request. The shell is static and needs no cookie, so the return from the login provider works without it. `identity` holds the idle and absolute lifetimes, so the cookie ends with the browser session at the latest |
//! | `__Host-lf_login` | `Path=/; Max-Age=600; Secure; HttpOnly; SameSite=Lax` | must arrive on the top-level redirect back from the login provider, which is cross-site; holds the login id only; deleted by the callback, whatever its outcome |
//!
//! A cookie that appears twice in a request is ambiguous and counts as
//! absent: with the `__Host-` prefix that cannot happen in a browser
//! unless something is wrong.

use axum::http::header::{COOKIE, SET_COOKIE};
use axum::http::{HeaderMap, HeaderValue};

use crate::platform::Caller;
use crate::platform::wire::is_handle;

/// The session cookie's name.
pub const SESSION_COOKIE: &str = "__Host-lf_session";

/// The login cookie's name.
pub const LOGIN_COOKIE: &str = "__Host-lf_login";

/// How long a sign-in may take, in seconds: the login cookie's
/// `Max-Age`.
pub const LOGIN_MAX_AGE_S: u32 = 600;

/// The header the UI sets on a request a person caused (a click, a key),
/// never on a poll. Its only accepted value is `1`. It is forwarded to the
/// capabilities as their `Lf-User-Initiated`, and only such calls extend
/// the session's idle time.
pub const USER_INITIATED_HEADER: &str = "lf-user-initiated";

/// The attributes every cookie of the portal carries.
const BASE: &str = "Path=/; Secure; HttpOnly";

/// `__Host-lf_session=<handle>`, for the answer of a completed sign-in.
/// `None` when `handle` could not be one, so nothing else ever lands in
/// the cookie.
pub fn session_cookie(handle: &str) -> Option<HeaderValue> {
    if !is_handle(handle) {
        return None;
    }
    HeaderValue::from_str(&format!(
        "{SESSION_COOKIE}={handle}; {BASE}; SameSite=Strict"
    ))
    .ok()
}

/// Deletes the session cookie.
pub fn clear_session_cookie() -> HeaderValue {
    HeaderValue::from_static(
        "__Host-lf_session=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict",
    )
}

/// `__Host-lf_login=<login id>`, for the answer that starts a sign-in.
/// `None` when the id holds a byte a cookie value may not, so a login id
/// can never add an attribute to the cookie.
pub fn login_cookie(login_id: &str) -> Option<HeaderValue> {
    if !is_cookie_value(login_id) {
        return None;
    }
    HeaderValue::from_str(&format!(
        "{LOGIN_COOKIE}={login_id}; Path=/; Max-Age={LOGIN_MAX_AGE_S}; Secure; HttpOnly; SameSite=Lax"
    ))
    .ok()
}

/// Deletes the login cookie.
pub fn clear_login_cookie() -> HeaderValue {
    HeaderValue::from_static("__Host-lf_login=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax")
}

/// Adds a `Set-Cookie` line.
pub fn set_cookie(headers: &mut HeaderMap, cookie: HeaderValue) {
    headers.append(SET_COOKIE, cookie);
}

/// RFC 6265's `cookie-octet`s, 1 to 512 of them: printable ASCII without
/// space, `"`, `,`, `;` and `\`.
pub fn is_cookie_value(value: &str) -> bool {
    (1..=512).contains(&value.len())
        && value
            .bytes()
            .all(|b| (0x21..=0x7e).contains(&b) && !matches!(b, b'"' | b',' | b';' | b'\\'))
}

/// The value of cookie `name`, if the request carries it exactly once
/// across all its `Cookie` headers. Pairs are split on the raw bytes, so
/// one pair that is not ASCII (another host of the parent domain may set
/// such a cookie) is skipped alone and does not hide the others.
///
/// Around a pair only space and tab are left out (RFC 6265, `OWS`). Any
/// other blank belongs to the name: a browser holds `\u{2000}__Host-x` to
/// none of the rules of `__Host-x`, so here it must not become that name.
pub fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    let mut values = headers
        .get_all(COOKIE)
        .iter()
        .flat_map(|header| header.as_bytes().split(|b| *b == b';'))
        .filter_map(|pair| std::str::from_utf8(pair).ok())
        .filter_map(|pair| pair.trim_matches([' ', '\t']).split_once('='))
        .filter(|(key, _)| *key == name)
        .map(|(_, value)| value);
    match (values.next(), values.next()) {
        (Some(value), None) => Some(value.to_owned()),
        _ => None,
    }
}

/// The session handle from the cookie, if it is well formed. A malformed
/// one is treated as none: it was not set by this portal.
pub fn session_handle(headers: &HeaderMap) -> Option<String> {
    cookie(headers, SESSION_COOKIE).filter(|handle| is_handle(handle))
}

/// The login id from the login cookie, if it is well formed.
pub fn login_id(headers: &HeaderMap) -> Option<String> {
    cookie(headers, LOGIN_COOKIE).filter(|id| is_cookie_value(id))
}

/// Whether the UI marked the request as caused by a person:
/// `Lf-User-Initiated: 1`, exactly once.
pub fn user_initiated(headers: &HeaderMap) -> bool {
    let mut values = headers.get_all(USER_INITIATED_HEADER).iter();
    matches!((values.next(), values.next()), (Some(value), None) if value == "1")
}

/// Who an `/api` request is for the capabilities: its session handle, its
/// id, and the user-initiated marker as the UI sent it.
pub fn caller(headers: &HeaderMap, request_id: &str) -> Caller {
    Caller {
        session: session_handle(headers),
        request_id: request_id.to_owned(),
        user_initiated: user_initiated(headers),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_cookies(lines: &[&str]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for line in lines {
            headers.append(COOKIE, HeaderValue::from_str(line).unwrap());
        }
        headers
    }

    #[test]
    fn a_cookie_is_found_once_or_not_at_all() {
        let h = with_cookies(&["a=1; __Host-lf_session=abc; b=2"]);
        assert_eq!(cookie(&h, SESSION_COOKIE).as_deref(), Some("abc"));
        let h = with_cookies(&["a=1", "__Host-lf_login=xyz"]);
        assert_eq!(cookie(&h, LOGIN_COOKIE).as_deref(), Some("xyz"));
        // Twice, in one header or across two: ambiguous.
        let h = with_cookies(&["__Host-lf_login=x; __Host-lf_login=y"]);
        assert_eq!(cookie(&h, LOGIN_COOKIE), None);
        let h = with_cookies(&["__Host-lf_login=x", "__Host-lf_login=x"]);
        assert_eq!(cookie(&h, LOGIN_COOKIE), None);
        // A pair that is not ASCII hides nothing else.
        let mut h = HeaderMap::new();
        h.insert(
            COOKIE,
            HeaderValue::from_bytes(b"junk=\xc3\xa9; __Host-lf_session=fx-default-owner-0001")
                .unwrap(),
        );
        assert_eq!(session_handle(&h).as_deref(), Some("fx-default-owner-0001"));
        // Neither is a blank that is not space or tab left out of a name.
        for blank in [
            "\u{a0}", "\u{85}", "\u{1680}", "\u{2000}", "\u{2028}", "\u{3000}",
        ] {
            for name in [
                format!("{blank}__Host-lf_session"),
                format!(" {blank} __Host-lf_session"),
                format!("__Host-lf_session{blank}"),
            ] {
                let mut h = HeaderMap::new();
                let line = format!("a=1; {name}=fx-default-owner-0001");
                h.insert(COOKIE, HeaderValue::from_bytes(line.as_bytes()).unwrap());
                assert_eq!(session_handle(&h), None, "{name:?}");
                // Nor does it hide the real one.
                let line = format!("{line};\t__Host-lf_session=fx-default-owner-0002");
                h.insert(COOKIE, HeaderValue::from_bytes(line.as_bytes()).unwrap());
                assert_eq!(session_handle(&h).as_deref(), Some("fx-default-owner-0002"));
            }
        }
        // A name without the prefix is another cookie.
        let h = with_cookies(&["lf_session=abcdefghijklmnop"]);
        assert_eq!(session_handle(&h), None);
    }

    #[test]
    fn a_malformed_handle_counts_as_none() {
        for value in ["short", "has space in it 1234", "abc$defghijklmnopq", ""] {
            let h = with_cookies(&[&format!("__Host-lf_session={value}")]);
            assert_eq!(session_handle(&h), None, "{value:?}");
        }
        let h = with_cookies(&["__Host-lf_session=fx-default-owner-0001"]);
        assert_eq!(session_handle(&h).as_deref(), Some("fx-default-owner-0001"));
    }

    #[test]
    fn no_login_id_can_add_an_attribute() {
        for bad in ["x;Domain=example.com", "x,y", "a\"b", "a\\b", "a b", ""] {
            assert_eq!(login_cookie(bad), None, "{bad:?}");
        }
        assert!(login_cookie(&"x".repeat(512)).is_some());
        assert_eq!(login_cookie(&"x".repeat(513)), None);
        assert_eq!(session_cookie("x;SameSite=None-0123456789"), None);
    }

    #[test]
    fn the_marker_is_exactly_one_1() {
        let mut h = HeaderMap::new();
        assert!(!user_initiated(&h));
        h.insert(USER_INITIATED_HEADER, HeaderValue::from_static("true"));
        assert!(!user_initiated(&h));
        h.insert(USER_INITIATED_HEADER, HeaderValue::from_static("1"));
        assert!(user_initiated(&h));
        h.append(USER_INITIATED_HEADER, HeaderValue::from_static("1"));
        assert!(!user_initiated(&h));
    }

    #[test]
    fn the_caller_carries_the_cookie_and_the_marker() {
        let mut h = with_cookies(&["__Host-lf_session=fx-default-owner-0001"]);
        h.insert(USER_INITIATED_HEADER, HeaderValue::from_static("1"));
        let c = caller(&h, "id");
        assert_eq!(c.session.as_deref(), Some("fx-default-owner-0001"));
        assert!(c.user_initiated);
        assert_eq!(c.request_id, "id");
        assert!(!format!("{c:?}").contains("owner-0001"));
    }
}
