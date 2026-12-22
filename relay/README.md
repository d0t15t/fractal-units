# Fractal Units relay

Passes patch edits between people playing a patch together ("Together" in the
toolbar). It runs at `wss://fu.dyss.net` and knows nothing about patches: see
the top of [src/lib.rs](src/lib.rs) for the three things it does, and
`src/ui/together.ts` for the client side.

```sh
cargo test                                   # the relay's tests
FU_RELAY_ADDR=127.0.0.1:8710 cargo run       # locally; open the app with ?relay=ws://127.0.0.1:8710
```

Limits (in `Limits::default`): 500 rooms, 12 people a room, 24 connections per
address, 512 KB messages, 120 messages a second on average. Only the site,
the Mac app and the local dev server may connect (`Origin`).

## Deploying to dyss

The `Relay` workflow builds a static Linux binary on every pull request and
push to `main` that touches `relay/`. To update the server:

```sh
gh run download <run-id> -n fractal-units-relay -D /tmp/fu-relay
scp /tmp/fu-relay/fractal-units-relay dyss:fu-relay/fractal-units-relay.new
ssh dyss 'chmod +x fu-relay/fractal-units-relay.new && mv fu-relay/fractal-units-relay.new fu-relay/fractal-units-relay'
ssh -t dyss sudo systemctl restart fu-relay
```

The first time, copy `deploy/` to `dyss:fu-relay/` as well and run
`ssh -t dyss sudo bash fu-relay/setup.sh`: it installs the systemd service
(`deploy/fu-relay.service`, locked down, 96 MB at most) and the nginx site
(`deploy/fu.dyss.net.conf`), and gets the certificate.
