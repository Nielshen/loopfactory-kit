//! The security headers every response carries, and the style nonce.
//!
//! The content security policy allows no inline script and no inline
//! style. Radix UI's scroll lock injects one `<style>` element whose text
//! depends on the scrollbar width, so no hash fits: it gets a nonce, fresh
//! per response. The frame writes the nonce into this header and the
//! static files write it into `index.html`'s
//! `<meta name="lf-style-nonce">`, which `web/public/theme.js` hands to
//! Radix (`react-style-singleton` reads `__webpack_nonce__` through
//! `get-nonce`). `index.html` is therefore never cached.

use axum::http::header::CONTENT_SECURITY_POLICY;
use axum::http::{HeaderMap, HeaderName, HeaderValue};

use crate::Ambient;
use crate::ambient::NoRandomness;

/// What `index.html` holds where the nonce goes.
pub const NONCE_PLACEHOLDER: &str = "__LF_STYLE_NONCE__";

/// The fixed headers, beside the content security policy.
pub const FIXED_HEADERS: [(&str, &str); 6] = [
    ("cross-origin-opener-policy", "same-origin"),
    ("cross-origin-resource-policy", "same-origin"),
    (
        "permissions-policy",
        "geolocation=(), camera=(), microphone=(), payment=(), usb=()",
    ),
    ("referrer-policy", "strict-origin-when-cross-origin"),
    ("x-content-type-options", "nosniff"),
    ("x-frame-options", "DENY"),
];

/// A fresh nonce for the one injected `<style>`: 128 random bits as 32
/// hexadecimal digits, valid in a CSP `nonce-source`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StyleNonce(String);

impl StyleNonce {
    /// A new nonce from the host's secure randomness, or none at all.
    pub fn generate<H: Ambient + ?Sized>(host: &H) -> Result<Self, NoRandomness> {
        let mut bytes = [0u8; 16];
        host.fill_random(&mut bytes)?;
        let hex = bytes.iter().flat_map(|byte| hex(*byte)).collect();
        Ok(Self(hex))
    }

    /// The nonce as text.
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// The content security policy of a response. Everything from the
/// portal's own origin only; images also as `data:` URLs, which Vite
/// inlines for small files; Trusted Types required for script sinks. A
/// portal that uploads straight to an object store adds the store's
/// origin to `connect-src` here. Without a nonce (the host had no
/// randomness, and the answer is an error) `style-src` is `'self'` only.
pub fn content_security_policy(nonce: Option<&StyleNonce>) -> String {
    let nonce = nonce.map_or_else(String::new, |nonce| format!(" 'nonce-{}'", nonce.as_str()));
    format!(
        "default-src 'none'; script-src 'self'; style-src 'self'{nonce}; \
         img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; \
         base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; \
         require-trusted-types-for 'script'; trusted-types default"
    )
}

/// Sets every security header, replacing what a handler set.
pub fn apply(headers: &mut HeaderMap, nonce: Option<&StyleNonce>) {
    if let Ok(csp) = HeaderValue::from_str(&content_security_policy(nonce)) {
        headers.insert(CONTENT_SECURITY_POLICY, csp);
    }
    for (name, value) in FIXED_HEADERS {
        headers.insert(
            HeaderName::from_static(name),
            HeaderValue::from_static(value),
        );
    }
}

/// `byte` as two lowercase hexadecimal digits.
pub(crate) fn hex(byte: u8) -> [char; 2] {
    // Both nibbles are below 16, so `from_digit` always has a digit.
    [byte >> 4, byte & 0x0f].map(|nibble| char::from_digit(u32::from(nibble), 16).unwrap_or('0'))
}
