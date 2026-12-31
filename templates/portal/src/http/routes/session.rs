//! `GET /api/v1/session`: the one call the shell waits for. One bus call,
//! `identity.session.get`; no `ETag`, since the session has no revision
//! and its lifetimes move.
//!
//! `features` are `identity`'s, but for `secrets`: the portal lists it
//! itself, when its `app.toml` asks for the capability and the session may
//! call `secrets.set` or `secrets.list`.

use std::sync::Arc;

use axum::body::Body;
use axum::extract::State;
use axum::http::Request;
use axum::response::Response;
use portal_api as api;

use super::{SESSION, allows, answer, checked, platform, respond};
use crate::Ambient;
use crate::kit::Host;
use crate::platform::Identity;
use crate::platform::identity::{self, Role};
use crate::platform::wire::{Capability, SECRETS_LIST, SECRETS_SET};
use crate::settings::BUILD;

/// The pulse's slowest cadence while the tab is visible, not focused.
const VISIBLE_MS: u32 = 15_000;
/// … and while it is hidden.
const HIDDEN_MS: u32 = 60_000;

/// `GET /api/v1/session`.
pub async fn get<H: Host + Ambient>(
    State(host): State<Arc<H>>,
    request: Request<Body>,
) -> Response {
    let (parts, _) = request.into_parts();
    let platform = platform(&host, &parts);
    respond(
        checked(platform.session_get().await, SESSION.needs).map(|session| {
            let secrets = host.asks_for(Capability::Secrets)
                && [&SECRETS_SET, &SECRETS_LIST]
                    .iter()
                    .any(|op| allows(&session, op));
            answer(&session_of(with_secrets(session, secrets)), None)
        }),
    )
}

/// The feature whose page shows an app's own secrets and sets them.
const SECRETS: &str = "secrets";

/// The session with the feature [`SECRETS`] exactly when `listed`: this
/// server alone knows whether its route is there, so what `identity` says
/// of it does not count.
fn with_secrets(mut session: identity::Session, listed: bool) -> identity::Session {
    session.features.retain(|feature| feature != SECRETS);
    if listed {
        session.features.push(SECRETS.to_owned());
    }
    session
}

/// The browser's session from `identity`'s.
pub fn session_of(session: identity::Session) -> api::Session {
    api::Session {
        user: api::User {
            id: session.user.id.into(),
            name: session.user.name,
            login_name: session.user.login_name,
        },
        organisation: api::Organisation {
            id: session.organisation.id,
            name: session.organisation.name,
        },
        roles: session.roles.into_iter().map(role).collect(),
        features: session.features,
        permissions: session.permissions,
        poll: poll(session.poll_ms),
        build: BUILD.to_owned(),
        expires_at: session.expires_at.into(),
        idle_expires_at: session.idle_expires_at.into(),
    }
}

/// The cadence by tab state from `identity`'s `pollMs`, which is the
/// focused one: the others are 15 s and 60 s, never faster than it, so a
/// platform under load slows every tab.
fn poll(poll_ms: u32) -> api::PollHints {
    api::PollHints {
        focused_ms: poll_ms,
        visible_ms: poll_ms.max(VISIBLE_MS),
        hidden_ms: poll_ms.max(HIDDEN_MS),
    }
}

const fn role(role: Role) -> api::Role {
    match role {
        Role::Owner => api::Role::Owner,
        Role::Admin => api::Role::Admin,
        Role::Entwickler => api::Role::Entwickler,
        Role::Lesen => api::Role::Lesen,
        Role::PlatformAdmin => api::Role::PlatformAdmin,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_cadence_follows_the_platform_when_it_slows_down() {
        assert_eq!(
            poll(4000),
            api::PollHints {
                focused_ms: 4000,
                visible_ms: 15_000,
                hidden_ms: 60_000
            }
        );
        assert_eq!(
            poll(30_000),
            api::PollHints {
                focused_ms: 30_000,
                visible_ms: 30_000,
                hidden_ms: 60_000
            }
        );
    }
}
