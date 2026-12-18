//! The app: routes on plain types, written against `crate::kit` only.
//!
//! | Route | What |
//! |---|---|
//! | `GET /api/hello` | a greeting from the config key `greeting` |
//! | `GET /api/notes/{id}` | a note from the key-value bucket `notes` |
//! | `PUT /api/notes/{id}` | stores `{"text": "..."}` in `notes` |
//! | `POST /api/greet` | asks the app `greeter` on `greeter.greet` and returns its answer |
//! | anything else | the embedded frontend, `index.html` for app routes |

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::assets::Asset;
use crate::kit::http::{Method, Request, Response};
use crate::kit::{Bus, Config, Host, KitError, Kv};

/// The bucket named under `[capabilities.keyvalue]` in `app.toml`.
pub const NOTES_BUCKET: &str = "notes";
/// The subject named under `[[call]]` in `app.toml`.
pub const GREETER_SUBJECT: &str = "greeter.greet";
/// Request bodies above this are refused before they are read.
pub const MAX_BODY_BYTES: usize = 64 * 1024;
const MAX_NOTE_CHARS: usize = 4_000;
const MAX_NAME_CHARS: usize = 100;
const GREET_TIMEOUT: Duration = Duration::from_secs(2);

/// Handles one request. Never fails: every error becomes a response.
pub async fn handle<H: Host>(host: &H, assets: &[Asset], req: Request) -> Response {
    if req.path == "/api" || req.path.starts_with("/api/") {
        api(host, req).await
    } else {
        static_file(assets, &req)
    }
}

async fn api<H: Host>(host: &H, req: Request) -> Response {
    let segments: Vec<&str> = req.path.trim_start_matches('/').split('/').collect();
    match (&req.method, segments.as_slice()) {
        (Method::Get, ["api", "hello"]) => hello(host.config()),
        (Method::Get, ["api", "notes", id]) => get_note(&host.kv(NOTES_BUCKET), id).await,
        (Method::Put, ["api", "notes", id]) => {
            put_note(&host.kv(NOTES_BUCKET), id, &req.body).await
        }
        (Method::Post, ["api", "greet"]) => greet(host.bus(), &req.body).await,
        (_, ["api", "hello"] | ["api", "notes", _] | ["api", "greet"]) => {
            Response::error(405, "method", "method not allowed")
        }
        _ => Response::error(404, "not-found", "no such route"),
    }
}

#[derive(Serialize)]
struct Hello {
    message: String,
}

fn hello(config: &impl Config) -> Response {
    match config.get("greeting") {
        Ok(greeting) => {
            let greeting = greeting.unwrap_or_else(|| "Hello".to_string());
            Response::json(
                200,
                &Hello {
                    message: format!("{greeting}, world"),
                },
            )
        }
        Err(e) => unavailable("config", &e),
    }
}

#[derive(Serialize, Deserialize)]
struct Note {
    text: String,
}

#[derive(Serialize)]
struct StoredNote<'a> {
    id: &'a str,
    text: String,
}

/// Note ids are lower-case letters, digits and `-`, at most 64: a subset
/// of what a NATS key allows, so no id can reach another key's namespace.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn note_key(id: &str) -> String {
    format!("note.{id}")
}

async fn get_note(kv: &impl Kv, id: &str) -> Response {
    if !valid_id(id) {
        return Response::error(
            400,
            "id",
            "id: lower-case letters, digits and -, at most 64",
        );
    }
    match kv.get(&note_key(id)).await {
        Ok(Some(bytes)) => match serde_json::from_slice::<Note>(&bytes) {
            Ok(note) => Response::json(
                200,
                &StoredNote {
                    id,
                    text: note.text,
                },
            ),
            Err(_) => {
                eprintln!("notes: stored value of {id} is not a note");
                Response::error(500, "internal", "internal error")
            }
        },
        Ok(None) => Response::error(404, "not-found", "no such note"),
        Err(e) => unavailable("notes", &e),
    }
}

async fn put_note(kv: &impl Kv, id: &str, body: &[u8]) -> Response {
    if !valid_id(id) {
        return Response::error(
            400,
            "id",
            "id: lower-case letters, digits and -, at most 64",
        );
    }
    let Ok(note) = serde_json::from_slice::<Note>(body) else {
        return Response::error(400, "body", "expected {\"text\": \"...\"}");
    };
    if note.text.chars().count() > MAX_NOTE_CHARS {
        return Response::error(400, "text", "text: at most 4000 characters");
    }
    let Ok(value) = serde_json::to_vec(&note) else {
        return Response::error(500, "internal", "internal error");
    };
    match kv.put(&note_key(id), value).await {
        Ok(()) => Response::json(
            200,
            &StoredNote {
                id,
                text: note.text,
            },
        ),
        Err(e) => unavailable("notes", &e),
    }
}

#[derive(Serialize, Deserialize)]
struct GreetRequest {
    name: String,
}

#[derive(Serialize)]
struct GreetResponse {
    reply: serde_json::Value,
}

async fn greet(bus: &impl Bus, body: &[u8]) -> Response {
    let Ok(request) = serde_json::from_slice::<GreetRequest>(body) else {
        return Response::error(400, "body", "expected {\"name\": \"...\"}");
    };
    if request.name.is_empty() || request.name.chars().count() > MAX_NAME_CHARS {
        return Response::error(400, "name", "name: 1 to 100 characters");
    }
    let Ok(payload) = serde_json::to_vec(&request) else {
        return Response::error(500, "internal", "internal error");
    };
    match bus.request(GREETER_SUBJECT, payload, GREET_TIMEOUT).await {
        Ok(reply) => match serde_json::from_slice::<serde_json::Value>(&reply) {
            Ok(reply) => Response::json(200, &GreetResponse { reply }),
            Err(_) => {
                eprintln!("greet: the greeter answered with something other than JSON");
                Response::error(502, "upstream", "the greeter answered badly")
            }
        },
        Err(e) => unavailable("greet", &e),
    }
}

/// Logs the details and answers without them.
fn unavailable(what: &str, error: &KitError) -> Response {
    eprintln!("{what}: {error}");
    match error {
        KitError::Timeout => Response::error(504, "timeout", "a dependency did not answer in time"),
        KitError::NoResponders | KitError::Unavailable(_) => {
            Response::error(503, "unavailable", "a dependency is unavailable")
        }
        KitError::Denied(_) => Response::error(500, "internal", "internal error"),
    }
}

/// Serves the embedded frontend. A path without a file extension that
/// matches no file is an app route: it gets `index.html`.
pub fn static_file(assets: &[Asset], req: &Request) -> Response {
    if !matches!(req.method, Method::Get | Method::Head) {
        return Response::error(405, "method", "method not allowed");
    }
    let path = if req.path == "/" {
        "/index.html"
    } else {
        req.path.as_str()
    };
    let last = path.rsplit('/').next().unwrap_or_default();
    let asset = assets.iter().find(|a| a.path == path).or_else(|| {
        if last.contains('.') {
            None
        } else {
            assets.iter().find(|a| a.path == "/index.html")
        }
    });
    let Some(asset) = asset else {
        return Response::error(404, "not-found", "not found");
    };
    // Vite puts content-hashed files under /assets/; everything else may change.
    let cache = if asset.path.starts_with("/assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    let mut response = Response::new(200)
        .with_header("content-type", asset.content_type)
        .with_header("cache-control", cache)
        .with_header("x-content-type-options", "nosniff");
    if asset.content_type.starts_with("text/html") {
        response = response
            .with_header(
                "content-security-policy",
                "default-src 'self'; img-src 'self' data:; object-src 'none'; \
                 base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
            )
            .with_header("referrer-policy", "strict-origin-when-cross-origin");
    }
    if req.method == Method::Get {
        response = response.with_body(asset.body);
    }
    response
}
