//! The Fractal Units relay: people playing a patch together connect to the
//! same room (`/r/<room>` as a WebSocket), and the relay passes each one's
//! messages to everyone else in the room. It knows nothing about patches:
//! messages are opaque JSON text, apart from three rules:
//!
//! - A message that starts with `{"t":"doc"` (a whole patch document) also
//!   goes back to its sender, so every client applies documents in the same
//!   order and they all end up with the same patch.
//! - When someone joins a room that has people in it, the relay asks the one
//!   who has been there longest for the patch (`{"t":"need"}`).
//! - Everyone is told how many people are in the room (`{"t":"peers","n":N}`).
//!
//! Rooms live in memory and disappear with their last person. Limits keep a
//! small server safe: room and connection counts, message size and rate, and
//! slow clients are dropped rather than buffered.

use futures_util::{SinkExt, StreamExt};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;

#[derive(Clone, Debug)]
pub struct Limits {
    pub max_rooms: usize,
    pub max_peers: usize,
    pub max_connections: usize,
    pub max_per_ip: usize,
    /// Largest message, in bytes.
    pub max_message: usize,
    /// Messages a second a person may send on average, and in a burst.
    pub rate: f64,
    pub burst: f64,
    /// Messages waiting for a slow client before it is dropped.
    pub queue: usize,
    /// Pages allowed to connect (the `Origin` header). Empty: any.
    pub origins: Vec<String>,
    /// Ping interval; no reply for two of them closes the connection.
    pub ping: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_rooms: 500,
            max_peers: 12,
            max_connections: 1000,
            max_per_ip: 24,
            max_message: 512 * 1024,
            rate: 120.0,
            burst: 400.0,
            queue: 256,
            origins: vec![
                "https://d0t15t.github.io".into(),
                "tauri://localhost".into(),
                "http://tauri.localhost".into(),
                "http://localhost:5173".into(),
                "http://127.0.0.1:5173".into(),
            ],
            ping: Duration::from_secs(25),
        }
    }
}

type Tx = mpsc::Sender<Message>;

struct Peer {
    id: u64,
    tx: Tx,
}

#[derive(Default)]
struct State {
    rooms: HashMap<String, Vec<Peer>>,
    per_ip: HashMap<String, usize>,
    connections: usize,
}

pub struct Relay {
    limits: Limits,
    state: Mutex<State>,
    next_id: AtomicU64,
}

/// A valid room name: 6–40 letters, digits, `-` or `_`.
pub fn valid_room(name: &str) -> bool {
    (6..=40).contains(&name.len()) && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn peers_msg(n: usize) -> Message {
    Message::text(format!(r#"{{"t":"peers","n":{n}}}"#))
}

impl Relay {
    pub fn new(limits: Limits) -> Arc<Self> {
        Arc::new(Self { limits, state: Mutex::new(State::default()), next_id: AtomicU64::new(1) })
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Rooms and people, for the log.
    pub fn counts(&self) -> (usize, usize) {
        let s = self.state();
        (s.rooms.len(), s.rooms.values().map(Vec::len).sum())
    }

    /// Accept connections until the listener fails.
    pub async fn serve(self: Arc<Self>, listener: TcpListener) {
        loop {
            let Ok((stream, addr)) = listener.accept().await else { continue };
            let relay = self.clone();
            tokio::spawn(async move { relay.connection(stream, addr).await });
        }
    }

    fn join(&self, room: &str, ip: &str, tx: Tx) -> Result<u64, &'static str> {
        let mut s = self.state();
        if s.connections >= self.limits.max_connections {
            return Err("server full");
        }
        if s.per_ip.get(ip).copied().unwrap_or(0) >= self.limits.max_per_ip {
            return Err("too many connections");
        }
        if !s.rooms.contains_key(room) && s.rooms.len() >= self.limits.max_rooms {
            return Err("too many rooms");
        }
        let peers = s.rooms.entry(room.to_string()).or_default();
        if peers.len() >= self.limits.max_peers {
            return Err("room full");
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        peers.push(Peer { id, tx });
        let n = peers.len();
        // The one who has been here longest sends the patch to the newcomer.
        if n > 1 {
            let _ = peers[0].tx.try_send(Message::text(r#"{"t":"need"}"#));
        }
        for p in peers.iter() {
            let _ = p.tx.try_send(peers_msg(n));
        }
        s.connections += 1;
        *s.per_ip.entry(ip.to_string()).or_default() += 1;
        Ok(id)
    }

    fn leave(&self, room: &str, ip: &str, id: u64) {
        let mut s = self.state();
        if let Some(peers) = s.rooms.get_mut(room) {
            peers.retain(|p| p.id != id);
            let n = peers.len();
            for p in peers.iter() {
                let _ = p.tx.try_send(peers_msg(n));
            }
            if n == 0 {
                s.rooms.remove(room);
            }
        }
        s.connections = s.connections.saturating_sub(1);
        if let Some(c) = s.per_ip.get_mut(ip) {
            *c -= 1;
            if *c == 0 {
                s.per_ip.remove(ip);
            }
        }
    }

    /// Pass a message on. Peers whose queue is full are too slow: they are dropped (their queue closes).
    fn relay(&self, room: &str, from: u64, text: &str) {
        let echo = text.starts_with(r#"{"t":"doc""#);
        let mut slow = Vec::new();
        {
            let s = self.state();
            let Some(peers) = s.rooms.get(room) else { return };
            for p in peers {
                if p.id == from && !echo {
                    continue;
                }
                if p.tx.try_send(Message::text(text)).is_err() {
                    slow.push(p.id);
                }
            }
        }
        if !slow.is_empty() {
            let mut s = self.state();
            if let Some(peers) = s.rooms.get_mut(room) {
                // Dropping the sender ends that peer's writer, which closes its connection.
                peers.retain(|p| !slow.contains(&p.id));
            }
        }
    }

    async fn connection(self: Arc<Self>, stream: TcpStream, addr: SocketAddr) {
        let mut room = String::new();
        let mut ip = addr.ip().to_string();
        let origins = self.limits.origins.clone();
        let check = |req: &Request, resp: Response| -> Result<Response, ErrorResponse> {
            let reject = |code: StatusCode, why: &str| {
                let mut r = ErrorResponse::new(Some(why.to_string()));
                *r.status_mut() = code;
                Err(r)
            };
            let path = req.uri().path();
            let Some(name) = path.strip_prefix("/r/") else { return reject(StatusCode::NOT_FOUND, "no such path") };
            if !valid_room(name) {
                return reject(StatusCode::BAD_REQUEST, "bad room name");
            }
            let origin = req.headers().get("origin").and_then(|v| v.to_str().ok()).unwrap_or("");
            if !origins.is_empty() && !origins.iter().any(|o| o == origin) {
                return reject(StatusCode::FORBIDDEN, "origin not allowed");
            }
            // Behind nginx, the client's address comes in X-Real-IP.
            if let Some(real) = req.headers().get("x-real-ip").and_then(|v| v.to_str().ok()) {
                ip = real.to_string();
            }
            room = name.to_string();
            Ok(resp)
        };
        let config = WebSocketConfig::default().max_message_size(Some(self.limits.max_message)).max_frame_size(Some(self.limits.max_message));
        let Ok(ws) = tokio_tungstenite::accept_hdr_async_with_config(stream, check, Some(config)).await else { return };
        let (mut write, mut read) = ws.split();

        let (tx, mut rx) = mpsc::channel::<Message>(self.limits.queue);
        let id = match self.join(&room, &ip, tx.clone()) {
            Ok(id) => id,
            Err(why) => {
                let _ = write.send(Message::text(format!(r#"{{"t":"error","why":"{why}"}}"#))).await;
                let _ = write.close().await;
                return;
            }
        };
        drop(tx); // the room holds the only sender now: removing the peer closes the writer

        let writer = tokio::spawn(async move {
            while let Some(m) = rx.recv().await {
                if write.send(m).await.is_err() {
                    break;
                }
            }
            let _ = write.close().await;
        });

        let mut tokens = self.limits.burst;
        let mut last = Instant::now();
        let mut ping = tokio::time::interval(self.limits.ping);
        ping.tick().await;
        let mut seen = Instant::now();
        loop {
            tokio::select! {
                msg = read.next() => {
                    let Some(Ok(msg)) = msg else { break };
                    seen = Instant::now();
                    match msg {
                        Message::Text(text) => {
                            let now = Instant::now();
                            tokens = (tokens + now.duration_since(last).as_secs_f64() * self.limits.rate).min(self.limits.burst);
                            last = now;
                            if tokens < 1.0 {
                                break; // far over the rate: disconnect
                            }
                            tokens -= 1.0;
                            self.relay(&room, id, text.as_str());
                        }
                        Message::Close(_) => break,
                        _ => {}
                    }
                }
                _ = ping.tick() => {
                    if seen.elapsed() > self.limits.ping * 2 {
                        break;
                    }
                    if !self.ping(&room, id) {
                        break;
                    }
                }
                _ = writer_closed(&writer) => break,
            }
        }
        self.leave(&room, &ip, id);
        let _ = writer.await;
    }

    /// Queue a ping for this peer; false if it's gone (dropped as too slow).
    fn ping(&self, room: &str, id: u64) -> bool {
        let s = self.state();
        s.rooms
            .get(room)
            .and_then(|peers| peers.iter().find(|p| p.id == id))
            .is_some_and(|p| {
                // A full queue is fine here: a ping can wait or be skipped.
                let _ = p.tx.try_send(Message::Ping(Vec::new().into()));
                true
            })
    }
}

/// Resolves when the writer task has ended (its peer was dropped, or the socket failed).
async fn writer_closed(writer: &tokio::task::JoinHandle<()>) {
    while !writer.is_finished() {
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}
