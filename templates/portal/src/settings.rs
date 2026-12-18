//! The portal's settings: one typed struct, parsed at the top of every
//! request before any work.
//!
//! There is no start hook and a fresh instance may serve each request, so
//! parsing is cheap and total: every key read once, validated, its default
//! here. A malformed key fails the request with `internal`, and the log
//! names the key, never its value. Nothing else reads config.
//!
//! | Key | Value | Default |
//! |---|---|---|
//! | `origin` | the console's public origin, `https://host[:port]`; `http://` only for `localhost` and `127.0.0.1`. The CSRF middleware compares `Origin` with it when a browser sends no Fetch Metadata; a default port is dropped, as browsers do | none: such a request is then refused |
//!
//! Config comes through the kit's `Config`; until the world imports
//! `wasi:config`, the component's config is empty.
//!
//! The build id is not config: the UI's build bakes in the same id, so it
//! comes from `LF_BUILD` at compile time (see [`BUILD`]).

use crate::kit::Config;

/// The build's id, from `LF_BUILD` at compile time, `dev` without it. Sent
/// as `Lf-Build` on every response, so an open tab notices a new build.
pub const BUILD: &str = match option_env!("LF_BUILD") {
    Some(build) => build,
    None => "dev",
};

const _: () = assert!(
    is_token(BUILD),
    "LF_BUILD must be 1 to 64 of A-Z a-z 0-9 . _ -"
);

/// The settings of one request.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Settings {
    /// The console's public origin, without a trailing slash.
    pub origin: Option<String>,
}

/// A key whose value is malformed. Carries the key's name only, so the
/// value never reaches a log.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SettingsError {
    /// The log's `cause`: `settings.<key>`.
    pub cause: &'static str,
}

impl Settings {
    /// Reads and checks every key, once. A key the host fails to read
    /// counts as malformed.
    pub fn from_config<C: Config + ?Sized>(config: &C) -> Result<Self, SettingsError> {
        let origin = match config.get("origin") {
            Ok(None) => None,
            Ok(Some(origin)) if is_origin(&origin) => Some(without_default_port(&origin)),
            Ok(Some(_)) | Err(_) => {
                return Err(SettingsError {
                    cause: "settings.origin",
                });
            }
        };
        Ok(Self { origin })
    }
}

/// The origin as a browser writes it in `Origin`: without `:443` for
/// `https` and `:80` for `http`, so the CSRF middleware's exact comparison
/// matches.
fn without_default_port(origin: &str) -> String {
    let default = if origin.starts_with("https://") {
        ":443"
    } else {
        ":80"
    };
    origin.strip_suffix(default).unwrap_or(origin).to_string()
}

/// `https://host[:port]` with a lower-case DNS name, or `http://` to
/// `localhost` or `127.0.0.1` for local runs. No path, no trailing slash.
pub fn is_origin(value: &str) -> bool {
    let (host_port, local_only) = if let Some(rest) = value.strip_prefix("https://") {
        (rest, false)
    } else if let Some(rest) = value.strip_prefix("http://") {
        (rest, true)
    } else {
        return false;
    };
    let (host, port) = match host_port.split_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (host_port, None),
    };
    if port.is_some_and(|port| !is_port(port)) {
        return false;
    }
    if local_only {
        return host == "localhost" || host == "127.0.0.1";
    }
    is_dns_name(host)
}

fn is_port(port: &str) -> bool {
    (1..=5).contains(&port.len())
        && port.bytes().all(|b| b.is_ascii_digit())
        && port.parse::<u16>().is_ok_and(|p| p > 0)
}

fn is_dns_name(host: &str) -> bool {
    (1..=253).contains(&host.len())
        && host.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

/// 1 to 64 bytes of `A-Z a-z 0-9 . _ -`: safe in a header and a log line.
pub const fn is_token(value: &str) -> bool {
    let mut rest = value.as_bytes();
    if rest.is_empty() || rest.len() > 64 {
        return false;
    }
    while let [b, tail @ ..] = rest {
        if !(b.is_ascii_alphanumeric() || *b == b'.' || *b == b'_' || *b == b'-') {
            return false;
        }
        rest = tail;
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kit::fake::FakeConfig;

    fn with_origin(origin: &str) -> Result<Settings, SettingsError> {
        let config = FakeConfig([("origin".to_string(), origin.to_string())].into());
        Settings::from_config(&config)
    }

    #[test]
    fn no_config_means_the_defaults() {
        assert_eq!(
            Settings::from_config(&FakeConfig::default()),
            Ok(Settings::default())
        );
    }

    #[test]
    fn a_valid_origin_is_kept() {
        for origin in [
            "https://portal.example.com",
            "https://portal.example.com:8443",
            "http://localhost:5173",
            "http://127.0.0.1:8000",
            "http://localhost",
        ] {
            assert_eq!(
                with_origin(origin).map(|s| s.origin),
                Ok(Some(origin.into())),
                "{origin}"
            );
        }
    }

    #[test]
    fn a_default_port_is_dropped_as_browsers_do() {
        for (given, kept) in [
            (
                "https://portal.example.com:443",
                "https://portal.example.com",
            ),
            ("http://localhost:80", "http://localhost"),
            (
                "https://portal.example.com:4430",
                "https://portal.example.com:4430",
            ),
            ("http://localhost:8080", "http://localhost:8080"),
        ] {
            assert_eq!(
                with_origin(given).map(|s| s.origin),
                Ok(Some(kept.into())),
                "{given}"
            );
        }
    }

    #[test]
    fn a_malformed_origin_fails_with_the_key_only() {
        for origin in [
            "",
            "portal.example.com",
            "https://portal.example.com/",
            "https://portal.example.com/x",
            "https://Portal.example.com",
            "https://portal..example.com",
            "https://-portal.example.com",
            "https://portal.example.com:0",
            "https://portal.example.com:65536",
            "https://portal.example.com:",
            "https://user@portal.example.com",
            "http://portal.example.com",
            "http://localhost.evil.example",
            "https://portal.example.com\n",
        ] {
            assert_eq!(
                with_origin(origin),
                Err(SettingsError {
                    cause: "settings.origin"
                }),
                "{origin:?}"
            );
        }
    }

    #[test]
    fn the_build_is_a_token() {
        assert!(is_token(BUILD));
        assert!(is_token("2026.12.18-abc_1"));
        for bad in ["", "a b", "a\nb", "ü", &"x".repeat(65)] {
            assert!(!is_token(bad), "{bad:?}");
        }
    }
}
