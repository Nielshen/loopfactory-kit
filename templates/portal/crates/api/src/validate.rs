//! The checks of the inputs that `garde`'s own rules cannot express. Each
//! is a plain function, so that a handler and a test can call it too.
//! Where the console protocol has a rule for the same value (cursor,
//! environment, intent), the check is the protocol's, so that a value the
//! portal accepts is one the capability accepts.

use std::collections::BTreeMap;

use garde::Error;

use crate::ids::{ChoiceId, Cursor, MessageId, Seq, UserId};

/// The page limits, from their one source in `portal-domain`, which the
/// server's capability clients use too.
pub use portal_domain::page::{DEFAULT_LIMIT, MAX_LIMIT};

/// The longest message, in characters.
pub(crate) const TEXT_MAX: usize = 4000;
/// The most users one message mentions.
pub(crate) const MENTIONS_MAX: usize = 20;
/// The longest cursor a client may send back: the protocol's cursor
/// token, so a capability's cursor passes through unchanged.
const CURSOR_MAX: usize = 512;
/// The longest id: what the platform and the server create stays well
/// below it.
const ID_MAX: usize = 128;
/// The longest environment name: a DNS label.
const ENV_MAX: usize = 63;
/// The longest name of an app or of its secret.
const APP_NAME_MAX: usize = 32;
/// The longest value of a secret, in bytes of UTF-8.
const SECRET_VALUE_MAX: usize = 32 * 1024;
/// The most digits a sequence has: `u64::MAX` has 20.
const SEQ_MAX: usize = 20;
/// The longest kebab-case code.
const KEBAB_MAX: usize = 64;
/// The most parameters an intent carries, the longest name and value.
const PARAMS_MAX: usize = 50;
const PARAM_NAME_MAX: usize = 64;
const PARAM_VALUE_MAX: usize = 1000;

/// An opaque cursor: 1 to 512 visible ASCII characters.
#[expect(
    clippy::ref_option,
    clippy::trivially_copy_pass_by_ref,
    reason = "garde calls a custom validator as fn(&T, &Context): `&Option<T>` and `&()` are its signature"
)]
pub(crate) fn cursor(value: &Option<Cursor>, _: &()) -> garde::Result {
    let Some(value) = value else { return Ok(()) };
    let value = value.as_str();
    if value.is_empty() || value.len() > CURSOR_MAX {
        return Err(Error::new("a cursor has 1 to 512 characters"));
    }
    if !value.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err(Error::new("a cursor is visible ASCII"));
    }
    Ok(())
}

/// Whether `value` is a cursor the API takes back: for a capability's
/// `nextCursor` before the portal hands it to the browser.
pub fn is_cursor(value: &str) -> bool {
    cursor(&Some(Cursor::from(value)), &()).is_ok()
}

/// A sequence: decimal digits without a leading zero, at most `u64::MAX`
/// (a stream sequence).
#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "garde calls a custom validator as fn(&T, &Context): `&()` is its signature"
)]
pub(crate) fn seq(value: &Seq, _: &()) -> garde::Result {
    let value = value.as_str();
    let digits = !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit());
    let canonical = digits && value.len() <= SEQ_MAX && (value == "0" || !value.starts_with('0'));
    if !canonical || value.parse::<u64>().is_err() {
        return Err(Error::new("a sequence is a decimal number up to 2^64 - 1"));
    }
    Ok(())
}

/// [`seq`], when present.
#[expect(
    clippy::ref_option,
    clippy::trivially_copy_pass_by_ref,
    reason = "garde calls a custom validator as fn(&T, &Context): `&Option<T>` and `&()` are its signature"
)]
pub(crate) fn optional_seq(value: &Option<Seq>, ctx: &()) -> garde::Result {
    value.as_ref().map_or(Ok(()), |value| seq(value, ctx))
}

/// An id token: 1 to 128 of `A-Z a-z 0-9 . _ : -`.
#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "garde calls a custom validator as fn(&T, &Context): `&()` is its signature"
)]
pub(crate) fn id(value: &str, _: &()) -> garde::Result {
    let allowed =
        |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b':' | b'-');
    if value.is_empty() || value.len() > ID_MAX || !value.bytes().all(allowed) {
        return Err(Error::new(
            "an id is 1 to 128 of A-Z, a-z, 0-9, '.', '_', ':', '-'",
        ));
    }
    Ok(())
}

/// Whether `value` is an id, 1 to 128 of `A-Z a-z 0-9 . _ : -`: for an id
/// that comes in a path segment, such as a project's.
pub fn is_id(value: &str) -> bool {
    id(value, &()).is_ok()
}

/// The users a message mentions, when present: at most
/// [`MENTIONS_MAX`], each an [`id`].
#[expect(
    clippy::ref_option,
    clippy::trivially_copy_pass_by_ref,
    reason = "garde calls a custom validator as fn(&T, &Context): `&Option<T>` and `&()` are its signature"
)]
pub(crate) fn optional_mentions(value: &Option<Vec<UserId>>, ctx: &()) -> garde::Result {
    let Some(users) = value else { return Ok(()) };
    if users.len() > MENTIONS_MAX {
        return Err(Error::new("a message mentions at most 20 users"));
    }
    users.iter().try_for_each(|user| id(user.as_str(), ctx))
}

/// [`id`] for a message, when present.
#[expect(
    clippy::ref_option,
    clippy::trivially_copy_pass_by_ref,
    reason = "garde calls a custom validator as fn(&T, &Context): `&Option<T>` and `&()` are its signature"
)]
pub(crate) fn optional_message(value: &Option<MessageId>, ctx: &()) -> garde::Result {
    value
        .as_ref()
        .map_or(Ok(()), |value| id(value.as_str(), ctx))
}

/// [`id`] for a choice, when present.
#[expect(
    clippy::ref_option,
    clippy::trivially_copy_pass_by_ref,
    reason = "garde calls a custom validator as fn(&T, &Context): `&Option<T>` and `&()` are its signature"
)]
pub(crate) fn optional_choice(value: &Option<ChoiceId>, ctx: &()) -> garde::Result {
    value
        .as_ref()
        .map_or(Ok(()), |value| id(value.as_str(), ctx))
}

/// An environment name as the protocol has it: a lowercase DNS label,
/// `^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`, such as `prod` or `pr-141`.
#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "garde calls a custom validator as fn(&T, &Context): `&()` is its signature"
)]
pub(crate) fn env(value: &str, _: &()) -> garde::Result {
    let bytes = value.as_bytes();
    let inner = |byte: &u8| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'-';
    let edge = |byte: Option<&u8>| byte.is_some_and(|byte| *byte != b'-');
    if bytes.len() > ENV_MAX
        || !bytes.iter().all(inner)
        || !edge(bytes.first())
        || !edge(bytes.last())
    {
        return Err(Error::new("an environment is a lowercase DNS label"));
    }
    Ok(())
}

/// The name of an app or of its secret as the protocol has it:
/// `^[a-z]([a-z0-9-]{0,30}[a-z0-9])?$`, such as `mail-key`.
#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "garde calls a custom validator as fn(&T, &Context): `&()` is its signature"
)]
pub(crate) fn app_name(value: &str, ctx: &()) -> garde::Result {
    let letter_first = value
        .bytes()
        .next()
        .is_some_and(|byte| byte.is_ascii_lowercase());
    if value.len() > APP_NAME_MAX || !letter_first || env(value, ctx).is_err() {
        return Err(Error::new(
            "a name is 1 to 32 of a-z, 0-9 and '-', a letter first, no '-' last",
        ));
    }
    Ok(())
}

/// A secret's value as the protocol has it: text that is not blank, at
/// most 32 KiB, no control character but tab, CR and LF. The message never
/// quotes the value.
#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "garde calls a custom validator as fn(&T, &Context): `&()` is its signature"
)]
pub(crate) fn secret_value(value: &str, _: &()) -> garde::Result {
    if value.trim().is_empty() {
        return Err(Error::new("the value is empty"));
    }
    if value.len() > SECRET_VALUE_MAX {
        return Err(Error::new("a value has at most 32 KiB"));
    }
    let refused = |c: char| c.is_control() && !matches!(c, '\t' | '\r' | '\n');
    if value.chars().any(refused) {
        return Err(Error::new("the value holds a control character"));
    }
    Ok(())
}

/// [`env`], when present.
#[expect(
    clippy::ref_option,
    clippy::trivially_copy_pass_by_ref,
    reason = "garde calls a custom validator as fn(&T, &Context): `&Option<T>` and `&()` are its signature"
)]
pub(crate) fn optional_env(value: &Option<String>, ctx: &()) -> garde::Result {
    value.as_ref().map_or(Ok(()), |value| env(value, ctx))
}

/// A kebab-case code as the protocol has it,
/// `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`, at most 64 characters: an intent's
/// action, such as `promote`.
#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "garde calls a custom validator as fn(&T, &Context): `&()` is its signature"
)]
pub(crate) fn kebab(value: &str, _: &()) -> garde::Result {
    let words = value.split('-').all(|word| {
        !word.is_empty()
            && word
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
    });
    let letter_first = value
        .bytes()
        .next()
        .is_some_and(|byte| byte.is_ascii_lowercase());
    if value.len() > KEBAB_MAX || !words || !letter_first {
        return Err(Error::new("a kebab-case code"));
    }
    Ok(())
}

/// Text a person writes: not blank, no control character other than a
/// line break or a tab, and no bidi embedding, override or isolate, which
/// could make a message read differently from what it holds.
#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "garde calls a custom validator as fn(&T, &Context): `&()` is its signature"
)]
pub(crate) fn text(value: &str, _: &()) -> garde::Result {
    if value.trim().is_empty() {
        return Err(Error::new("the text is empty"));
    }
    let refused = |c: char| (c.is_control() && c != '\n' && c != '\t') || is_bidi_control(c);
    if value.chars().any(refused) {
        return Err(Error::new("the text holds a control character"));
    }
    Ok(())
}

/// U+202A to U+202E (embeddings, overrides) and U+2066 to U+2069
/// (isolates).
fn is_bidi_control(c: char) -> bool {
    matches!(c, '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
}

/// An intent's parameters as the protocol has them: at most 50, each name
/// camelCase (`^[a-z][a-zA-Z0-9]{0,63}$`), each value at most 1000
/// characters without a control character.
#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "garde calls a custom validator as fn(&T, &Context): `&()` is its signature"
)]
pub(crate) fn params(value: &BTreeMap<String, String>, _: &()) -> garde::Result {
    if value.len() > PARAMS_MAX {
        return Err(Error::new("at most 50 parameters"));
    }
    for (name, item) in value {
        let camel = name.len() <= PARAM_NAME_MAX
            && name
                .bytes()
                .next()
                .is_some_and(|byte| byte.is_ascii_lowercase())
            && name.bytes().all(|byte| byte.is_ascii_alphanumeric());
        if !camel {
            return Err(Error::new(format!(
                "the parameter {name} is not a camelCase name"
            )));
        }
        if item.chars().count() > PARAM_VALUE_MAX || item.chars().any(char::is_control) {
            return Err(Error::new(format!(
                "the parameter {name} is too long or holds a control character"
            )));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sequence_is_canonical_decimal_within_u64() {
        for good in ["0", "1", "812", "18446744073709551615"] {
            assert!(seq(&Seq::from(good), &()).is_ok(), "{good}");
        }
        for bad in [
            "",
            "01",
            "-1",
            "1.5",
            "1e3",
            " 1",
            "18446744073709551616",
            "99999999999999999999",
            "123456789012345678901",
        ] {
            assert!(seq(&Seq::from(bad), &()).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_cursor_is_visible_ascii_up_to_the_protocols_length() {
        assert!(cursor(&None, &()).is_ok());
        assert!(cursor(&Some(Cursor::from("fx-deploys-2")), &()).is_ok());
        assert!(cursor(&Some(Cursor::from("eyJ0IjoxfQ==")), &()).is_ok());
        assert!(cursor(&Some(Cursor("x".repeat(512))), &()).is_ok());
        for bad in [String::new(), "a b".into(), "ä".into(), "x".repeat(513)] {
            assert!(cursor(&Some(Cursor(bad.clone())), &()).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn ids_are_tokens() {
        assert!(id("0190a0b1-c2d3-7e4f-8a5b-6c7d8e9f0a1b", &()).is_ok());
        for bad in ["", "a/b", "a b", "../x", "ä"] {
            assert!(id(bad, &()).is_err(), "{bad:?}");
        }
        assert!(id(&"x".repeat(129), &()).is_err());
    }

    #[test]
    fn environments_are_lowercase_dns_labels() {
        for good in ["prod", "dev", "pr-141", "0", &"x".repeat(63)] {
            assert!(env(good, &()).is_ok(), "{good:?}");
        }
        for bad in [
            "",
            "Prod",
            "..",
            "a.b",
            "a_b",
            "-a",
            "a-",
            "pr:1",
            &"x".repeat(64),
        ] {
            assert!(env(bad, &()).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn apps_and_secrets_are_named_by_the_protocols_rule() {
        for good in ["a", "shop", "mail-key", "key-2", &"x".repeat(32)] {
            assert!(app_name(good, &()).is_ok(), "{good:?}");
        }
        for bad in [
            "",
            "Mail",
            "2key",
            "-a",
            "a-",
            "a_b",
            "a.b",
            "../x",
            "ä",
            &"x".repeat(33),
        ] {
            assert!(app_name(bad, &()).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_secrets_value_is_bounded_text_and_no_message_quotes_it() {
        for good in [
            "x",
            " x ",
            "-----BEGIN\r\n\tx\n",
            "ä",
            &"x".repeat(32 * 1024),
        ] {
            assert!(secret_value(good, &()).is_ok(), "{}", good.len());
        }
        for bad in [
            "",
            " \r\n\t",
            "never-shown\0",
            "never-shown\u{85}",
            &"ä".repeat(16 * 1024 + 1),
        ] {
            let error = secret_value(bad, &()).unwrap_err();
            assert!(!error.message().contains("never"), "{}", error.message());
        }
    }

    #[test]
    fn actions_are_kebab_case() {
        for good in ["promote", "roll-back", "a1-b2"] {
            assert!(kebab(good, &()).is_ok(), "{good:?}");
        }
        for bad in [
            "",
            "Promote",
            "delivery.promote",
            "a--b",
            "-a",
            "a-",
            "1a",
            &"x".repeat(65),
        ] {
            assert!(kebab(bad, &()).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn text_is_not_blank_and_has_no_control_characters() {
        assert!(text("Hallo\nzweite Zeile\tmit Tab, äöü und ✓", &()).is_ok());
        for bad in [
            "",
            "  \n",
            "a\u{0}b",
            "a\u{1b}[31m",
            "a\u{202E}b",
            "a\u{2066}b\u{2069}",
        ] {
            assert!(text(bad, &()).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn intent_parameters_are_bounded_camel_case() {
        let ok = BTreeMap::from([
            ("project".to_owned(), "shop".to_owned()),
            ("toEnv".to_owned(), "prod".to_owned()),
        ]);
        assert!(params(&ok, &()).is_ok());
        let fifty: BTreeMap<String, String> =
            (0..50).map(|i| (format!("k{i}"), "v".to_owned())).collect();
        assert!(params(&fifty, &()).is_ok());
        let many: BTreeMap<String, String> =
            (0..51).map(|i| (format!("k{i}"), "v".to_owned())).collect();
        assert!(params(&many, &()).is_err());
        for bad in ["a b", "to-env", "ToEnv", "a.b", "1a", ""] {
            let bad_name = BTreeMap::from([(bad.to_owned(), "v".to_owned())]);
            assert!(params(&bad_name, &()).is_err(), "{bad:?}");
        }
        let long = BTreeMap::from([("k".to_owned(), "x".repeat(1001))]);
        assert!(params(&long, &()).is_err());
    }
}
