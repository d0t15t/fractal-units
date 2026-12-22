use fractal_units_relay::{Limits, Relay, valid_room};
use futures_util::{SinkExt, StreamExt};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn start(limits: Limits) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(Relay::new(limits).serve(listener));
    format!("ws://{addr}")
}

async fn connect(base: &str, room: &str, origin: &str) -> Result<Ws, String> {
    let mut req = format!("{base}/r/{room}").into_client_request().unwrap();
    req.headers_mut().insert("origin", origin.parse().unwrap());
    tokio_tungstenite::connect_async(req).await.map(|(ws, _)| ws).map_err(|e| e.to_string())
}

/// The next text message, skipping pings.
async fn next(ws: &mut Ws) -> String {
    loop {
        match tokio::time::timeout(Duration::from_secs(2), ws.next()).await.expect("timed out").unwrap().unwrap() {
            Message::Text(t) => return t.to_string(),
            Message::Close(_) => return "closed".into(),
            _ => {}
        }
    }
}

async fn silent(ws: &mut Ws) -> bool {
    tokio::time::timeout(Duration::from_millis(200), ws.next()).await.is_err()
}

const ORIGIN: &str = "https://d0t15t.github.io";

#[tokio::test]
async fn joins_relays_and_asks_for_the_patch() {
    let base = start(Limits::default()).await;
    let mut a = connect(&base, "room-one", ORIGIN).await.unwrap();
    assert_eq!(next(&mut a).await, r#"{"t":"peers","n":1}"#);
    let mut b = connect(&base, "room-one", ORIGIN).await.unwrap();
    // The first one is asked for the patch, and both hear there are two.
    assert_eq!(next(&mut a).await, r#"{"t":"need"}"#);
    assert_eq!(next(&mut a).await, r#"{"t":"peers","n":2}"#);
    assert_eq!(next(&mut b).await, r#"{"t":"peers","n":2}"#);

    // A parameter goes to the others only.
    a.send(Message::text(r#"{"t":"param","id":"n1","name":"freq","value":440}"#)).await.unwrap();
    assert_eq!(next(&mut b).await, r#"{"t":"param","id":"n1","name":"freq","value":440}"#);
    assert!(silent(&mut a).await);

    // A document goes to everyone, the sender too.
    a.send(Message::text(r#"{"t":"doc","seq":1,"doc":{}}"#)).await.unwrap();
    assert_eq!(next(&mut a).await, r#"{"t":"doc","seq":1,"doc":{}}"#);
    assert_eq!(next(&mut b).await, r#"{"t":"doc","seq":1,"doc":{}}"#);

    // Other rooms hear nothing.
    let mut c = connect(&base, "room-two", ORIGIN).await.unwrap();
    assert_eq!(next(&mut c).await, r#"{"t":"peers","n":1}"#);
    a.send(Message::text(r#"{"t":"param"}"#)).await.unwrap();
    assert!(silent(&mut c).await);

    // Leaving tells the rest.
    drop(b);
    assert_eq!(next(&mut a).await, r#"{"t":"peers","n":1}"#);
}

#[tokio::test]
async fn refuses_bad_rooms_and_strange_pages() {
    let base = start(Limits::default()).await;
    assert!(connect(&base, "ab", ORIGIN).await.is_err(), "too short");
    assert!(connect(&base, "room/../x", ORIGIN).await.is_err());
    assert!(connect(&base, "good-room", "https://evil.example").await.is_err());
    assert!(connect(&base, "good-room", "tauri://localhost").await.is_ok());
    assert!(valid_room("aZ09_-xyz") && !valid_room("with space") && !valid_room(&"x".repeat(41)));
}

#[tokio::test]
async fn full_rooms_and_floods_are_cut_off() {
    let base = start(Limits { max_peers: 2, rate: 10.0, burst: 20.0, ..Limits::default() }).await;
    let mut a = connect(&base, "small-room", ORIGIN).await.unwrap();
    let _b = connect(&base, "small-room", ORIGIN).await.unwrap();
    let mut c = connect(&base, "small-room", ORIGIN).await.unwrap();
    assert_eq!(next(&mut c).await, r#"{"t":"error","why":"room full"}"#);

    // Far over the rate: the connection is closed.
    for _ in 0..100 {
        if a.send(Message::text(r#"{"t":"param"}"#)).await.is_err() {
            break;
        }
    }
    let mut closed = false;
    for _ in 0..200 {
        match tokio::time::timeout(Duration::from_secs(2), a.next()).await {
            Ok(Some(Ok(Message::Close(_)))) | Ok(None) | Ok(Some(Err(_))) => {
                closed = true;
                break;
            }
            Ok(Some(Ok(_))) => {}
            Err(_) => break,
        }
    }
    assert!(closed, "a flooding client should be disconnected");
}

#[tokio::test]
async fn messages_over_the_size_limit_close_the_connection() {
    let base = start(Limits { max_message: 1024, ..Limits::default() }).await;
    let mut a = connect(&base, "size-room", ORIGIN).await.unwrap();
    assert_eq!(next(&mut a).await, r#"{"t":"peers","n":1}"#);
    let _ = a.send(Message::text("x".repeat(4096))).await;
    let r = tokio::time::timeout(Duration::from_secs(2), a.next()).await.unwrap();
    assert!(!matches!(r, Some(Ok(Message::Text(_)))));
}
