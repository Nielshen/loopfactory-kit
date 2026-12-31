//! The portal as one native server: it serves the console UI, embedded from
//! `web/dist`, and the console's API under `/api`.
//!
//! The layout is ADR 0014's:
//!
//! | Module or crate | What |
//! |---|---|
//! | `main.rs` | the process: environment, signals, exit code |
//! | [`env`](mod@env) | the variables the server reads, checked at the start |
//! | [`server`] | connections, limits, health check, graceful stop; the only module with `hyper` and sockets |
//! | [`host`] | the kit's host on the running process: the operating system's clocks, randomness and output, and NATS |
//! | [`nats`] | the kit's `Bus`, `Kv` and `Stream` on one NATS connection; the only module with `async-nats` |
//! | [`http`] | the request frame, the router, static files, security headers, the error envelope, the request id |
//! | [`settings`] | the typed settings, parsed at the top of every request |
//! | [`log`] | the one log function: a JSON line per request |
//! | [`kit`] | the kit's traits (`Config`, `Bus`, `Kv`, `Stream`, `Host`) in the `Send` shape, and their fakes; a copy of `templates/wasm-app`'s kit, whose `kit::http` the portal does not use |
//! | [`platform`] | the clients of the platform capabilities `identity`, `delivery` and `insight` on `kit::Bus`: wire types, nested timeouts, one error mapping |
//! | [`chat`] | the interim chat store on `kit::Stream` and `kit::Kv`: the stream `chat`, the bucket `chat-state`; the Offen store of actions and mentions in the same bucket |
//! | [`ambient`] | what a request uses from its host beside the kit: clocks, secure randomness, the log sink |
//! | [`assets`] | `web/dist`, embedded by `build.rs` |
//! | `crates/api` | the wire types (`portal_api`) |
//! | `crates/domain` | the pure rules (`portal_domain`) |
//!
//! | Route | What |
//! |---|---|
//! | `GET`, `HEAD` of `/healthz` | `ok`, from [`server`] itself: the process serves requests; the probes ask on `HEALTH_PORT` |
//! | `GET /api/v1/session`, `/glance`, `/projects`, `/projects/{id}`, `…/monitoring`, `…/deployments` | the console's read routes on the platform capabilities ([`http::routes`]) |
//! | `GET /api/v1/offen`, `POST …/offen/{id}/actions`, `DELETE …/offen/{id}/actions/{actionId}` | Offen: the items that need the user, ✓, Ignorieren and Rückgängig ([`http::routes::offen`]) |
//! | `POST /api/v1/secrets` | sets a value of an app's own secret, when `app.toml` asks for `secrets` ([`http::routes::secrets`]) |
//! | `GET /api/v1/secrets` | which of an app's own secrets are set, their version and since when, under the same condition |
//! | any other `/api`, `/api/*` | a JSON 404 or 405 |
//! | all of `/api` | same origin only ([`http::csrf`]) |
//! | `/auth/login`, `/auth/callback`, `/auth/logout` | sign-in and sign-out through `identity` ([`http::routes::auth`]) |
//! | `GET`, `HEAD` of a file | the file from `web/dist` |
//! | `GET`, `HEAD` of a path without a file extension | `index.html`; the UI routes itself |
//! | anything else | a JSON 404 or 405 |

pub mod ambient;
pub mod assets;
pub mod chat;
pub mod env;
pub mod host;
pub mod http;
pub mod kit;
pub mod log;
pub mod nats;
pub mod platform;
pub mod server;
pub mod settings;

pub use ambient::Ambient;

/// Request bodies above this are refused before they are read.
pub const MAX_BODY_BYTES: usize = 64 * 1024;
