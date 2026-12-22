//! Runs the relay. `FU_RELAY_ADDR` sets the address (default 127.0.0.1:8710,
//! behind nginx, which adds TLS); `FU_RELAY_ANY_ORIGIN=1` allows every page
//! (for local testing).

use fractal_units_relay::{Limits, Relay};
use std::time::Duration;

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let addr = std::env::var("FU_RELAY_ADDR").unwrap_or_else(|_| "127.0.0.1:8710".into());
    let mut limits = Limits::default();
    if std::env::var_os("FU_RELAY_ANY_ORIGIN").is_some() {
        limits.origins.clear();
    }
    let listener = tokio::net::TcpListener::bind(&addr).await.unwrap_or_else(|e| panic!("can't listen on {addr}: {e}"));
    eprintln!("fractal-units-relay {} listening on {addr}", env!("CARGO_PKG_VERSION"));
    let relay = Relay::new(limits);
    let r = relay.clone();
    tokio::spawn(async move {
        let mut last = (0, 0);
        loop {
            tokio::time::sleep(Duration::from_secs(300)).await;
            let now = r.counts();
            if now != last {
                eprintln!("{} rooms, {} people", now.0, now.1);
                last = now;
            }
        }
    });
    tokio::select! {
        _ = relay.serve(listener) => {}
        _ = tokio::signal::ctrl_c() => {}
    }
}
