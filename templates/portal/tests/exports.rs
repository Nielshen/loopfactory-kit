//! Exports beside everything else, over real sockets: megabytes each, so
//! only so many are made and sent at once, and whoever leaves them unread
//! takes nothing from the others.

#![expect(
    clippy::disallowed_types,
    reason = "a client of the server, on real sockets"
)]

mod common;

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use common::ASSETS;
use common::scenario::{OWNER, ScenarioHost};
use portal::chat::{ChatStore, Draft, Sent};
use portal::http::routes::chat::CHAT_EXPORT;
use portal::server::{Limits, listen, serve};
use portal_api::{Actor, ActorKind, ChannelId, MessageBody, MessageId};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::{TcpSocket, TcpStream};
use tokio::time::{sleep, timeout};

const PATIENCE: Duration = Duration::from_secs(8);

/// Enough messages for an export of about 4 MiB.
async fn history(host: &ScenarioHost) {
    let store = ChatStore::new(host);
    for i in 0..70 {
        let draft = Draft {
            org: "nordwerk".into(),
            channel: ChannelId::from("c-shop"),
            id: MessageId::from(format!("m-{i}").as_str()),
            author: Actor {
                id: "u-mara".into(),
                kind: ActorKind::Human,
                name: "Mara".into(),
            },
            reply_to: None,
            body: MessageBody::Text {
                text: "x".repeat(60_000),
                mentions: Vec::new(),
            },
        };
        let sent = store.send(draft, 1_000_000 + i * 2_500).await.unwrap();
        assert!(matches!(sent, Sent::Posted(_)), "{sent:?}");
    }
}

async fn served(limits: Limits) -> SocketAddr {
    let host = ScenarioHost::new("default");
    history(&host).await;
    let listener = listen("127.0.0.1:0".parse().unwrap()).await.unwrap();
    let address = listener.local_addr().unwrap();
    let forever = std::future::pending();
    tokio::spawn(serve(listener, Arc::clone(&host), ASSETS, limits, forever));
    address
}

/// The request of a browser that is signed in, or not.
fn get(path: &str, session: Option<&str>) -> String {
    let cookie = session.map_or_else(String::new, |handle| {
        format!("cookie: __Host-lf_session={handle}\r\n")
    });
    format!(
        "GET {path} HTTP/1.1\r\nhost: portal\r\nconnection: close\r\nsec-fetch-site: same-origin\r\n{cookie}\r\n"
    )
}

async fn exchange(address: SocketAddr, request: &str) -> String {
    let mut stream = TcpStream::connect(address).await.unwrap();
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut answer = String::new();
    let read = stream.read_to_string(&mut answer);
    timeout(PATIENCE, read).await.unwrap().unwrap();
    answer
}

/// Asks and reads no more than the first byte. Its window is small, or the
/// system would take the whole answer off the server.
async fn unread(address: SocketAddr, request: &str) -> TcpStream {
    let socket = TcpSocket::new_v4().unwrap();
    socket.set_recv_buffer_size(4096).unwrap();
    let mut stream = socket.connect(address).await.unwrap();
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut first = [0; 13];
    let begun = stream.read_exact(&mut first);
    timeout(PATIENCE, begun).await.unwrap().unwrap();
    assert_eq!(&first, b"HTTP/1.1 200 ");
    stream
}

#[tokio::test]
async fn unread_exports_take_nothing_from_the_others() {
    let address = served(Limits::default()).await;
    let export = get(CHAT_EXPORT.path, Some(OWNER));
    let size = exchange(address, &export).await.len();
    assert!(size > 4_000_000, "{size}");

    let first = unread(address, &export).await;
    let _second = unread(address, &export).await;
    for _ in 0..8 {
        let refused = exchange(address, &export).await;
        assert!(refused.starts_with("HTTP/1.1 503 "), "{refused}");
        assert!(refused.contains("retry-after: 1\r\n"), "{refused}");
    }
    // Who may not export is told so, and everything else is served.
    for (path, session, status) in [
        (CHAT_EXPORT.path, None, 401),
        ("/", None, 200),
        ("/api/v1/session", Some(OWNER), 200),
        ("/api/v1/chat/channels/c-shop/messages", Some(OWNER), 200),
    ] {
        let answer = exchange(address, &get(path, session)).await;
        let expected = format!("HTTP/1.1 {status} ");
        assert!(answer.starts_with(&expected), "{path}: {answer:.200}");
    }

    // An export that ends, or whose client goes, gives its place back.
    drop(first);
    let again = async {
        while !exchange(address, &export)
            .await
            .starts_with("HTTP/1.1 200 ")
        {
            sleep(Duration::from_millis(20)).await;
        }
    };
    timeout(PATIENCE, again).await.unwrap();
}

/// A client that keeps its export too long loses it, and the place.
#[tokio::test]
async fn an_export_has_a_time_to_be_read_in() {
    let limits = Limits {
        exports: 1,
        whole_write: Duration::from_millis(300),
        ..Limits::default()
    };
    let address = served(limits).await;
    let export = get(CHAT_EXPORT.path, Some(OWNER));
    let _kept = unread(address, &export).await;
    let refused = exchange(address, &export).await;
    assert!(refused.starts_with("HTTP/1.1 503 "), "{refused}");
    sleep(Duration::from_millis(600)).await;
    let answer = exchange(address, &export).await;
    assert!(answer.starts_with("HTTP/1.1 200 "), "{answer:.200}");
}
