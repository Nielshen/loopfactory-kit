//! The cursor helper of every paged route.
//!
//! A page is asked for with `after`, an opaque cursor, and `limit`, from 1
//! to [`MAX_LIMIT`] with [`DEFAULT_LIMIT`] when absent (AIP-158's shape;
//! the numbers come from `portal_domain::page`, as the capability
//! protocol's do). The portal neither reads nor makes a cursor: it passes
//! the browser's `after` to the capability unchanged, and the capability's
//! `nextCursor` back to the browser unchanged, once it is a cursor the
//! API takes back. An absent `nextCursor` is the last page, with one
//! exception: a chat page read with `after`, or the newest one, always
//! carries the sequence of its newest message, even when it is the last
//! page (`portal_api::MessagePage`), so that a client can move past a
//! message it drops as unknown.

use std::collections::BTreeMap;

use portal_api::{Cursor, ErrorCode, is_cursor};
use portal_domain::page::{self, DEFAULT_LIMIT, MAX_LIMIT};

use super::error::ApiError;

/// One page asked for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    /// The `nextCursor` of the previous page, as the browser sent it.
    pub after: Option<String>,
    /// How many items at most.
    pub limit: u32,
}

impl Page {
    /// The page of a query's `after` and `limit`; `invalid` with the field
    /// named for a limit out of range or a cursor the API never hands
    /// out.
    pub fn of(after: Option<&Cursor>, limit: Option<u32>) -> Result<Self, ApiError> {
        let Some(limit) = page::limit(limit) else {
            return Err(invalid("limit", "a limit is 1 to 100"));
        };
        let after = after.map(Cursor::as_str);
        if after.is_some_and(|after| !is_cursor(after)) {
            return Err(invalid("after", "not a cursor"));
        }
        Ok(Self {
            after: after.map(str::to_owned),
            limit,
        })
    }

    /// The first page, of [`DEFAULT_LIMIT`] items.
    pub fn first() -> Self {
        Self {
            after: None,
            limit: DEFAULT_LIMIT,
        }
    }

    /// The first page of the most items a page may have.
    pub fn largest() -> Self {
        Self {
            after: None,
            limit: MAX_LIMIT,
        }
    }
}

/// A capability's `nextCursor` as the browser gets it. `Err` for one the
/// API would refuse when it came back: the capability broke the protocol.
pub fn next_cursor(next: Option<String>) -> Result<Option<Cursor>, ApiError> {
    match next {
        None => Ok(None),
        Some(next) if is_cursor(&next) => Ok(Some(Cursor(next))),
        Some(_) => Err(ApiError::new(ErrorCode::Unavailable, "unavailable")
            .with_status(axum::http::StatusCode::BAD_GATEWAY)
            .with_cause("platform.cursor")),
    }
}

fn invalid(field: &str, why: &str) -> ApiError {
    ApiError::new(ErrorCode::Invalid, "invalid request")
        .with_fields(BTreeMap::from([(field.to_owned(), why.to_owned())]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_takes_a_limit_from_one_to_the_maximum() {
        assert_eq!(Page::of(None, None).unwrap(), Page::first());
        assert_eq!(Page::of(None, Some(MAX_LIMIT)).unwrap(), Page::largest());
        for bad in [0, MAX_LIMIT + 1] {
            let error = Page::of(None, Some(bad)).unwrap_err();
            assert_eq!(error.code(), ErrorCode::Invalid);
        }
    }

    #[test]
    fn a_cursor_passes_through_unchanged() {
        let cursor = Cursor::from("eyJ0IjoxfQ==");
        let page = Page::of(Some(&cursor), Some(7)).unwrap();
        assert_eq!(page.after.as_deref(), Some("eyJ0IjoxfQ=="));
        assert_eq!(page.limit, 7);
        assert!(Page::of(Some(&Cursor::from("a b")), None).is_err());
        assert_eq!(
            next_cursor(Some("fx-deploys-2".into())).unwrap(),
            Some(Cursor::from("fx-deploys-2"))
        );
        assert_eq!(next_cursor(None).unwrap(), None);
        let broken = next_cursor(Some("x".repeat(513))).unwrap_err();
        assert_eq!(broken.status().as_u16(), 502);
    }
}
