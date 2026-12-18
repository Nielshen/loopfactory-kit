//! The frontend's files, embedded at build time by `build.rs` from
//! `web/dist`.
//!
//! Each file is embedded once. A text file the frontend build compressed
//! (`web/scripts/compress.ts` writes `<file>.gz` beside it) is embedded as
//! its gzip only, under the original's path and content type; the static
//! files inflate it for the rare client that does not accept gzip. Source
//! maps are never embedded.

use std::borrow::Cow;
use std::io::Read as _;

use flate2::bufread::GzDecoder;

/// How an embedded body is encoded.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Encoding {
    /// The file's own bytes.
    Identity,
    /// The file's bytes, gzip-compressed.
    Gzip,
}

impl Encoding {
    /// The `Content-Encoding` the body is served with as it is stored.
    pub const fn content_encoding(self) -> Option<&'static str> {
        match self {
            Self::Identity => None,
            Self::Gzip => Some("gzip"),
        }
    }
}

/// One embedded file.
#[derive(Debug, Clone, Copy)]
pub struct Asset {
    /// The URL path, starting with `/`.
    pub path: &'static str,
    /// The `Content-Type` it is served with: the original file's, also
    /// when the body is compressed.
    pub content_type: &'static str,
    /// The file's bytes as stored: see `encoding`.
    pub body: &'static [u8],
    /// How `body` is encoded.
    pub encoding: Encoding,
}

/// A stored gzip body that does not inflate: a broken build.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InflateError;

impl Asset {
    /// The file's own bytes: the body as it is, or inflated when it is
    /// gzip.
    pub fn decoded(&self) -> Result<Cow<'static, [u8]>, InflateError> {
        match self.encoding {
            Encoding::Identity => Ok(Cow::Borrowed(self.body)),
            Encoding::Gzip => inflate(self.body).map(Cow::Owned),
        }
    }
}

/// Inflates one gzip member; anything after it, or a truncated or corrupt
/// stream, is an error.
fn inflate(gzip: &[u8]) -> Result<Vec<u8>, InflateError> {
    let mut decoder = GzDecoder::new(gzip);
    let mut out = Vec::with_capacity(gzip.len().saturating_mul(4));
    decoder
        .read_to_end(&mut out)
        .map_err(|_corrupt| InflateError)?;
    if decoder.into_inner().is_empty() {
        Ok(out)
    } else {
        Err(InflateError)
    }
}

include!(concat!(env!("OUT_DIR"), "/assets.rs"));
