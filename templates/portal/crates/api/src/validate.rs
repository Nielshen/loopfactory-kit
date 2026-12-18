//! The checks of the inputs that `garde`'s own rules cannot express. Each
//! is a plain function, so that a handler and a test can call it too.

use std::collections::BTreeMap;

use garde::Error;

use crate::ids::{ChoiceId, Cursor, MessageId, Seq};

/// A page's size when the request names none.
pub const DEFAULT_LIMIT: u32 = 50;
/// The largest page a request may ask for.
pub const MAX_LIMIT: u32 = 100;

/// The longest message, in characters.
pub(crate) const TEXT_MAX: usize = 4000;
/// The longest cursor a client may send back.
const CURSOR_MAX: usize = 256;
/// The longest id: what the platform and the component create stays well
/// below it.
const ID_MAX: usize = 128;
/// The longest environment name: a DNS label.
const ENV_MAX: usize = 63;
/// The most digits a sequence has: 2^64 has 20.
const SEQ_MAX: usize = 20;
/// The most parameters an intent carries, and the longest value.
const PARAMS_MAX: usize = 20;
const PARAM_VALUE_MAX: usize = 1000;

/// An opaque cursor: 1 to 256 visible ASCII characters.
pub(crate) fn cursor(value: &Option<Cursor>, _: &()) -> garde::Result {
    let Some(value) = value else { return Ok(()) };
    let value = value.as_str();
    if value.is_empty() || value.len() > CURSOR_MAX {
        return Err(Error::new("a cursor has 1 to 256 characters"));
    }
    if !value.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err(Error::new("a cursor is visible ASCII"));
    }
    Ok(())
}

/// A sequence: decimal digits without a leading zero, at most 20.
pub(crate) fn seq(value: &Seq, _: &()) -> garde::Result {
    let value = value.as_str();
    let digits = !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit());
    if !digits || value.len() > SEQ_MAX || (value.len() > 1 && value.starts_with('0')) {
        return Err(Error::new("a sequence is a decimal number"));
    }
    Ok(())
}

/// [`seq`], when present.
pub(crate) fn optional_seq(value: &Option<Seq>, ctx: &()) -> garde::Result {
    value.as_ref().map_or(Ok(()), |value| seq(value, ctx))
}

/// An id token: 1 to 128 of `A-Z a-z 0-9 . _ : -`.
pub(crate) fn id(value: &str, _: &()) -> garde::Result {
    token(value, ID_MAX, "an id")
}

/// [`id`] for a message, when present.
pub(crate) fn optional_message(value: &Option<MessageId>, ctx: &()) -> garde::Result {
    value
        .as_ref()
        .map_or(Ok(()), |value| id(value.as_str(), ctx))
}

/// [`id`] for a choice, when present.
pub(crate) fn optional_choice(value: &Option<ChoiceId>, ctx: &()) -> garde::Result {
    value
        .as_ref()
        .map_or(Ok(()), |value| id(value.as_str(), ctx))
}

/// An environment name: a token of at most 63 characters, such as `prod`
/// or `pr-141`.
pub(crate) fn env(value: &str, _: &()) -> garde::Result {
    token(value, ENV_MAX, "an environment")
}

/// [`env`], when present.
pub(crate) fn optional_env(value: &Option<String>, ctx: &()) -> garde::Result {
    value.as_ref().map_or(Ok(()), |value| env(value, ctx))
}

/// Text a person writes: not blank, and no control character other than
/// a line break or a tab.
pub(crate) fn text(value: &str, _: &()) -> garde::Result {
    if value.trim().is_empty() {
        return Err(Error::new("the text is empty"));
    }
    if value
        .chars()
        .any(|c| c.is_control() && c != '\n' && c != '\t')
    {
        return Err(Error::new("the text holds a control character"));
    }
    Ok(())
}

/// An intent's parameters: at most 20, each key an id, each value at most
/// 1000 characters of text.
pub(crate) fn params(value: &BTreeMap<String, String>, ctx: &()) -> garde::Result {
    if value.len() > PARAMS_MAX {
        return Err(Error::new("at most 20 parameters"));
    }
    for (key, item) in value {
        id(key, ctx)?;
        if item.chars().count() > PARAM_VALUE_MAX || item.chars().any(char::is_control) {
            return Err(Error::new(format!(
                "the parameter {key} is too long or holds a control character"
            )));
        }
    }
    Ok(())
}

fn token(value: &str, max: usize, what: &str) -> garde::Result {
    let allowed =
        |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b':' | b'-');
    if value.is_empty() || value.len() > max || !value.bytes().all(allowed) {
        return Err(Error::new(format!(
            "{what} is 1 to {max} of A-Z, a-z, 0-9, '.', '_', ':', '-'"
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sequence_is_canonical_decimal() {
        for good in ["0", "1", "812", "18446744073709551615"] {
            assert!(seq(&Seq::from(good), &()).is_ok(), "{good}");
        }
        for bad in ["", "01", "-1", "1.5", "1e3", "123456789012345678901", " 1"] {
            assert!(seq(&Seq::from(bad), &()).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_cursor_is_visible_ascii_of_bounded_length() {
        assert!(cursor(&None, &()).is_ok());
        assert!(cursor(&Some(Cursor::from("fx-deploys-2")), &()).is_ok());
        assert!(cursor(&Some(Cursor::from("eyJ0IjoxfQ==")), &()).is_ok());
        for bad in [String::new(), "a b".into(), "ä".into(), "x".repeat(257)] {
            assert!(cursor(&Some(Cursor(bad.clone())), &()).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn ids_and_environments_are_tokens() {
        assert!(id("0190a0b1-c2d3-7e4f-8a5b-6c7d8e9f0a1b", &()).is_ok());
        assert!(env("pr-141", &()).is_ok());
        for bad in ["", "a/b", "a b", "../x", "ä"] {
            assert!(id(bad, &()).is_err(), "{bad:?}");
        }
        assert!(env(&"x".repeat(64), &()).is_err());
        assert!(id(&"x".repeat(129), &()).is_err());
    }

    #[test]
    fn text_is_not_blank_and_has_no_control_characters() {
        assert!(text("Hallo\nzweite Zeile\tmit Tab", &()).is_ok());
        for bad in ["", "  \n", "a\u{0}b", "a\u{1b}[31m"] {
            assert!(text(bad, &()).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn intent_parameters_are_bounded() {
        let ok = BTreeMap::from([("project".to_owned(), "shop".to_owned())]);
        assert!(params(&ok, &()).is_ok());
        let many: BTreeMap<String, String> =
            (0..21).map(|i| (format!("k{i}"), "v".to_owned())).collect();
        assert!(params(&many, &()).is_err());
        let bad_key = BTreeMap::from([("a b".to_owned(), "v".to_owned())]);
        assert!(params(&bad_key, &()).is_err());
        let long = BTreeMap::from([("k".to_owned(), "x".repeat(1001))]);
        assert!(params(&long, &()).is_err());
    }
}
