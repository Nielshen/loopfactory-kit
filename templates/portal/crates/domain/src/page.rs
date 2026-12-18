//! Paging by cursor: the one source of the page limits.
//!
//! The browser's `/api/v1` (`portal-api`'s `DEFAULT_LIMIT` and
//! `MAX_LIMIT`) and the capability protocol (`ops.v1.json`'s `page`, the
//! component's `PAGE_DEFAULT_LIMIT` and `PAGE_MAX_LIMIT`) re-export these
//! two numbers, so a page the browser may ask for is always one a
//! capability serves. Cursors are opaque: whoever answers a page makes its
//! `nextCursor`, and the caller passes it back unchanged.

/// A page's size when the request names none.
pub const DEFAULT_LIMIT: u32 = 50;

/// The largest page a request may ask for.
pub const MAX_LIMIT: u32 = 100;

const _: () = assert!(
    DEFAULT_LIMIT >= 1 && DEFAULT_LIMIT <= MAX_LIMIT,
    "the default page size lies in 1..=MAX_LIMIT"
);

/// The size of the page a request asked for: [`DEFAULT_LIMIT`] when it
/// named none, `None` when it named 0 or more than [`MAX_LIMIT`].
pub const fn limit(requested: Option<u32>) -> Option<u32> {
    match requested {
        None => Some(DEFAULT_LIMIT),
        Some(limit) if limit >= 1 && limit <= MAX_LIMIT => Some(limit),
        Some(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_limit_is_one_to_the_maximum_with_a_default() {
        assert_eq!(limit(None), Some(DEFAULT_LIMIT));
        assert_eq!(limit(Some(1)), Some(1));
        assert_eq!(limit(Some(MAX_LIMIT)), Some(MAX_LIMIT));
        assert_eq!(limit(Some(0)), None);
        assert_eq!(limit(Some(MAX_LIMIT + 1)), None);
        assert_eq!(limit(Some(u32::MAX)), None);
    }
}
