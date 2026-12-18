//! The request id: always a new UUID v7 of the portal's own. It goes on the
//! response (`Lf-Request-Id`), into the error envelope, into the log line,
//! and later onto every bus call.
//!
//! An inbound `X-Request-Id` is never adopted: a client can set it, so it
//! could pick or replay another request's id and blur the log. When it is
//! a UUID, the log line carries it as `inboundRequestId`, next to the
//! portal's own, to join the line with the Gateway's access log. Adopting
//! it would be safe only behind a Gateway that overwrites the header on
//! every edge request (Envoy: `preserve_external_request_id: false`); that
//! needs a setting saying so, and none exists.
//!
//! Without secure randomness there is no id: the frame answers 500 with
//! [`RequestId::NONE`].

use axum::http::HeaderMap;

use crate::Ambient;
use crate::ambient::NoRandomness;

/// The header a client or the Gateway may set; logged, never adopted.
pub const INBOUND_HEADER: &str = "x-request-id";
/// The header the portal answers with.
pub const RESPONSE_HEADER: &str = "lf-request-id";

/// A request's id: a UUID in canonical lower-case form, safe in a header
/// and a log line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequestId(String);

impl RequestId {
    /// The nil UUID: the id of a request the host had no randomness for.
    /// Never a real request's id, so it cannot be mistaken for one.
    pub const NONE: &'static str = "00000000-0000-0000-0000-000000000000";

    /// A new UUID v7: the wall clock's milliseconds, then random bits.
    pub fn new_v7<H: Ambient + ?Sized>(host: &H) -> Result<Self, NoRandomness> {
        let mut random = [0u8; 10];
        host.fill_random(&mut random)?;
        Ok(Self(uuid_v7(host.now_unix_ms(), random)))
    }

    /// The id of a request that could not get one: [`Self::NONE`].
    pub fn none() -> Self {
        Self(Self::NONE.to_owned())
    }

    /// The id as text.
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// The inbound `X-Request-Id` in lower case, if it is a UUID; for the log
/// only.
pub fn inbound(headers: &HeaderMap) -> Option<String> {
    headers
        .get(INBOUND_HEADER)
        .and_then(|value| value.to_str().ok())
        .filter(|value| is_uuid(value))
        .map(str::to_ascii_lowercase)
}

/// RFC 9562's layout: 48 bits of Unix milliseconds, the version 7, 12
/// random bits, the variant `10`, 62 random bits.
fn uuid_v7(unix_ms: u64, random: [u8; 10]) -> String {
    let [_, _, m0, m1, m2, m3, m4, m5] = unix_ms.to_be_bytes();
    let [r0, r1, r2, r3, r4, r5, r6, r7, r8, r9] = random;
    let bytes = [
        m0,
        m1,
        m2,
        m3,
        m4,
        m5,
        0x70 | (r0 & 0x0f),
        r1,
        0x80 | (r2 & 0x3f),
        r3,
        r4,
        r5,
        r6,
        r7,
        r8,
        r9,
    ];
    let mut out = String::with_capacity(36);
    for (i, byte) in bytes.iter().enumerate() {
        if matches!(i, 4 | 6 | 8 | 10) {
            out.push('-');
        }
        out.extend([byte >> 4, byte & 0x0f].map(hex_digit));
    }
    out
}

/// A nibble (`0..16`) as a lowercase hexadecimal digit.
fn hex_digit(nibble: u8) -> char {
    char::from_digit(u32::from(nibble), 16).unwrap_or('0')
}

/// `8-4-4-4-12` hexadecimal digits, any case.
pub fn is_uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_v7_id_has_the_time_version_and_variant() {
        let id = uuid_v7(0x0190_a0b1_c2d3, [0xff; 10]);
        assert_eq!(id, "0190a0b1-c2d3-7fff-bfff-ffffffffffff");
        let id = uuid_v7(0x0190_a0b1_c2d3, [0; 10]);
        assert_eq!(id, "0190a0b1-c2d3-7000-8000-000000000000");
        assert!(is_uuid(&id));
    }

    #[test]
    fn only_uuids_pass() {
        assert!(is_uuid("0190A0B1-C2D3-7E4F-8A5B-6C7D8E9F0A1B"));
        for bad in [
            "",
            "0190a0b1c2d37e4f8a5b6c7d8e9f0a1b",
            "0190a0b1-c2d3-7e4f-8a5b-6c7d8e9f0a1",
            "0190a0b1-c2d3-7e4f-8a5b-6c7d8e9f0a1bb",
            "0190a0b1-c2d3-7e4f-8a5b-6c7d8e9f0a1g",
            "0190a0b1-c2d3-7e4f-8a5b\n6c7d8e9f0a1b",
        ] {
            assert!(!is_uuid(bad), "{bad:?}");
        }
    }
}
