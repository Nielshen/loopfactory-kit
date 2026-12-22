//! What the server reads from its environment, once, when it starts.
//!
//! The README's section "Environment" is the one list of the variables. The
//! names are those the platform's own services use. A missing or malformed
//! variable stops the start with its name, never its value.

use std::collections::BTreeMap;
use std::fmt;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;

use crate::kit::{Config, KitError};
use crate::settings::is_origin;

/// The port without `PORT`: what the platform's container listens on.
pub const DEFAULT_PORT: u16 = 8080;

/// The port of the health check without `HEALTH_PORT`.
pub const DEFAULT_HEALTH_PORT: u16 = 8081;

/// A variable that is missing or malformed. Names the variable and says
/// why, without its value.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EnvError {
    /// The variable's name.
    pub name: &'static str,
    /// What is wrong with it.
    pub why: &'static str,
}

impl fmt::Display for EnvError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} {}", self.name, self.why)
    }
}

impl std::error::Error for EnvError {}

/// Who the server is on NATS.
#[derive(Clone, PartialEq, Eq)]
pub enum Credentials {
    /// `NATS_CREDS`: the path of a creds file.
    File(PathBuf),
    /// `NATS_JWT` and `NATS_NKEY_SEED`: what a creds file holds, as two
    /// values.
    Inline {
        /// The user's JWT.
        jwt: String,
        /// The seed of the user's key.
        seed: String,
    },
}

/// Neither the JWT nor the seed reaches a log, not even through `{:?}`.
impl fmt::Debug for Credentials {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::File(_) => "Credentials::File(…)",
            Self::Inline { .. } => "Credentials::Inline(…)",
        })
    }
}

/// Where replies come to without `NATS_INBOX_PREFIX`: the app's own and not
/// the clients' default `_INBOX`, so that no other user of the account whose
/// grant is `_INBOX.>` can listen to them.
pub const DEFAULT_INBOX_PREFIX: &str = concat!("_INBOX_", env!("CARGO_PKG_NAME"));

/// How to reach NATS.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NatsEnv {
    /// `NATS_URL`: one server, or several separated by commas.
    pub servers: Vec<String>,
    /// `NATS_CA`: the only authority the server's certificate may come
    /// from. Set exactly when the servers are `tls://`.
    pub ca: Option<PathBuf>,
    /// Always set with `tls://`; a server on this machine may take anyone.
    pub credentials: Option<Credentials>,
    /// `NATS_INBOX_PREFIX`: replies come to `<prefix>.<random>.<n>`, to
    /// which the app's NATS user must be allowed to subscribe.
    pub inbox_prefix: String,
}

/// The whole environment, checked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Env {
    /// `BIND` and `PORT`: where to listen.
    pub listen: SocketAddr,
    /// `BIND` and `HEALTH_PORT`: where the platform's probes ask.
    pub health: SocketAddr,
    /// The `NATS_…` variables.
    pub nats: NatsEnv,
    /// The keys [`Settings`](crate::settings::Settings) reads.
    pub config: EnvConfig,
}

impl Env {
    /// Reads and checks every variable. `var` answers a variable's value;
    /// an empty one counts as unset.
    pub fn read(var: impl Fn(&str) -> Option<String>) -> Result<Self, EnvError> {
        let set = |name: &str| var(name).filter(|value| !value.is_empty());
        let mut config = BTreeMap::new();
        if let Some(origin) = set("ORIGIN") {
            // Else the server would start, and every request fail.
            if !is_origin(&origin) {
                return Err(EnvError {
                    name: "ORIGIN",
                    why: "is not https://host[:port] in lower case, without a path or a slash at the end",
                });
            }
            config.insert("origin".to_owned(), origin);
        }
        let bind = bind(set("BIND"))?;
        let port = port("PORT", set("PORT"), DEFAULT_PORT)?;
        let health = port_of_health(set("HEALTH_PORT"), port)?;
        Ok(Self {
            listen: SocketAddr::new(bind, port),
            health: SocketAddr::new(bind, health),
            nats: nats(&set)?,
            config: EnvConfig(config),
        })
    }
}

fn bind(value: Option<String>) -> Result<IpAddr, EnvError> {
    value.map_or(Ok(IpAddr::V4(Ipv4Addr::UNSPECIFIED)), |value| {
        value.parse().map_err(|_malformed| EnvError {
            name: "BIND",
            why: "is not an IP address",
        })
    })
}

fn port(name: &'static str, value: Option<String>, default: u16) -> Result<u16, EnvError> {
    value.map_or(Ok(default), |value| {
        value.parse().map_err(|_malformed| EnvError {
            name,
            why: "is not a port",
        })
    })
}

fn port_of_health(value: Option<String>, taken: u16) -> Result<u16, EnvError> {
    let health = port("HEALTH_PORT", value, DEFAULT_HEALTH_PORT)?;
    if health == taken {
        return Err(EnvError {
            name: "HEALTH_PORT",
            why: "is the same port as PORT",
        });
    }
    Ok(health)
}

/// Fails closed: a server that is not on this machine is reached only over
/// TLS, checked against the CA the platform names, and only with
/// credentials.
fn nats(set: &impl Fn(&str) -> Option<String>) -> Result<NatsEnv, EnvError> {
    let url = |why| EnvError {
        name: "NATS_URL",
        why,
    };
    let servers: Vec<String> = set("NATS_URL")
        .ok_or_else(|| url("is not set"))?
        .split(',')
        .map(|server| server.trim().to_owned())
        .collect();
    if servers.iter().any(|server| server.contains('@')) {
        return Err(url("holds credentials: they belong in NATS_CREDS"));
    }
    let tls = servers.iter().all(|server| server.starts_with("tls://"));
    if !tls && !servers.iter().all(|server| is_plain_and_local(server)) {
        return Err(url(
            "must be tls:// for every server, or nats:// to 127.0.0.1, [::1] or localhost",
        ));
    }
    let ca = set("NATS_CA").map(PathBuf::from);
    if tls && ca.is_none() {
        return Err(EnvError {
            name: "NATS_CA",
            why: "is not set, and NATS_URL is tls://",
        });
    }
    let credentials = credentials(set)?;
    if tls && credentials.is_none() {
        return Err(EnvError {
            name: "NATS_CREDS",
            why: "is not set, nor are NATS_JWT and NATS_NKEY_SEED",
        });
    }
    let inbox_prefix = set("NATS_INBOX_PREFIX").unwrap_or_else(|| DEFAULT_INBOX_PREFIX.to_owned());
    if !is_inbox_prefix(&inbox_prefix) {
        return Err(EnvError {
            name: "NATS_INBOX_PREFIX",
            why: "is not a subject of letters, digits, _ and - with dots between",
        });
    }
    Ok(NatsEnv {
        servers,
        ca: ca.filter(|_| tls),
        credentials,
        inbox_prefix,
    })
}

/// Without a wildcard, or the server would take each reply's subject for a
/// subscription to more than the app's own.
fn is_inbox_prefix(prefix: &str) -> bool {
    prefix.split('.').all(|token| {
        !token.is_empty()
            && token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
    })
}

fn credentials(set: &impl Fn(&str) -> Option<String>) -> Result<Option<Credentials>, EnvError> {
    if let Some(file) = set("NATS_CREDS") {
        return Ok(Some(Credentials::File(file.into())));
    }
    match (set("NATS_JWT"), set("NATS_NKEY_SEED")) {
        (Some(jwt), Some(seed)) => Ok(Some(Credentials::Inline { jwt, seed })),
        (None, None) => Ok(None),
        (Some(_), None) => Err(EnvError {
            name: "NATS_NKEY_SEED",
            why: "is not set, but NATS_JWT is",
        }),
        (None, Some(_)) => Err(EnvError {
            name: "NATS_JWT",
            why: "is not set, but NATS_NKEY_SEED is",
        }),
    }
}

/// `nats://` to this machine: a local run, whose traffic no one else sees.
fn is_plain_and_local(server: &str) -> bool {
    server
        .strip_prefix("nats://")
        .map(|rest| rest.rsplit_once(':').map_or(rest, |(host, _port)| host))
        .is_some_and(|host| matches!(host, "127.0.0.1" | "localhost" | "[::1]"))
}

/// The kit's [`Config`] on the environment as it was at the start.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EnvConfig(BTreeMap<String, String>);

impl Config for EnvConfig {
    fn get(&self, key: &str) -> Result<Option<String>, KitError> {
        Ok(self.0.get(key).cloned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TLS: &[(&str, &str)] = &[
        ("NATS_URL", "tls://nats.example.svc:4222"),
        ("NATS_CA", "/ca/ca.crt"),
        ("NATS_CREDS", "/creds/user.creds"),
    ];

    /// `base` with `changes` over it; an empty value unsets.
    fn read(base: &[(&str, &str)], changes: &[(&str, &str)]) -> Result<Env, EnvError> {
        Env::read(|name| {
            changes
                .iter()
                .chain(base)
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_owned())
        })
    }

    #[test]
    fn the_platforms_variables_are_read() {
        let env = read(TLS, &[]).unwrap();
        assert_eq!(env.listen.to_string(), "0.0.0.0:8080");
        assert_eq!(env.health.to_string(), "0.0.0.0:8081");
        assert_eq!(env.nats.servers, ["tls://nats.example.svc:4222"]);
        assert_eq!(env.nats.ca, Some("/ca/ca.crt".into()));
        assert_eq!(
            env.nats.credentials,
            Some(Credentials::File("/creds/user.creds".into()))
        );
        assert_eq!(env.config.get("origin"), Ok(None));
    }

    #[test]
    fn a_creds_file_may_come_as_its_two_values() {
        let env = read(
            TLS,
            &[
                ("NATS_CREDS", ""),
                ("NATS_JWT", "a.jwt"),
                ("NATS_NKEY_SEED", "SUSEED"),
            ],
        )
        .unwrap();
        let debug = format!("{env:?}");
        assert!(matches!(
            env.nats.credentials,
            Some(Credentials::Inline { .. })
        ));
        assert!(
            !debug.contains("a.jwt") && !debug.contains("SUSEED"),
            "{debug}"
        );
    }

    #[test]
    fn a_server_on_this_machine_needs_neither_tls_nor_credentials() {
        for url in [
            "nats://127.0.0.1:4222",
            "nats://localhost",
            "nats://[::1]:4222",
        ] {
            let env = read(&[("NATS_URL", url)], &[("PORT", "8000"), ("BIND", "::1")]).unwrap();
            assert_eq!(env.nats.ca, None);
            assert_eq!(env.nats.credentials, None);
            assert_eq!(env.listen.to_string(), "[::1]:8000");
        }
    }

    #[test]
    fn what_is_unsafe_or_malformed_stops_the_start() {
        for (changes, name) in [
            (&[("NATS_URL", "")][..], "NATS_URL"),
            (&[("NATS_URL", "nats://nats.example.svc:4222")], "NATS_URL"),
            (
                &[("NATS_URL", "nats://127.0.0.1.evil.example:4222")],
                "NATS_URL",
            ),
            (&[("NATS_URL", "tls://a:4222,nats://b:4222")], "NATS_URL"),
            (&[("NATS_URL", "tls://a:4222,")], "NATS_URL"),
            (&[("NATS_URL", "tls://user:word@a:4222")], "NATS_URL"),
            (&[("NATS_CA", "")], "NATS_CA"),
            (&[("NATS_CREDS", "")], "NATS_CREDS"),
            (
                &[("NATS_CREDS", ""), ("NATS_JWT", "a.jwt")],
                "NATS_NKEY_SEED",
            ),
            (
                &[("NATS_CREDS", ""), ("NATS_NKEY_SEED", "SUSEED")],
                "NATS_JWT",
            ),
            (&[("NATS_INBOX_PREFIX", "_INBOX.>")], "NATS_INBOX_PREFIX"),
            (&[("NATS_INBOX_PREFIX", "*")], "NATS_INBOX_PREFIX"),
            (&[("NATS_INBOX_PREFIX", "_INBOX_a.")], "NATS_INBOX_PREFIX"),
            (&[("NATS_INBOX_PREFIX", "a b")], "NATS_INBOX_PREFIX"),
            (&[("PORT", "http")], "PORT"),
            (&[("PORT", "65536")], "PORT"),
            (&[("BIND", "localhost")], "BIND"),
            (&[("HEALTH_PORT", "none")], "HEALTH_PORT"),
            (&[("HEALTH_PORT", "8080")], "HEALTH_PORT"),
            (&[("PORT", "8081")], "HEALTH_PORT"),
            (&[("ORIGIN", "https://evil.example/")], "ORIGIN"),
            (&[("ORIGIN", "https://Evil.example")], "ORIGIN"),
            (&[("ORIGIN", "http://evil.example")], "ORIGIN"),
            (&[("ORIGIN", "evil.example")], "ORIGIN"),
        ] {
            let error = read(TLS, changes).unwrap_err();
            assert_eq!(error.name, name, "{changes:?}");
            assert!(!error.to_string().contains("evil"), "{error}");
        }
    }

    #[test]
    fn the_inbox_is_the_one_the_platform_names_and_else_the_apps_own() {
        let prefix = |changes| read(TLS, changes).unwrap().nats.inbox_prefix;
        assert_eq!(prefix(&[]), DEFAULT_INBOX_PREFIX);
        assert_eq!(prefix(&[("NATS_INBOX_PREFIX", "")]), DEFAULT_INBOX_PREFIX);
        assert_eq!(
            prefix(&[("NATS_INBOX_PREFIX", "_INBOX_console")]),
            "_INBOX_console"
        );
    }

    #[test]
    fn the_origin_reaches_the_settings() {
        let env = read(TLS, &[("ORIGIN", "https://portal.example.com")]).unwrap();
        assert_eq!(
            env.config.get("origin"),
            Ok(Some("https://portal.example.com".to_owned()))
        );
        assert_eq!(env.config.get("other"), Ok(None));
    }
}
