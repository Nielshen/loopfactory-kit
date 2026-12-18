//! The app: routes on plain types, written against `crate::kit` only.
//!
//! | Route | What |
//! |---|---|
//! | `GET /api/hello` | a greeting from the config key `greeting` |
//! | `GET /api/notes/{id}` | a note from the key-value bucket `notes` |
//! | `PUT /api/notes/{id}` | stores `{"text": "..."}` in `notes` |
//! | `POST /api/notes/{id}` | the same, only if the note is new: `201`, or `409` if it exists |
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
pub async fn handle<H: Host>(host: &H, assets: &[Asset], mut req: Request) -> Response {
    // Decoded once, here, so the API and the files see the same path.
    let Some(path) = decode_path(&req.path) else {
        return Response::error(400, "path", "bad path");
    };
    req.path = path;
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
            write_note(&host.kv(NOTES_BUCKET), id, &req.body, Write::Put).await
        }
        (Method::Post, ["api", "notes", id]) => {
            write_note(&host.kv(NOTES_BUCKET), id, &req.body, Write::Create).await
        }
        (Method::Post, ["api", "greet"]) => greet(host.bus(), &req.body).await,
        (_, ["api", "hello" | "greet"] | ["api", "notes", _]) => {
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
            let greeting = greeting.unwrap_or_else(|| "Hello".to_owned());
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
        Ok(Some(bytes)) => {
            if let Ok(note) = serde_json::from_slice::<Note>(&bytes) {
                Response::json(
                    200,
                    &StoredNote {
                        id,
                        text: note.text,
                    },
                )
            } else {
                log(&format!("notes: stored value of {id} is not a note"));
                Response::error(500, "internal", "internal error")
            }
        }
        Ok(None) => Response::error(404, "not-found", "no such note"),
        Err(e) => unavailable("notes", &e),
    }
}

/// How a note is written: over whatever is there, or only if it is new.
#[derive(Clone, Copy)]
enum Write {
    Put,
    Create,
}

async fn write_note(kv: &impl Kv, id: &str, body: &[u8], write: Write) -> Response {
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
    let (written, status) = match write {
        Write::Put => (kv.put(&note_key(id), value).await, 200),
        Write::Create => (kv.create(&note_key(id), value).await.map(|_| ()), 201),
    };
    match written {
        Ok(()) => Response::json(
            status,
            &StoredNote {
                id,
                text: note.text,
            },
        ),
        Err(KitError::RevisionMismatch(_)) if matches!(write, Write::Create) => {
            Response::error(409, "exists", "a note with this id exists")
        }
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
        Ok(reply) => {
            if let Ok(reply) = serde_json::from_slice::<serde_json::Value>(&reply) {
                Response::json(200, &GreetResponse { reply })
            } else {
                log("greet: the greeter answered with something other than JSON");
                Response::error(502, "upstream", "the greeter answered badly")
            }
        }
        Err(e) => unavailable("greet", &e),
    }
}

/// The one log function: a line on stderr, which is the host's log.
#[expect(
    clippy::print_stderr,
    clippy::disallowed_macros,
    reason = "the app's one log function: a component's stderr is the host's log"
)]
fn log(line: &str) {
    eprintln!("{line}");
}

/// Logs the details and answers without them.
fn unavailable(what: &str, error: &KitError) -> Response {
    log(&format!("{what}: {error}"));
    match error {
        KitError::Timeout => Response::error(504, "timeout", "a dependency did not answer in time"),
        KitError::NoResponders | KitError::Unavailable(_) => {
            Response::error(503, "unavailable", "a dependency is unavailable")
        }
        KitError::RevisionMismatch(_) => {
            Response::error(409, "conflict", "changed meanwhile, try again")
        }
        KitError::Denied(_) => Response::error(500, "internal", "internal error"),
    }
}

/// Serves the embedded frontend. A path without a file extension that
/// matches no file is an app route: it gets `index.html`. `req.path` is
/// already percent-decoded, since files are embedded under their real names.
fn static_file(assets: &[Asset], req: &Request) -> Response {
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

/// Percent-decodes a request path segment by segment, once. `None` for a
/// malformed escape, a result that is not UTF-8, or a segment that could
/// step outside the files: `.`, `..`, an encoded `/` or `\`, or a control
/// character.
fn decode_path(path: &str) -> Option<String> {
    let mut decoded = String::with_capacity(path.len());
    for segment in path.split('/').skip(1) {
        let segment = percent_decode(segment)?;
        if segment == "."
            || segment == ".."
            || segment.contains(['/', '\\'])
            || segment.chars().any(char::is_control)
        {
            return None;
        }
        decoded.push('/');
        decoded.push_str(&segment);
    }
    Some(decoded)
}

fn percent_decode(segment: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(segment.len());
    let mut rest = segment.bytes();
    while let Some(b) = rest.next() {
        if b == b'%' {
            let high = hex_digit(rest.next()?)?;
            let low = hex_digit(rest.next()?)?;
            bytes.push((high << 4) | low);
        } else {
            bytes.push(b);
        }
    }
    String::from_utf8(bytes).ok()
}

fn hex_digit(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}
